import {
  createTerminal,
  parseAsciicast,
  replayAsciicast,
  screenshotSvg,
  type Cell,
  type CursorState,
  type PngScreenshotOptions,
  type ScrollbackState,
  type Terminal,
  type TerminalMode,
  type TerminalReadable,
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
  /** Local font file that provides `fontFamily` (resolved from the live profile). */
  fontFile?: string
  fontSize?: number
  padding?: number
  borderRadius?: number
  windowBar?: "none" | "rings" | "colorful" | "windows"
  windowBarSize?: number
  windowTitle?: string
  margin?: number
  marginFill?: string
  cellWidth?: number
  cellHeight?: number
  /**
   * Resolve arbitrary system fonts (iTerm2 profile fonts, CJK) instead of the
   * fast bundled monospace set. `undefined` means "auto": system fonts are
   * used only when the rendered text contains wide (CJK/emoji) characters.
   */
  fontSystem?: boolean
  /** Trim trailing empty rows from the captured screen. Default true. */
  autoRows?: boolean
}

/**
 * Default 16-color ANSI palette used by the xterm.js backend when the caller
 * does not supply one (it does not expose a palette option). Index → RGB.
 */
const ANSI_16_RGB: ReadonlyArray<readonly [number, number, number]> = [
  [0, 0, 0],
  [128, 0, 0],
  [0, 128, 0],
  [128, 128, 0],
  [0, 0, 128],
  [128, 0, 128],
  [0, 128, 128],
  [192, 192, 192],
  [128, 128, 128],
  [255, 0, 0],
  [0, 255, 0],
  [255, 255, 0],
  [0, 0, 255],
  [255, 0, 255],
  [0, 255, 255],
  [255, 255, 255],
]

/** Create the xterm backend used for capture. Colors are re-mapped at render
 * time (see {@link buildPaletteMap}) because the backend resolves palette
 * indexes to its own hard-coded ANSI colors. */
export function makeBackend(): ReturnType<typeof createXtermBackend> {
  return createXtermBackend()
}

function parseHex(hex: string): [number, number, number] | null {
  const m = /^#?([0-9a-fA-F]{6})$/.exec(hex.trim())
  if (!m) return null
  const n = parseInt(m[1]!, 16)
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}

function rgbKey(r: number, g: number, b: number): number {
  return (r << 16) | (g << 8) | b
}

/**
 * Map the xterm fallback ANSI colors to the active theme's 16-color palette.
 *
 * The xterm backend stores resolved RGB values, so palette indexes are lost by
 * the time cells reach the renderer. We restore theme fidelity by recognizing
 * exactly those fallback RGB values and substituting the theme's colors.
 * (Cells using 256-color / truecolor values that happen to equal a fallback
 * color are the only false positives; they are indistinguishable at this
 * layer.)
 */
export function buildPaletteMap(theme: TermlessTheme): Map<number, readonly [number, number, number]> {
  const map = new Map<number, readonly [number, number, number]>()
  const palette = { ...theme.palette, ...theme.brightPalette }
  for (let i = 0; i < 16; i++) {
    const hex = palette[i]
    if (!hex) continue
    const rgb = parseHex(hex)
    if (!rgb) continue
    const fallback = ANSI_16_RGB[i]!
    map.set(rgbKey(fallback[0], fallback[1], fallback[2]), rgb)
  }
  return map
}

function mapColor(
  color: { r: number; g: number; b: number } | null,
  map: Map<number, readonly [number, number, number]>,
): { r: number; g: number; b: number } | null {
  if (!color) return color
  const mapped = map.get(rgbKey(color.r, color.g, color.b))
  return mapped ? { r: mapped[0], g: mapped[1], b: mapped[2] } : color
}

function mapCell(cell: Cell, map: Map<number, readonly [number, number, number]>): Cell {
  return {
    ...cell,
    fg: mapColor(cell.fg, map),
    bg: mapColor(cell.bg, map),
    underlineColor: mapColor(cell.underlineColor, map),
  }
}

export interface RenderWindow {
  /** Absolute buffer row where the rendered window starts. */
  startRow: number
  /** Number of rows in the rendered window. */
  rows: number
}

/**
 * Choose the part of the terminal buffer to render: the visible screen
 * (viewport), optionally trimmed to its last non-empty row.
 *
 * Rendering the viewport is what a terminal screenshot actually means. The
 * previous code rendered the *top* of the buffer instead — for output longer
 * than the screen that silently showed the beginning of a session and dropped
 * its end.
 */
export function captureWindow(term: Terminal, autoRows: boolean): RenderWindow {
  const scrollback = term.getScrollback()
  const screenRows = Math.max(1, scrollback.screenLines)
  const startRow = Math.max(0, Math.min(scrollback.viewportOffset, Math.max(0, scrollback.totalLines - screenRows)))
  let rows = screenRows

  if (autoRows) {
    let lastUsed = 0
    for (let r = 0; r < screenRows; r++) {
      const line = term.getLine(startRow + r)
      if (line.some((cell) => cell.char !== "" && cell.char !== " ")) lastUsed = r + 1
    }
    // Note: the cursor row is not force-included — for prompt-less renders the
    // cursor sits on a blank line after the trailing newline, which should not
    // add an empty row to the image.
    rows = Math.max(3, Math.min(lastUsed || 1, screenRows))
  }

  return { startRow, rows }
}

function clampRow(row: number, rows: number): number {
  if (!Number.isFinite(row)) return 0
  return Math.max(0, Math.min(Math.trunc(row), rows - 1))
}

/**
 * A `TerminalReadable` view over a row window, with ANSI colors mapped through
 * the active theme. This is the bridge that makes `screenshotSvg` render the
 * viewport (its default `terminal.getLines()` is the buffer head) with the
 * user's palette.
 */
export function windowReadable(
  term: Terminal,
  theme: TermlessTheme,
  window: RenderWindow,
): TerminalReadable {
  const paletteMap = buildPaletteMap(theme)
  const { startRow, rows } = window
  const getLine = (row: number): Cell[] =>
    term.getLine(startRow + clampRow(row, rows)).map((cell) => mapCell(cell, paletteMap))
  const getLines = (): Cell[][] => Array.from({ length: rows }, (_, r) => getLine(r))
  const getText = (): string =>
    Array.from({ length: rows }, (_, r) => getLine(r).map((c) => c.char).join("")).join("\n")

  return {
    getText,
    getTextRange: (startR: number, startC: number, endR: number, endC: number): string =>
      getLines()
        .slice(clampRow(startR, rows), clampRow(endR, rows) + 1)
        .map((line, i, arr) => {
          const text = line.map((c) => c.char).join("")
          if (arr.length === 1) return text.slice(startC, endC + 1)
          if (i === 0) return text.slice(startC)
          if (i === arr.length - 1) return text.slice(0, endC + 1)
          return text
        })
        .join("\n"),
    getCell: (row: number, col: number): Cell => mapCell(term.getCell(startRow + clampRow(row, rows), col), paletteMap),
    getLine,
    getLines,
    getCursor: (): CursorState => {
      const cursor = term.getCursor()
      // If the cursor sits below the trimmed window (e.g. the empty line after
      // a trailing newline in prompt-less renders), do not clamp it onto the
      // last text row — hide it instead.
      if (cursor.y >= rows) return { ...cursor, visible: false }
      return { ...cursor, x: Math.min(cursor.x, Math.max(0, term.cols - 1)) }
    },
    getMode: (mode: TerminalMode) => term.getMode(mode),
    getTitle: () => term.getTitle(),
    getScrollback: (): ScrollbackState => ({ viewportOffset: 0, totalLines: rows, screenLines: rows }),
  }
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
    windowBarSize: opts.windowBarSize,
    windowTitle: opts.windowTitle,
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
  /[\u1100-\u11ff\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe4f\uff00-\uffef\u3000-\u303f\u3040-\u30ff\u31f0-\u31ff\u3190-\u319f]/

export function needsSystemFonts(text: string, fontSystem?: boolean): boolean {
  return fontSystem ?? WIDE_CHAR_RE.test(text)
}

async function rasterize(
  svg: string,
  scale: number,
  fontFamily: string | undefined,
  fontFile: string | undefined,
  systemFonts: boolean,
): Promise<Uint8Array> {
  let Resvg: typeof import("@resvg/resvg-js").Resvg
  try {
    ;({ Resvg } = await import("@resvg/resvg-js"))
  } catch {
    throw new Error("Rendering requires @resvg/resvg-js. Install it: bun add -d @resvg/resvg-js")
  }

  const fontFiles = bundledFontPaths()
  if (fontFile && existsSync(fontFile)) fontFiles.push(fontFile)
  const font = systemFonts
    ? { loadSystemFonts: true, defaultFontFamily: fontFamily ?? "Menlo", fontFiles }
    : { loadSystemFonts: false, defaultFontFamily: fontFamily ?? "JetBrainsMono", fontFiles }

  return new Resvg(svg, { fitTo: { mode: "zoom", value: scale }, font }).render().asPng()
}

/**
 * Render the terminal's viewport to PNG.
 *
 * Layout: the screen is captured as a row window (see {@link captureWindow}),
 * ANSI colors are mapped back to the theme palette, and only the needed font
 * files are loaded — the user's profile font plus the bundled monospace set,
 * or the full system font set when wide glyphs or `fontSystem` require it.
 */
export async function renderPng(
  term: Terminal,
  theme: TermlessTheme,
  options: RenderOptions = {},
  window?: RenderWindow,
): Promise<Uint8Array> {
  const win = window ?? captureWindow(term, options.autoRows ?? true)
  const readable = windowReadable(term, theme, win)
  const pngOpts = buildPngOptions(theme, options)
  const svg = screenshotSvg(readable, pngOpts)
  const systemFonts = needsSystemFonts(readable.getText(), options.fontSystem)
  return rasterize(svg, pngOpts.scale ?? 2, options.fontFamily, options.fontFile, systemFonts)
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

export function toCrlf(s: string): string {
  return s.replace(/\r?\n/g, "\r\n")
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
  const term = createTerminal({ backend: makeBackend(), cols, rows })

  const content = await Bun.file(castPath).text()
  const recording = parseAsciicast(content)
  await replayAsciicast(recording, term, { speed: Infinity })
  await term.waitForStable(16, 1000).catch(() => {})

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
  const term = createTerminal({ backend: makeBackend(), cols, rows })

  term.feed(toCrlf(input))
  const png = await renderPng(term, theme, options)
  await Bun.write(outputPath, png)
  await term.close()
  return png
}

/**
 * Count how many terminal rows a piece of ANSI text occupies after wrapping at
 * `cols` and scrolling through a `maxRows` screen. Used by the MCP server so
 * `render_text` does not guess one row per input line (which clipped wrapped
 * lines).
 */
export async function measureTextRows(input: string, cols: number, maxRows = 300): Promise<number> {
  const term = createTerminal({ backend: makeBackend(), cols, rows: maxRows })
  try {
    term.feed(toCrlf(input))
    const { totalLines } = term.getScrollback()
    let lastUsed = 0
    for (let row = 0; row < totalLines; row++) {
      if (term.getLine(row).some((cell) => cell.char !== "" && cell.char !== " ")) lastUsed = row + 1
    }
    return Math.max(3, Math.min(lastUsed || 1, maxRows))
  } finally {
    await term.close()
  }
}
