import type { TermlessTheme } from "./types"
import { DEFAULT_THEME } from "./types"
import { DEFAULT_LIGHT_THEME } from "./types"
import { parseIterm2Theme } from "./iterm2"

/**
 * Parse a theme file. termrender supports exactly one theme format — exported
 * iTerm2 color schemes (.itermcolors / plist XML) — so no format sniffing
 * remains after the OMP/OMZ reader was removed.
 */
export function loadTheme(raw: string): TermlessTheme {
  return parseIterm2Theme(raw)
}

export function getSystemTheme(): TermlessTheme {
  try {
    const result = Bun.spawnSync(["defaults", "read", "-g", "AppleInterfaceStyle"])
    const style = result.stdout.toString().trim()
    if (style === "Dark") {
      return DEFAULT_THEME
    }
    return DEFAULT_LIGHT_THEME
  } catch {
    return DEFAULT_THEME
  }
}

export type { TermlessTheme }
export { parseIterm2Theme, DEFAULT_THEME, DEFAULT_LIGHT_THEME }
