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

let cachedSystemDark: boolean | null = null

/**
 * Whether macOS is currently in Dark Mode.
 *
 * `defaults` is a child process per call, so the result is cached for the
 * process lifetime (renders and prompt generation both need it).
 */
export function isSystemDark(): boolean {
  if (cachedSystemDark !== null) return cachedSystemDark
  try {
    const result = Bun.spawnSync(["defaults", "read", "-g", "AppleInterfaceStyle"], { stderr: "ignore" })
    cachedSystemDark = result.stdout.toString().trim() === "Dark"
  } catch {
    cachedSystemDark = false
  }
  return cachedSystemDark
}

export function getSystemTheme(): TermlessTheme {
  return isSystemDark() ? DEFAULT_THEME : DEFAULT_LIGHT_THEME
}

/** Test seam: forget the cached system appearance. */
export function resetSystemAppearanceCache(): void {
  cachedSystemDark = null
}

export type { TermlessTheme }
export { parseIterm2Theme, DEFAULT_THEME, DEFAULT_LIGHT_THEME }
