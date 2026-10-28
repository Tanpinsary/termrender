import type { TermlessTheme } from "./themes"
import { DEFAULT_THEME, getSystemTheme } from "./themes"
import { loadTheme } from "./themes"
import { loadIterm2LiveConfig } from "./themes/iterm2Live"

export interface ResolvedTheme {
  theme: TermlessTheme
  fontFamily?: string
  /** Local font file for `fontFamily` (from the live iTerm2 profile). */
  fontFile?: string
  fontSize?: number
  /** Which theme source was actually used, for diagnostics. */
  source: "system" | "default" | "auto" | "file"
}

/**
 * Resolve a `--theme` value shared by the CLI and the MCP server:
 *  - undefined / "system": built-in light/dark theme following macOS appearance
 *  - "auto": live iTerm2 profile (colors + font)
 *  - "default": built-in dark theme (deterministic)
 *  - path: exported iTerm2 .itermcolors file
 */
export async function resolveTheme(
  requested: string | undefined,
  profile?: string,
  onWarn?: (message: string) => void,
): Promise<ResolvedTheme> {
  if (!requested || requested === "system") {
    return { theme: getSystemTheme(), source: "system" }
  }
  if (requested === "default") {
    return { theme: DEFAULT_THEME, source: "default" }
  }
  if (requested === "auto") {
    const live = loadIterm2LiveConfig(profile)
    if (!live) {
      onWarn?.("--theme auto found no live iTerm2 profile; using the system theme")
      return { theme: getSystemTheme(), source: "system" }
    }
    onWarn?.(`Using iTerm2 profile "${live.profileName}" (colors + font)`)
    return {
      theme: live.theme,
      fontFamily: live.fontFamily,
      fontFile: live.fontFile,
      fontSize: live.fontSize,
      source: "auto",
    }
  }

  const file = Bun.file(requested)
  if (!(await file.exists())) throw new Error(`Theme file not found: ${requested}`)
  return { theme: loadTheme(await file.text()), source: "file" }
}
