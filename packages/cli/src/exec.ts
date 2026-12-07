import { resolveConfig } from "./config.ts"
import pty from "node-pty"
import { renderAnsi, toCrlf, type RenderOptions } from "./render.ts"
import { detectTerminalShell, getPrompt, type PromptMode, type PromptStyle } from "./prompt.ts"
import { formatCommandLine } from "./highlight.ts"
import { lastLine, visibleWidth } from "./width.ts"

export interface ExecOptions extends RenderOptions {
  promptMode?: PromptMode
  cwd?: string
  profile?: string
  timeout?: number
  trailingPrompt?: boolean
}

export function promptAnsi(prompt: PromptStyle, cols: number) {
  const left = toCrlf(prompt.left)
  const width = visibleWidth(prompt.right)
  const end = visibleWidth(lastLine(left)) % cols
  if (!width || end + width >= cols) return left
  // Save the actual cursor position, draw the right prompt, then restore it.
  return left + "\x1b7" + `\x1b[${cols - width + 1}G` + prompt.right + "\x1b8"
}

function capture(command: string[], cwd: string, cols: number, rows: number, timeout: number) {
  if (!Number.isInteger(cols) || cols < 1 || cols > 400 || !Number.isInteger(rows) || rows < 1 || rows > 300) throw new Error("Unsupported terminal dimensions")
  if (!Number.isSafeInteger(timeout) || timeout <= 0 || timeout > 2_147_483_647) throw new Error("Invalid PTY timeout")
  const env: NodeJS.ProcessEnv = { ...process.env, TERM: "xterm-256color", COLORTERM: "truecolor" }
  delete env.TERMRENDER_API_TOKEN
  const child = pty.spawn(command[0]!, command.slice(1), { name: "xterm-256color", cols, rows, cwd, env })
  return new Promise<{ output: string; exitCode: number | null }>((resolve, reject) => {
    const chunks: string[] = []
    let length = 0
    function stop(message: string) {
      data.dispose()
      child.kill("SIGKILL")
      clearTimeout(timer)
      reject(new Error(message))
    }
    const timer = setTimeout(() => stop(`Command did not exit within ${timeout}ms`), timeout)
    const data = child.onData(chunk => {
      length += Buffer.byteLength(chunk)
      if (length > 2 * 1024 * 1024) stop("PTY output exceeds the renderer request limit")
      else chunks.push(chunk)
    })
    child.onExit(({ exitCode, signal }) => {
      clearTimeout(timer)
      data.dispose()
      resolve({ output: chunks.join(""), exitCode: signal ? null : exitCode })
    })
  })
}

export async function execAndRender(command: string[], output: string, options: ExecOptions = {}) {
  const { cwd = process.cwd(), timeout = 30000, profile, promptMode = "auto", trailingPrompt = true, ...render } = options
  Object.assign(render, resolveConfig(render))
  const cols = render.cols ?? 80
  const rows = render.rows ?? 24
  const promptOptions = { mode: promptMode, cwd, cols, profile }
  const leading = getPrompt({ ...promptOptions, status: 0 })
  const shell = promptMode === "auto" ? detectTerminalShell(profile) : promptMode
  const echo = leading ? promptAnsi(leading, cols) + formatCommandLine(command, shell === "fish" ? "fish" : "zsh") + "\r\n" : ""
  const { output: ansi, exitCode } = await capture(command, cwd, cols, rows, timeout)
  const trailing = leading && trailingPrompt && (exitCode === 0 ? leading : getPrompt({ ...promptOptions, status: exitCode }))
  const bytes = await renderAnsi(echo + ansi + (trailing ? promptAnsi(trailing, cols) : "\x1b[?25l"), output, render)
  return { png: bytes, exitCode }
}
