import {
  createTerminal,
  parseAsciicast,
  replayAsciicast,
  screenshotSvg,
  type PngScreenshotOptions,
  type Terminal,
} from "@termless/core"
import { createXtermBackend } from "@termless/xtermjs"
import type { TermlessTheme } from "./themes"
import { getSystemTheme } from "./themes"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { existsSync } from "node:fs"

export interface RenderOptions {
  cols?: number
  rows?: number
  theme?: TermlessTheme
  fontFamily?: string
  fontSize?: number
  padding?: number
  borderRadius?: number
  windowBar?: "none" | "rings" | "colorful"
  margin?: number
  marginFill?: string
  cellWidth?: number
  cellHeight?: number
  /** Resolve arbitrary system fonts (iTerm2 profile fonts, CJK) instead of the
   * fast bundled monospace set. Default false — each render then scans the
   * whole system font directory, which costs ~500ms+ vs ~130ms bundled. */
  fontSystem?: boolean
}

export function buildHexPalette(t: TermlessTheme): string[] {
  const out: string[] = []
  for (let i = 0; i < 16; i++) out.push(t.palette[i] ?? "#000000")
  return out
}

/**
 * Create the xterm backend for a theme. The upstream type omits the `palette`
 * option its runtime supports (16 ANSI colors), so the extra field is asserted.
 */
export function makeBackend(theme: TermlessTheme): ReturnType<typeof createXtermBackend> {
  return createXtermBackend({
    palette: buildHexPalette(theme),
  } as unknown as Parameters<typeof createXtermBackend>[0])
}

export function buildPngOptions(theme: TermlessTheme, opts: RenderOptions): PngScreenshotOptions {
  const fontSize = opts.fontSize
  const cellWidth = opts.cellWidth ?? (fontSize ? fontSize * 0.6 : undefined)
  const cellHeight = opts.cellHeight ?? (fontSize ? fontSize * 1.25 : undefined)
  return {
    theme: {
      foreground: theme.foreground,
      background: theme.background,
      cursor: theme.cursor,
      palette: { ...theme.palette, ...theme.brightPalette },
    },
    fontFamily: opts.fontFamily,
    fontSize: opts.fontSize,
    padding: opts.padding,
    borderRadius: opts.borderRadius,
    windowBar: opts.windowBar,
    margin: opts.margin,
    marginFill: opts.marginFill,
    cellWidth,
    cellHeight,
    scale: 2,
  }
}

/**
 * Font assets bundled with @termless/core, resolved from this package.
 * One level up from src/ or dist/ lands on the package root, whose
 * node_modules holds the dependency.
 */
function bundledFontPaths(): string[] {
  const dir = join(
    dirname(fileURLToPath(import.meta.url)),
    "..",
    "node_modules",
    "@termless",
    "core",
    "assets",
    "fonts",
  )
  return [
    "JetBrainsMono-Regular.ttf",
    "NotoSansSymbols2-Regular.ttf",
    "SymbolsNerdFontMono-Regular.ttf",
    "NotoEmoji-Regular.ttf",
  ]
    .map((f) => join(dir, f))
    .filter(existsSync)
}

/** CJK / wide-script ranges that the bundled JetBrains Mono set cannot draw. */
const WIDE_CHAR_RE =
  /[\u1100-\u11ff\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe4f\uff00-\uffef\u3000-\u303f\u3040-\u30ff\u31f0-\u31ff]/

/**
 * Render a terminal to PNG.
 *
 * termless's own screenshotPng rebuilds resvg's font set on every call with
 * `loadSystemFonts: true`, which re-scans the entire system font directory per
 * render (~500ms+). We instead reuse its exported `screenshotSvg` and drive
 * resvg ourselves: the fast path loads only the bundled monospace fonts
 * (~130ms). The bundled set has no CJK glyphs, so when the terminal text
 * contains wide scripts (or `options.fontSystem` is set), rendering falls
 * back to a full system-font scan so those glyphs draw correctly.
 */
export async function renderPng(
  term: Terminal,
  theme: TermlessTheme,
  options: RenderOptions = {},
): Promise<Uint8Array> {
  const pngOpts = buildPngOptions(theme, options)
  const svg = screenshotSvg(term, pngOpts)

  let Resvg: typeof import("@resvg/resvg-js").Resvg
  try {
    ;({ Resvg } = await import("@resvg/resvg-js"))
  } catch {
    throw new Error(
      "Rendering requires @resvg/resvg-js. Install it: bun add -d @resvg/resvg-js",
    )
  }

  const needsSystemFonts = options.fontSystem ?? WIDE_CHAR_RE.test(term.getText())
  const font = needsSystemFonts
    ? { loadSystemFonts: true, defaultFontFamily: "Menlo", fontFiles: bundledFontPaths() }
    : { loadSystemFonts: false, fontFiles: bundledFontPaths(), defaultFontFamily: "JetBrainsMono" }

  return new Resvg(svg, {
    fitTo: { mode: "zoom", value: pngOpts.scale ?? 2 },
    font,
  })
    .render()
    .asPng()
}

async function readCastHeader(castPath: string): Promise<{ width: number; height: number }> {
  const file = Bun.file(castPath)
  const content = await file.text()
  const lines = content.trim().split("\n")
  for (const line of lines) {
    try {
      const obj = JSON.parse(line)
      if (obj.version !== undefined) {
        return { width: obj.width ?? 80, height: obj.height ?? 24 }
      }
    } catch {
      continue
    }
  }
  return { width: 80, height: 24 }
}

export async function renderCast(
  castPath: string,
  outputPath: string,
  options: RenderOptions = {},
): Promise<Uint8Array> {
  const header = await readCastHeader(castPath)
  const cols = options.cols ?? header.width
  const rows = options.rows ?? header.height

  const theme = options.theme ?? getSystemTheme()
  const term = createTerminal({
    backend: makeBackend(theme),
    cols,
    rows,
  })

  const content = await Bun.file(castPath).text()
  const recording = parseAsciicast(content)
  await replayAsciicast(recording, term, { speed: Infinity })

  const png = await renderPng(term, theme, options)
  await Bun.write(outputPath, png)
  await term.close()
  return png
}

export async function renderStdin(
  input: string,
  outputPath: string,
  options: RenderOptions = {},
): Promise<Uint8Array> {
  const cols = options.cols ?? 80
  const rows = options.rows ?? 24

  const theme = options.theme ?? getSystemTheme()
  const term = createTerminal({
    backend: makeBackend(theme),
    cols,
    rows,
  })

  term.feed(input.replace(/\n/g, "\r\n"))

  const png = await renderPng(term, theme, options)
  await Bun.write(outputPath, png)
  await term.close()
  return png
}
