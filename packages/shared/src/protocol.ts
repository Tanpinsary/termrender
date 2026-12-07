import type { TermlessTheme } from "./themes/types.ts"

export interface RenderOptions {
  cols?: number
  rows?: number
  theme?: TermlessTheme
  format?: "png" | "svg"
  fontHash?: string
  fontFamily?: string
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
  /** Trim trailing empty rows from the captured screen. Default true. */
  autoRows?: boolean
}

