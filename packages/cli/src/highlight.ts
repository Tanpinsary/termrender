import { spawnSync } from "node:child_process"
/**
 * Command-line reconstruction and fish-style syntax coloring.
 *
 * Two fidelity fixes live here:
 *
 * 1. The echoed command line is rebuilt from argv with shell quoting. Joining
 *    argv with spaces (the previous behaviour) produced screenshots of
 *    commands that were never run — `printf 'hello %s\n' 'a b'` was drawn as
 *    `printf hello %s\n a b`, a different command.
 *
 * 2. Colors are read from the user's own fish configuration (`fish_color_*`)
 *    instead of a hard-coded approximation. For zsh the command is shown
 *    uncoloured, which matches a stock zsh (syntax highlighting there comes
 *    from third-party plugins and cannot be reproduced generically).
 */

export interface HighlightColors {
  command: string
  param: string
  option: string
  operator: string
  end: string
  redirection: string
  error: string
  quote: string
  escape: string
}

export const FALLBACK_COLORS: HighlightColors = {
  command: "\x1b[0m",
  param: "\x1b[36m",
  option: "\x1b[36m",
  operator: "\x1b[96m",
  end: "\x1b[32m",
  redirection: "\x1b[1;36m",
  error: "\x1b[91m",
  quote: "\x1b[33m",
  escape: "\x1b[96m",
}

const ROLES = [
  "command",
  "param",
  "option",
  "operator",
  "end",
  "redirection",
  "error",
  "quote",
  "escape",
] as const

let cachedColors: HighlightColors | null = null

/**
 * Ask fish to emit the ANSI sequence for each `fish_color_*` variable in the
 * user's interactive configuration. One fish process, cached per process.
 */
export function getFishHighlightColors(): HighlightColors {
  if (cachedColors) return cachedColors
  try {
    const script =
      `for v in ${ROLES.join(" ")}; ` +
      `printf '%s\\x1f' $v; ` +
      `set_color $$v 2>/dev/null; ` +
      `printf 'X'; set_color normal; printf '\\x1e'; ` +
      `end`
    const proc = spawnSync("fish", [ "-i", "-c", script], {
      stdio: ["ignore", "pipe", "ignore"], timeout: 5000,
      env: { ...process.env, TERM: "xterm-256color", COLORTERM: "truecolor" } as Record<string, string>,
    })
    const raw = proc.stdout.toString()
    const out: HighlightColors = { ...FALLBACK_COLORS }
    for (const segment of raw.split("\x1e")) {
      const sep = segment.indexOf("\x1f")
      if (sep === -1) continue
      const name = segment.slice(0, sep)
      if (!(ROLES as readonly string[]).includes(name)) continue
      const x = segment.indexOf("X", sep + 1)
      if (x === -1) continue
      const ansi = segment.slice(sep + 1, x)
      if (ansi.length > 0) out[name as keyof HighlightColors] = ansi
    }
    // fish_color_option is often unset; it falls back to fish_color_param.
    if (out.option === FALLBACK_COLORS.option && out.param !== FALLBACK_COLORS.param) {
      out.option = out.param
    }
    cachedColors = out
    return out
  } catch {
    return FALLBACK_COLORS
  }
}

/** Test seam. */
export function resetHighlightColorCache(): void {
  cachedColors = null
}

const OPERATOR_TOKENS = new Set(["|", "||", "&&", ";", "&", ">", ">>", "<", "<<", "2>", "&>", "2>&1", ">&"])
const REDIR_RE = /^\d*[<>]|^>&|^&>/

/** Tokens that can be written verbatim without changing shell semantics. */
const SAFE_TOKEN = /^[A-Za-z0-9_@%+=:,./\u00a0-\uffff-]+$/u

export function quoteArg(token: string): string {
  if (token === "") return "''"
  if (SAFE_TOKEN.test(token)) return token
  return `'${token.replace(/'/g, `'\\''`)}'`
}

type TokenType = "command" | "param" | "option" | "operator" | "end" | "redirection"

/**
 * Classify a token using fish's simplified rules. Fish's full highlighter also
 * re-parses pipelines to identify commands after `|`; only redirections and
 * options matter for a static command line.
 */
function classify(token: string, i: number, optionsAllowed: boolean): TokenType {
  if (i === 0) return "command"
  if (token === "|") return "end"
  if (token === "&&" || token === "||" || token === ";" || token === "&") return "operator"
  if (REDIR_RE.test(token)) return "redirection"
  if (optionsAllowed && token.startsWith("-")) return "option"
  return "param"
}

export type PromptShell = "fish" | "zsh" | "none" | null

/**
 * Build the command line shown above the output. With `shell === "fish"` the
 * tokens are coloured using the user's fish palette; other shells get a plain,
 * correctly-quoted command line.
 */
export function formatCommandLine(argv: string[], shell: PromptShell = null): string {
  const colors = shell === "fish" ? getFishHighlightColors() : null
  let optionsAllowed = true
  return argv
    .map((token, i) => {
      const display = OPERATOR_TOKENS.has(token) ? token : quoteArg(token)
      const role = classify(token, i, optionsAllowed)
      if (token === "|" || token === ";") optionsAllowed = true
      else if (token === "--") optionsAllowed = false
      if (!colors) return display
      const color = colors[role]
      return `${color}${display}\x1b[0m`
    })
    .join(" ")
}
