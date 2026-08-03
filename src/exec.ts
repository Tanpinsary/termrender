/**
 * exec — run a command in a real PTY and screenshot the result.
 *
 * This is the difference between "render some text" and "replicate the
 * user's terminal": programs detect the PTY and emit their real colored
 * output (ls, git, eza… all disable color when piped), and the user's real
 * prompt is rendered by their own prompt engine and injected above the
 * command, exactly like an interactive session.
 *
 * Flow:
 *  1. feed(prompt + typed command) — the echoed command line
 *  2. term.spawn(command) — real output; the terminal grows while output
 *     scrolls so no line is ever truncated
 *  3. after exit, feed the prompt again (the "next prompt" a real terminal shows)
 *  4. size the terminal to the content: shrink to the used row count and
 *     render once — a single pass, no replay
 */

import { createTerminal, type Terminal } from "@termless/core"
import type { RenderOptions } from "./render"
import { makeBackend, renderPng } from "./render"
import { getSystemTheme } from "./themes"
import { getPromptAnsi, type PromptMode } from "./prompt"
import { highlight } from "./highlight"

export interface ExecOptions extends RenderOptions {
  /** Prompt source. Default "auto" ($SHELL → any). "none" disables. */
  promptMode?: PromptMode
  /** Working directory for the command (and the prompt's path segment). */
  cwd?: string
  /** Max milliseconds to wait for the command to exit. Default 30000. */
  timeout?: number
  /** Trim trailing empty rows from the image. Default true. */
  autoRows?: boolean
  /** Repeat the prompt after the command exits. Default true when a prompt is shown. */
  trailingPrompt?: boolean
}

/** Starting height for the capture pass when the caller did not pin --rows. */
const START_ROWS = 24
/** Upper bound for automatic growth (guards against runaway output). */
const MAX_ROWS = 2000
const DEFAULT_TIMEOUT_MS = 30_000

function toCrlf(s: string): string {
  return s.replace(/\r?\n/g, "\r\n")
}

async function waitForExit(
  term: { readonly exitInfo: string | null },
  timeoutMs: number,
): Promise<boolean> {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    if (term.exitInfo !== null) return true
    await new Promise((r) => setTimeout(r, 50))
  }
  return false
}

function countUsedRows(lines: Array<Array<{ char: string }>>): number {
  for (let row = lines.length - 1; row >= 0; row--) {
    const hasContent = lines[row]!.some((c) => c.char !== "" && c.char !== " ")
    if (hasContent) return row + 1
  }
  return 1
}

export async function execAndRender(
  command: string[],
  outputPath: string,
  options: ExecOptions = {},
): Promise<Uint8Array> {
  const cols = options.cols ?? 80
  const autoRows = options.autoRows ?? true
  const rowsPinned = options.rows !== undefined
  // Grow from a small starting height; long output expands it (and long
  // output is never truncated at an arbitrary 200-row capture limit).
  let rows = rowsPinned ? options.rows! : autoRows ? START_ROWS : 24
  const cwd = options.cwd ?? process.cwd()

  const prompt = getPromptAnsi({
    mode: options.promptMode,
    cwd,
  })

  // Resolve the theme once and reuse it for the whole render —
  // getSystemTheme() shells out to `defaults`, so calling it per terminal
  // would spawn several child processes.
  const theme = options.theme ?? getSystemTheme()

  const term = createTerminal({
    backend: makeBackend(theme),
    cols,
    rows,
    onAfterWrite: () => {
      // Grow the terminal when output scrolls past the current height, so
      // every line stays in the viewport. Runs after each write completes;
      // the loop handles bursts that overflow multiple times at once.
      while (!rowsPinned && autoRows && rows < MAX_ROWS) {
        const scrollback = term.getScrollback()
        if (scrollback.viewportOffset <= 0) break
        rows = Math.min(rows * 2, MAX_ROWS)
        term.resize(cols, rows)
      }
    },
  })

  // 1. Prompt + echoed command line, with syntax highlighting on the command.
  const commandLine = highlight(command)
  if (prompt) {
    term.feed(toCrlf(prompt) + commandLine + "\r\n")
  }

  // 2. Real execution in a PTY.
  await term.spawn(command, { cwd })
  const exited = await waitForExit(term, options.timeout ?? DEFAULT_TIMEOUT_MS)
  if (!exited) {
    await term.close()
    throw new Error(
      `Command did not exit within ${options.timeout ?? DEFAULT_TIMEOUT_MS}ms — ` +
        `for long-running/interactive programs record a .cast and use \`render\` instead`,
    )
  }
  await term.waitForStable(80, 2000).catch(() => {})

  // 3. The next prompt, closing the frame like a real session.
  const showTrailingPrompt = prompt && (options.trailingPrompt ?? true)
  if (showTrailingPrompt) {
    term.feed(toCrlf(prompt))
  } else {
    // When trailing prompt is suppressed, hide the cursor so the image
    // does not show a "type here" block with no prompt context.
    term.feed("\x1b[?25l")
  }

  // 4. Size the image to the content — shrink the SAME terminal instead of
  //    replaying captured bytes in a second one (single pass).
  if (!rowsPinned && autoRows) {
    const used = countUsedRows(term.getLines() as Array<Array<{ char: string }>>)
    const finalRows = Math.max(used, 3)
    if (finalRows < rows) term.resize(cols, finalRows)
  }

  try {
    const png = await renderPng(term, theme, options)
    await Bun.write(outputPath, png)
    return png
  } finally {
    await term.close()
  }
}
