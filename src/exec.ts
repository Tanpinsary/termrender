/**
 * exec — run a command in a real PTY and screenshot the visible screen.
 *
 * Fidelity notes:
 *
 *  - The command is executed in a PTY, so programs emit their interactive
 *    colours and detect a terminal exactly as they would in the user's shell.
 *  - The prompt is rendered by the user's real prompt engine *with the
 *    command's exit status*, so `[1]` / `%?` indicators appear after failures.
 *  - The echoed command line is rebuilt from argv with shell quoting, so the
 *    screenshot shows a command that would actually produce this execution.
 *  - The screenshot captures the terminal viewport (the final screen), not the
 *    beginning of the scrollback. The terminal size is fixed (`--rows`), which
 *    keeps long output from turning into unreadable 80,000px-tall images;
 *    increase `--rows` when more vertical space is needed.
 */

import { createTerminal } from "@termless/core"
import type { RenderOptions } from "./render"
import { makeBackend, renderPng, toCrlf } from "./render"
import { getSystemTheme } from "./themes"
import { detectTerminalShell, getPrompt, type PromptMode, type PromptStyle } from "./prompt"
import { formatCommandLine, type PromptShell } from "./highlight"
import { visibleWidth } from "./width"

export interface ExecOptions extends RenderOptions {
  /** Prompt source. Default "auto" (the terminal's real shell). */
  promptMode?: PromptMode
  /** Working directory for the command (and the prompt's path segment). */
  cwd?: string
  /** iTerm2 profile used for prompt-shell detection in "auto" mode. */
  profile?: string
  /** Max milliseconds to wait for the command to exit. Default 30000. */
  timeout?: number
  /** Repeat the prompt after the command exits. Default true when a prompt is shown. */
  trailingPrompt?: boolean
}

export interface ExecResult {
  png: Uint8Array
  /** Process exit code, or null when terminated by a signal. */
  exitCode: number | null
}

const DEFAULT_TIMEOUT_MS = 30_000

async function waitForExit(term: { readonly exitInfo: string | null }, timeoutMs: number): Promise<boolean> {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    if (term.exitInfo !== null) return true
    await new Promise((r) => setTimeout(r, 20))
  }
  return false
}

export function parseExitCode(exitInfo: string | null): number | null {
  if (!exitInfo) return null
  const m = /exit=(-?\d+)/.exec(exitInfo)
  return m ? Number(m[1]) : null
}

function resolveEchoShell(mode: PromptMode, profile?: string): PromptShell {
  if (mode === "fish") return "fish"
  if (mode === "zsh") return "zsh"
  if (mode === "none") return "none"
  const shell = detectTerminalShell(profile)
  return shell === "fish" ? "fish" : shell === "zsh" ? "zsh" : null
}

/**
 * Feed a prompt (left text plus optional right-aligned text), leaving the
 * cursor after the left prompt — exactly where a user would start typing.
 * Typing the command then overwrites the right prompt's padding, mimicking
 * how a real terminal redraws the line.
 */
export function feedPrompt(term: ReturnType<typeof createTerminal>, prompt: PromptStyle, cols: number): void {
  term.feed(toCrlf(prompt.left))
  if (!prompt.right) return
  const rightWidth = visibleWidth(prompt.right)
  const startCol = term.getCursor().x
  const gap = cols - startCol - rightWidth
  if (gap < 1) return
  term.feed(" ".repeat(gap) + prompt.right)
  // Move the cursor back to just after the left prompt. Writing into the last
  // column leaves the cursor on that column (autowrap is pending), so measure
  // where it actually ended up instead of assuming gap + rightWidth cells.
  // A write into the final column leaves x == cols with autowrap pending;
  // cursor motion treats that position as the last column.
  const endCol = Math.min(term.getCursor().x, cols - 1)
  const moveLeft = endCol - startCol
  if (moveLeft > 0) term.feed(`\x1b[${moveLeft}D`)
}

export async function execAndRender(
  command: string[],
  outputPath: string,
  options: ExecOptions = {},
): Promise<ExecResult> {
  const cols = options.cols ?? 80
  const rows = options.rows ?? 24
  const cwd = options.cwd ?? process.cwd()
  const promptMode = options.promptMode ?? "auto"

  const showPrompt = promptMode !== "none"
  // Per-invocation prompt memo: the leading and trailing prompts are usually
  // identical (status 0), so re-use the first shell spawn in that case. A
  // process-global cache would leak stale prompts into later MCP tool calls.
  const promptCache = new Map<number, PromptStyle | null>()
  const promptFor = (status: number | null): PromptStyle | null => {
    const key = status ?? 0
    if (!promptCache.has(key)) {
      promptCache.set(key, getPrompt({ mode: promptMode, cwd, cols, status, profile: options.profile }))
    }
    return promptCache.get(key) ?? null
  }
  const leadingPrompt = showPrompt ? promptFor(0) : null
  const echoShell = leadingPrompt ? resolveEchoShell(promptMode, options.profile) : "none"

  // Resolve the theme once and reuse it for the whole render —
  // getSystemTheme() shells out to `defaults`, so calling it per terminal
  // would spawn several child processes.
  const theme = options.theme ?? getSystemTheme()

  const term = createTerminal({ backend: makeBackend(), cols, rows })
  let exitCode: number | null = null
  try {
    // 1. Prompt + the command that was run, quoted as it would be typed.
    if (leadingPrompt) feedPrompt(term, leadingPrompt, cols)
    if (echoShell !== "none") {
      term.feed(formatCommandLine(command, echoShell) + "\r\n")
    }

    // 2. Real execution in a PTY.
    await term.spawn(command, { cwd })
    const exited = await waitForExit(term, options.timeout ?? DEFAULT_TIMEOUT_MS)
    if (!exited) {
      throw new Error(
        `Command did not exit within ${options.timeout ?? DEFAULT_TIMEOUT_MS}ms — ` +
          `for long-running/interactive programs record a .cast and use \`render\` instead`,
      )
    }
    exitCode = parseExitCode(term.exitInfo)
    await term.waitForStable(80, 2000).catch(() => {})

    // 3. The next prompt, with the command's real exit status.
    const trailingPrompt =
      leadingPrompt && (options.trailingPrompt ?? true) ? promptFor(exitCode) : null
    if (trailingPrompt) {
      feedPrompt(term, trailingPrompt, cols)
    } else {
      // Hide the cursor so the image does not end in a bare "type here" block.
      term.feed("\x1b[?25l")
    }

    // 4. Capture the visible screen (optionally trimmed to its last used row).
    const png = await renderPng(term, theme, options)
    await Bun.write(outputPath, png)
    return { png, exitCode }
  } finally {
    await term.close()
  }
}
