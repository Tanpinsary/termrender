#!/usr/bin/env bun
import { Command } from "commander"
import { renderCast, renderStdin } from "../src/render"
import type { RenderOptions } from "../src/render"
import { execAndRender } from "../src/exec"
import { resolveTheme } from "../src/themeResolve"
import type { PromptMode } from "../src/prompt"

const program = new Command()

program
  .name("termrender")
  .description("Terminal screenshots that replicate your real terminal — prompt, colors, and all")
  .version("0.3.0")

const WINDOW_BARS = ["none", "rings", "colorful", "windows"] as const
type WindowBar = (typeof WINDOW_BARS)[number]

const PROMPTS = ["auto", "fish", "zsh", "none"] as const

function parseWindowBar(value: string | undefined): WindowBar | undefined {
  if (value === undefined) return undefined
  if (!WINDOW_BARS.includes(value as WindowBar)) {
    throw new Error(`Invalid --window-bar "${value}" (expected: ${WINDOW_BARS.join(", ")})`)
  }
  return value as WindowBar
}

function parsePrompt(value: string | undefined): PromptMode {
  if (value === undefined) return "auto"
  if (!PROMPTS.includes(value as PromptMode)) {
    throw new Error(`Invalid --prompt "${value}" (expected: ${PROMPTS.join(", ")})`)
  }
  return value as PromptMode
}

interface CommonOpts {
  output?: string
  theme?: string
  profile?: string
  cols?: string
  rows?: string
  fontFamily?: string
  fontSize?: string
  fontSystem?: boolean
  padding?: string
  borderRadius?: string
  windowBar?: string
  margin?: string
  marginFill?: string
  autoRows?: boolean
}

interface ResolvedCommon {
  renderOpts: RenderOptions
  output: string
}

async function resolveCommon(opts: CommonOpts): Promise<ResolvedCommon> {
  const resolved = await resolveTheme(opts.theme, opts.profile, (msg) => console.error(msg))
  return {
    output: opts.output ?? "output.png",
    renderOpts: {
      cols: opts.cols ? parseInt(opts.cols, 10) : undefined,
      rows: opts.rows ? parseInt(opts.rows, 10) : undefined,
      theme: resolved.theme,
      // Explicit flags win; otherwise the live profile's font flows through.
      fontFamily: opts.fontFamily ?? resolved.fontFamily,
      fontFile: resolved.fontFile,
      fontSize: opts.fontSize ? parseInt(opts.fontSize, 10) : resolved.fontSize,
      padding: opts.padding ? parseInt(opts.padding, 10) : undefined,
      borderRadius: opts.borderRadius ? parseInt(opts.borderRadius, 10) : 8,
      windowBar: parseWindowBar(opts.windowBar),
      margin: opts.margin ? parseInt(opts.margin, 10) : undefined,
      marginFill: opts.marginFill,
      // undefined → auto-detect CJK; true → force the slower system-font path.
      fontSystem: opts.fontSystem ? true : undefined,
      autoRows: opts.autoRows,
    },
  }
}

/** Options shared by `render` and `exec`. */
function withCommonOptions(cmd: Command): Command {
  return cmd
    .option("-o, --output <path>", "Output file path (.png)", "output.png")
    .option(
      "--theme <system|default|auto|path>",
      "Theme: system (default, follows macOS appearance), default (built-in dark), auto (live iTerm2 profile), or an .itermcolors file",
    )
    .option("--profile <name>", "iTerm2 profile for --theme auto / prompt-shell detection (default: the default profile)")
    .option("--cols <n>", "Terminal columns (default: cast header width, or 80)")
    .option("--rows <n>", "Terminal rows (default: cast header height, or 24)")
    .option("--font-family <family>", "CSS font family for rendering")
    .option("--font-size <n>", "Font size in px")
    .option("--font-system", "Resolve arbitrary system fonts (profile fonts, CJK) — slower than the bundled set")
    .option("--padding <n>", "Padding around terminal content", "12")
    .option("--border-radius <n>", "Border radius for the terminal frame (default: 8)", "8")
    .option("--window-bar <style>", `Window bar: ${WINDOW_BARS.join(", ")}`)
    .option("--margin <n>", "Outer image margin", "0")
    .option("--margin-fill <color>", "Margin fill color (hex)")
    .option("--no-auto-rows", "Keep the full terminal height instead of trimming empty rows")
}

withCommonOptions(
  program
    .command("render", { isDefault: true })
    .description("Render a screenshot from a .cast file or piped ANSI text")
    .argument("[input]", "Input .cast file (omit to read from stdin)"),
).action(async (input: string | undefined, opts: CommonOpts) => {
  try {
    const { renderOpts, output } = await resolveCommon(opts)

    if (input) {
      await renderCast(input, output, renderOpts)
    } else {
      const chunks: Buffer[] = []
      for await (const chunk of Bun.stdin.stream()) {
        chunks.push(Buffer.from(chunk))
      }
      const stdinData = Buffer.concat(chunks).toString("utf-8")
      if (!stdinData.trim()) {
        console.error("No input provided. Pipe ANSI text or specify a .cast file.")
        process.exit(1)
      }
      await renderStdin(stdinData, output, renderOpts)
    }

    console.log(`Screenshot saved to ${output}`)
  } catch (err) {
    console.error("Error:", err instanceof Error ? err.message : String(err))
    process.exit(1)
  }
})

withCommonOptions(
  program
    .command("exec")
    .description(
      "Run a command in a real PTY and screenshot the visible screen — real colors, your real prompt. " +
        "Example: termrender exec --theme auto -o ls.png -- eza -la",
    )
    .argument("<command...>", "Command to execute (prefix with -- to stop option parsing)"),
)
  .option("--prompt <mode>", "Prompt source: auto, fish, zsh, none", "auto")
  .option("--cwd <dir>", "Working directory for the command and prompt")
  .option("--timeout <ms>", "Max time to wait for the command to exit", "30000")
  .option("--no-trailing-prompt", "Don't repeat the prompt after the command exits")
  .action(async (command: string[], opts: CommonOpts & { prompt?: string; cwd?: string; timeout?: string; trailingPrompt?: boolean }) => {
    try {
      const { renderOpts, output } = await resolveCommon(opts)
      const result = await execAndRender(command, output, {
        ...renderOpts,
        promptMode: parsePrompt(opts.prompt),
        cwd: opts.cwd,
        profile: opts.profile,
        timeout: opts.timeout ? parseInt(opts.timeout, 10) : undefined,
        trailingPrompt: opts.trailingPrompt,
        autoRows: opts.autoRows,
      })

      console.log(`Screenshot saved to ${output}`)
      console.error(`Command exited with code ${result.exitCode ?? "signal"}`)
    } catch (err) {
      console.error("Error:", err instanceof Error ? err.message : String(err))
      process.exit(1)
    }
  })

program
  .command("themes")
  .description("List theme sources")
  .action(() => {
    console.log("Theme sources:")
    console.log("  (omitted) / system    built-in light/dark theme following macOS appearance")
    console.log("  default               built-in dark theme (deterministic)")
    console.log("  auto                  live iTerm2 profile (colors + font), macOS")
    console.log("  <file>                exported iTerm2 .itermcolors color preset")
  })

program.parse()
