#!/usr/bin/env bun
/**
 * termrender MCP server (stdio).
 *
 * Exposes termrender to agents as structured tools. The tool result carries
 * the rendered PNG as an image content block, so the calling agent (or the
 * human reading the transcript) sees the screenshot immediately.
 *
 * Safety: `render_command` executes arbitrary commands, so it is disabled
 * unless the server is started with `TERMRENDER_MCP_ALLOW_EXEC=1`. A
 * screenshot tool should not be an unsandboxed command-execution primitive by
 * default. `render_text` is always available and needs no execution.
 *
 * Honesty: `render_command` captures the final visible screen (`rows` ×
 * `cols`), reports the command's exit code, and does not claim that output
 * longer than the screen is "complete".
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js"
import { z } from "zod"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { execAndRender } from "../src/exec"
import { measureTextRows, renderStdin } from "../src/render"
import type { RenderOptions } from "../src/render"
import { resolveTheme } from "../src/themeResolve"
import type { PromptMode } from "../src/prompt"

const server = new McpServer({ name: "termrender", version: "0.3.0" })

const ALLOW_EXEC = process.env.TERMRENDER_MCP_ALLOW_EXEC === "1"

// ── Shared option schema ──

const commonShape = {
  theme: z
    .string()
    .optional()
    .describe(
      'Theme: "system" (default — follows macOS appearance), "default" (built-in dark), ' +
        '"auto" (the user\'s live iTerm2 profile — colors AND font), or a path to an .itermcolors file',
    ),
  cols: z.number().int().min(20).max(400).optional().describe("Terminal columns (default 80)"),
  rows: z.number().int().min(3).max(300).optional().describe("Terminal rows / captured screen height (default 24)"),
  fontSize: z.number().min(8).max(40).optional().describe("Font size px (default: profile font, or 16)"),
  fontFamily: z.string().optional().describe("CSS font family override"),
  profile: z.string().optional().describe("iTerm2 profile name for --theme auto / prompt-shell detection"),
  windowBar: z
    .enum(["none", "rings", "colorful", "windows"])
    .optional()
    .describe('Window chrome (default "none")'),
  padding: z.number().int().min(0).max(64).optional().describe("Padding around terminal content (default 12)"),
  margin: z.number().int().min(0).max(64).optional().describe("Outer image margin (default 0)"),
  fontSystem: z
    .boolean()
    .optional()
    .describe("Force full system-font resolution — slower; automatic for CJK/emoji text"),
  autoRows: z
    .boolean()
    .optional()
    .describe("Trim trailing empty rows from the captured screen (default true)"),
  outputPath: z
    .string()
    .optional()
    .describe("Where to save the PNG (default: a temp file; the image is returned either way)"),
}

interface CommonArgs {
  theme?: string
  cols?: number
  rows?: number
  fontSize?: number
  fontFamily?: string
  profile?: string
  windowBar?: "none" | "rings" | "colorful" | "windows"
  padding?: number
  margin?: number
  fontSystem?: boolean
  autoRows?: boolean
  outputPath?: string
}

let outputCounter = 0
function defaultOutputPath(): string {
  outputCounter += 1
  return join(tmpdir(), `termrender-${process.pid}-${outputCounter}.png`)
}

async function resolveRenderOptions(args: CommonArgs): Promise<RenderOptions> {
  const resolved = await resolveTheme(args.theme, args.profile, (msg) => console.error(msg))
  return {
    theme: resolved.theme,
    fontFamily: args.fontFamily ?? resolved.fontFamily,
    fontFile: resolved.fontFile,
    fontSize: args.fontSize ?? resolved.fontSize,
    cols: args.cols,
    rows: args.rows,
    windowBar: args.windowBar ?? "none",
    padding: args.padding ?? 12,
    borderRadius: 8,
    margin: args.margin ?? 0,
    fontSystem: args.fontSystem,
    autoRows: args.autoRows ?? true,
  }
}

function imageResult(png: Uint8Array, outputPath: string, extra: string[] = []) {
  return {
    content: [
      { type: "text" as const, text: [`Saved to ${outputPath}`, ...extra].join("\n") },
      {
        type: "image" as const,
        data: Buffer.from(png).toString("base64"),
        mimeType: "image/png" as const,
      },
    ],
  }
}

// ── Tools ──

server.registerTool(
  "render_command",
  {
    title: "Render a command as a terminal screenshot",
    description:
      "Run a command in a real PTY and screenshot the final visible screen (rows × cols), including the " +
      "user's real shell prompt and syntax colors. The command's exit code is reported alongside the PNG. " +
      "Output longer than `rows` scrolls like a terminal — increase `rows` to capture more. " +
      `Disabled unless the server was started with TERMRENDER_MCP_ALLOW_EXEC=1 (current: ${ALLOW_EXEC ? "enabled" : "disabled"}). ` +
      "Commands must exit on their own (no servers/TUIs/watch modes).",
    inputSchema: {
      command: z
        .array(z.string())
        .min(1)
        .describe('Command as argv, e.g. ["git", "status", "-sb"]. No shell expansion — spawned directly.'),
      cwd: z.string().optional().describe("Working directory for the command and the prompt's path/git segments"),
      prompt: z
        .enum(["auto", "fish", "zsh", "none"])
        .optional()
        .describe('Prompt source (default "auto": the terminal\'s real shell)'),
      timeoutMs: z.number().int().min(500).max(120_000).optional().describe("Max wait for exit (default 30000)"),
      ...commonShape,
    },
  },
  async (args) => {
    if (!ALLOW_EXEC) {
      return {
        isError: true,
        content: [
          {
            type: "text" as const,
            text:
              "render_command is disabled: this MCP server does not execute commands unless started with " +
              "TERMRENDER_MCP_ALLOW_EXEC=1. Use render_text to render ANSI text you already captured.",
          },
        ],
      }
    }
    const outputPath = args.outputPath ?? defaultOutputPath()
    const renderOpts = await resolveRenderOptions(args)
    const result = await execAndRender(args.command, outputPath, {
      ...renderOpts,
      promptMode: (args.prompt ?? "auto") as PromptMode,
      cwd: args.cwd,
      profile: args.profile,
      timeout: args.timeoutMs,
    })
    return imageResult(result.png, outputPath, [`Exit code: ${result.exitCode ?? "signal"}`])
  },
)

server.registerTool(
  "render_text",
  {
    title: "Render ANSI text as a terminal screenshot",
    description:
      "Render pre-captured terminal output (may contain ANSI escape sequences) as a terminal screenshot. " +
      "Rows auto-fit the wrapped content (up to the `rows` cap); the image uses the user's iTerm2 theme " +
      "when `theme` is \"auto\".",
    inputSchema: {
      text: z.string().min(1).describe("The terminal text to render; ANSI escapes are honored"),
      ...commonShape,
    },
  },
  async (args) => {
    const outputPath = args.outputPath ?? defaultOutputPath()
    const renderOpts = await resolveRenderOptions(args)
    const cols = args.cols ?? 80
    const rows = args.rows ?? (await measureTextRows(args.text, cols))
    const png = await renderStdin(args.text, outputPath, { ...renderOpts, cols, rows })
    return imageResult(png, outputPath)
  },
)

await server.connect(new StdioServerTransport())
