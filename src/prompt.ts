/**
 * Real-prompt acquisition.
 *
 * The only faithful way to replicate the user's prompt is to let the prompt
 * engine render it — theme definitions are not prompt definitions. This module
 * shells out to the engine and captures the raw ANSI it would print in the
 * user's terminal:
 *
 *  - fish: `fish_prompt` + `fish_right_prompt`
 *  - zsh:  `print -rP "$PROMPT"` + `print -rP "$RPROMPT"`
 *
 * Two details matter for fidelity:
 *  - prompts are generated with `TERM=xterm-256color` (the terminal they are
 *    meant to look like) instead of inheriting whatever TERM the caller has.
 *    Otherwise running termrender from tmux/CI/a harness (TERM=dumb) silently
 *    produces a colourless prompt.
 *  - the prompt is generated with the command's exit status, so a failed
 *    command's `[1]` / `%?` indicator appears exactly as it would interactively.
 */

import { getProfileCustomCommand } from "./themes/iterm2Live"
import { stripAnsi } from "./width"

export type PromptMode = "auto" | "fish" | "zsh" | "none"

export interface PromptOptions {
  mode?: PromptMode
  /** Working directory the prompt should reflect (path segment, git status…). */
  cwd?: string
  /** Terminal width, used for width-dependent prompt segments. */
  cols?: number
  /** Exit status of the command the prompt follows (default 0). */
  status?: number | null
  /** iTerm2 profile used for shell detection with mode "auto". */
  profile?: string
}

export interface PromptStyle {
  /** Prompt text (may span multiple lines). */
  left: string
  /** Right-aligned prompt text (may be empty). */
  right: string
}

const PROMPT_ENV = {
  // Deliberately no TERM_PROGRAM: fish (and some prompts) probe the terminal
  // via escape sequences when they think they are talking to iTerm2, which
  // stalls prompt generation waiting for a reply that never comes.
  TERM: "xterm-256color",
  COLORTERM: "truecolor",
}

function run(argv: string[], cwd?: string, cols?: number): string {
  try {
    const env: Record<string, string> = {}
    for (const [k, v] of Object.entries(process.env)) if (v !== undefined) env[k] = v
    Object.assign(env, PROMPT_ENV)
    env.COLUMNS = String(cols ?? 80)
    const proc = Bun.spawnSync(argv, { cwd, stderr: "ignore", env })
    // Use stdout even on a non-zero exit: the last command in the prompt
    // script may fail (e.g. a shell without fish_right_prompt) after the prompt
    // itself has already been written.
    return proc.stdout.toString()
  } catch {
    return ""
  }
}

function hasCommand(name: string): boolean {
  return Bun.which(name) !== null
}

function shellQuote(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`
}

function statusCommand(status: number | null | undefined): string {
  const code = Math.max(0, Math.min(255, Math.trunc(status ?? 0)))
  return `sh -c 'exit ${code}'`
}

function fishPrompt(opts: PromptOptions): PromptStyle | null {
  if (!hasCommand("fish")) return null
  const cwd = opts.cwd ?? process.cwd()
  const status = statusCommand(opts.status)
  // One fish process for both halves: the status command is re-run before the
  // right prompt because fish_prompt()/printf() consume $status.
  const script =
    `cd ${shellQuote(cwd)}; ` +
    `${status}; fish_prompt; printf '\\x1e'; ` +
    `${status}; fish_right_prompt`
  const raw = run(["fish", "-i", "-c", script], cwd, opts.cols)
  return splitPrompt(raw)
}

function zshPrompt(opts: PromptOptions): PromptStyle | null {
  if (!hasCommand("zsh")) return null
  const cwd = opts.cwd ?? process.cwd()
  const status = statusCommand(opts.status)
  const script =
    `cd ${shellQuote(cwd)} 2>/dev/null; ` +
    `(( \${+functions[_omz_git_prompt_info]} )) && git_prompt_info() { _omz_git_prompt_info }; ` +
    `${status} 2>/dev/null; print -rP -- "\$PROMPT"; printf '\\x1e'; ` +
    `${status} 2>/dev/null; print -rP -- "\${RPROMPT:-}"`
  const raw = run(["zsh", "-ic", script], cwd, opts.cols)
  return splitPrompt(raw)
}

/** A line made only of box-drawing/whitespace is a decorative separator, not
 * prompt content (e.g. Oh My Zsh's af-magic theme). */
function isSeparatorLine(line: string): boolean {
  const text = stripAnsi(line).trim()
  return text.length > 0 && /^[-─━═╌╍┄┅┈┉┊┋]+$/u.test(text)
}

function stripTrailingNewlines(s: string): string {
  return s.replace(/[\r\n]+$/, "")
}

function splitPrompt(raw: string): PromptStyle | null {
  if (!raw) return null
  const [leftRaw = "", rightRaw = ""] = raw.split("\x1e")
  let lines = stripTrailingNewlines(leftRaw).split("\n")
  if (lines.length > 1) {
    lines = lines.filter((line, i) => !(i === 0 && isSeparatorLine(line)))
  }
  const left = lines.join("\n")
  const right = stripTrailingNewlines(rightRaw).split("\n").filter((l) => l.trim() !== "").join(" ")
  if (stripAnsi(left).trim() === "" && stripAnsi(right).trim() === "") return null
  return { left, right }
}

/**
 * The shell the user's terminal actually starts — NOT $SHELL, which reflects
 * the environment this process was launched from (an IDE or agent harness
 * often carries a different value than the user's real terminal).
 *
 * Resolution order:
 *  1. iTerm2 default profile custom command (macOS, when the profile overrides
 *     the shell)
 *  2. the account's login shell from Directory Services (macOS)
 *  3. $SHELL as a last resort
 */
export function detectTerminalShell(profile?: string): string | null {
  if (process.platform === "darwin") {
    const custom = getProfileCustomCommand(profile)
    if (custom) {
      const name = custom.trim().split(/\s+/)[0]?.split("/").pop()
      if (name) return name
    }
    try {
      const dscl = run(["dscl", ".", "-read", `/Users/${process.env.USER}`, "UserShell"])
      const m = dscl.match(/UserShell:\s*(\S+)/)
      if (m) return m[1]!.split("/").pop() ?? null
    } catch {}
  }
  return (process.env.SHELL ?? "").split("/").pop() || null
}

function promptForMode(mode: Exclude<PromptMode, "none">, opts: PromptOptions): PromptStyle | null {
  if (mode === "fish") return fishPrompt(opts)
  if (mode === "zsh") return zshPrompt(opts)
  const shell = detectTerminalShell(opts.profile)
  if (shell === "fish") return fishPrompt(opts)
  if (shell === "zsh") return zshPrompt(opts)
  return null
}

/** Render the user's real prompt as ANSI, or null when no prompt source is
 * available (unsupported shell, mode "none", shell not installed). */
export function getPrompt(options: PromptOptions = {}): PromptStyle | null {
  const mode = options.mode ?? "auto"
  if (mode === "none") return null
  return promptForMode(mode, options)
}
