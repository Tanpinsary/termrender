import { screenshotSvg } from "@termless/core/svg"
import type { Cell, CursorState, PngScreenshotOptions, ScrollbackState, TerminalMode, TerminalReadable } from "@termless/core"
import { createXtermBackend } from "@termless/xtermjs"
import type { RenderOptions } from "@termrender/shared/protocol"
import { DEFAULT_THEME, type TermlessTheme } from "@termrender/shared/theme"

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
export function captureWindow(term: TerminalReadable, autoRows: boolean): RenderWindow {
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
    rows = Math.min(screenRows, Math.max(3, lastUsed))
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
  term: TerminalReadable,
  theme: TermlessTheme,
  window: RenderWindow,
  cols: number,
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
      return { ...cursor, x: Math.min(cursor.x, Math.max(0, cols - 1)) }
    },
    getMode: (mode: TerminalMode) => term.getMode(mode),
    getTitle: () => term.getTitle(),
    getScrollback: (): ScrollbackState => ({ viewportOffset: 0, totalLines: rows, screenLines: rows }),
  }
}

export function buildScreenshotOptions(theme: TermlessTheme, opts: RenderOptions): PngScreenshotOptions {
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
  }
}

export function renderSvg(text: string, options: RenderOptions): string {
  const cols = options.cols ?? 80
  const backend = createXtermBackend({ cols, rows: options.rows ?? 24, scrollbackLimit: 0 })
  try {
    backend.feed(new TextEncoder().encode(text))
    const theme = options.theme ?? DEFAULT_THEME
    const window = captureWindow(backend, options.autoRows ?? true)
    const view = windowReadable(backend, theme, window, cols)
    return screenshotSvg(view, buildScreenshotOptions(theme, options))
  } finally {
    backend.destroy()
  }
}
