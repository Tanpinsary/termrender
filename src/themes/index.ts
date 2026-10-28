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

let cachedSystemDark: { value: boolean; at: number } | null = null
const APPEARANCE_CACHE_MS = 30_000

/**
 * Whether macOS is currently in Dark Mode.
 *
 * `defaults` is a child process per call, so the result is cached briefly.
 * A plain process-lifetime cache would leave long-lived MCP sessions stuck on
 * the appearance they started with.
 */
export function isSystemDark(): boolean {
  const now = Date.now()
  if (cachedSystemDark && now - cachedSystemDark.at < APPEARANCE_CACHE_MS) return cachedSystemDark.value
  let value = false
  try {
    const result = Bun.spawnSync(["defaults", "read", "-g", "AppleInterfaceStyle"], { stderr: "ignore" })
    value = result.stdout.toString().trim() === "Dark"
  } catch {
    value = false
  }
  cachedSystemDark = { value, at: now }
  return value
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
