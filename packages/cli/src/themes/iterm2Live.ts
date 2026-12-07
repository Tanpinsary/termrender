import { spawnSync } from "node:child_process"
/**
 * Live iTerm2 configuration reader.
 *
 * Instead of requiring an exported .itermcolors file, read the user's actual
 * effective profile straight from iTerm2's preferences plist
 * (~/Library/Preferences/com.googlecode.iterm2.plist): ANSI 16-color palette,
 * foreground/background/cursor, and the profile font.
 *
 * The plist is binary and contains <data> blobs, so a whole-file JSON convert
 * fails — instead each needed key is extracted individually with
 * `plutil -extract <keypath> json|raw` (macOS built-in).
 *
 * Dark-mode fidelity: profiles that use separate light/dark colors store the
 * dark palette under `... (Dark)` keys. Those are read when the system is in
 * Dark Mode, instead of always using the light palette.
 */

import type { TermlessTheme } from "@termrender/shared/theme"
import { DEFAULT_THEME } from "@termrender/shared/theme"
import { isSystemDark } from "./index.ts"
import { resolveFontFile } from "../fonts.ts"

export interface Iterm2LiveConfig {
  theme: TermlessTheme
  profileName: string
  /** CSS-usable family name derived from the profile's font. */
  fontFamily?: string
  /** Local font file backing `fontFamily`, when one could be located. */
  fontFile?: string
  /** Font point size from the profile. */
  fontSize?: number
}

const PLIST_PATH = () => `${process.env.HOME}/Library/Preferences/com.googlecode.iterm2.plist`

function plutil(keypath: string, format: "raw" | "json"): string | null {
  try {
    const proc = spawnSync("plutil", [ "-extract", keypath, format, "-o", "-", PLIST_PATH()], {
      stdio: ["ignore", "pipe", "ignore"], timeout: 5000,
    })
    if (proc.status !== 0) return null
    const out = proc.stdout.toString().trim()
    return out.length > 0 ? out : null
  } catch {
    return null
  }
}

function componentToHex(c: number): string {
  const clamped = Math.max(0, Math.min(1, c))
  return Math.round(clamped * 255)
    .toString(16)
    .padStart(2, "0")
}

function srgbLinearize(v: number): number {
  if (v <= 0.04045) return v / 12.92
  return Math.pow((v + 0.055) / 1.055, 2.4)
}

function srgbEncode(v: number): number {
  if (v <= 0.0031308) return v * 12.92
  return 1.055 * Math.pow(v, 1.0 / 2.4) - 0.055
}

/**
 * Convert Display P3 (D65) to sRGB — same gamma, different gamut.
 * Matrices from CSS Color Level 4, rounded to 6 significant digits
 * (higher precision is inaudible in 8-bit output).
 */
function p3ToSrgb(r: number, g: number, b: number): [number, number, number] {
  const rl = srgbLinearize(r)
  const gl = srgbLinearize(g)
  const bl = srgbLinearize(b)

  const x = 0.486571 * rl + 0.265668 * gl + 0.198217 * bl
  const y = 0.228975 * rl + 0.691738 * gl + 0.079287 * bl
  const z = 0.0 * rl + 0.045113 * gl + 1.043944 * bl

  const rl2 = 3.24097 * x - 1.53738 * y - 0.498611 * z
  const gl2 = -0.969244 * x + 1.87597 * y + 0.041555 * z
  const bl2 = 0.05563 * x - 0.203977 * y + 1.05697 * z

  return [srgbEncode(rl2), srgbEncode(gl2), srgbEncode(bl2)]
}

function colorAt(profileIdx: number, key: string, preferDark: boolean): string | null {
  const paths = preferDark ? [`New Bookmarks.${profileIdx}.${key} (Dark)`, `New Bookmarks.${profileIdx}.${key}`] : [`New Bookmarks.${profileIdx}.${key}`]
  for (const path of paths) {
    const json = plutil(path, "json")
    if (!json) continue
    try {
      const d = JSON.parse(json) as Record<string, unknown>
      const r = d["Red Component"] as number | undefined
      const g = d["Green Component"] as number | undefined
      const b = d["Blue Component"] as number | undefined
      if (typeof r !== "number" || typeof g !== "number" || typeof b !== "number") continue

      const colorSpace = (d["Color Space"] as string | undefined) ?? "sRGB"
      if (colorSpace === "Display P3") {
        const [sr, sg, sb] = p3ToSrgb(r, g, b)
        return `#${componentToHex(sr)}${componentToHex(sg)}${componentToHex(sb)}`
      }
      return `#${componentToHex(r)}${componentToHex(g)}${componentToHex(b)}`
    } catch {
      continue
    }
  }
  return null
}

/**
 * "MesloLGMDZForPowerline-Regular 12" → { postscript, size }.
 * The family part is a PostScript name, not a CSS family; it is resolved to the
 * font file and real family name in `loadIterm2LiveConfig`.
 */
export function parseProfileFont(raw: string): { postscript: string; size: number } | null {
  const m = /^(.+?)\s+([\d.]+)$/.exec(raw.trim())
  if (!m) return null
  return { postscript: m[1]!, size: parseFloat(m[2]!) }
}

export function findProfileIndex(profileName?: string): { idx: number; name: string } | null {
  const countRaw = plutil("New Bookmarks", "raw")
  const count = countRaw ? parseInt(countRaw, 10) : NaN
  if (isNaN(count) || count <= 0) return null

  const defaultGuid = plutil("Default Bookmark Guid", "raw")

  let fallback: { idx: number; name: string } | null = null
  for (let i = 0; i < count; i++) {
    const name = plutil(`New Bookmarks.${i}.Name`, "raw") ?? `#${i}`
    if (i === 0) fallback = { idx: 0, name }
    if (profileName) {
      if (name === profileName) return { idx: i, name }
    } else if (defaultGuid) {
      const guid = plutil(`New Bookmarks.${i}.Guid`, "raw")
      if (guid === defaultGuid) return { idx: i, name }
    }
  }
  return profileName ? null : fallback
}

/**
 * The default profile's custom command, when iTerm2 overrides the shell for it
 * (e.g. "tmux new-session", "/opt/homebrew/bin/fish"). Used for prompt-shell
 * detection: the shell your terminal actually starts is not necessarily $SHELL.
 */
export function getProfileCustomCommand(profileName?: string): string | null {
  if (process.platform !== "darwin") return null
  const profile = findProfileIndex(profileName)
  if (!profile) return null
  if (plutil(`New Bookmarks.${profile.idx}.Custom Command`, "raw") !== "Yes") return null
  return plutil(`New Bookmarks.${profile.idx}.Command`, "raw")
}

const configCache = new Map<string, Iterm2LiveConfig | null>()

/** Test seam: drop cached live profiles. */
export function clearLiveConfigCache(): void {
  configCache.clear()
}

/**
 * Read the user's live iTerm2 profile as a theme + font. Returns null when
 * not on macOS, iTerm2 has no preferences, or the named profile is missing.
 */
export function loadIterm2LiveConfig(profileName?: string): Iterm2LiveConfig | null {
  if (process.platform !== "darwin") return null
  const dark = isSystemDark()
  const cacheKey = `${profileName ?? "<default>"}::${dark ? "dark" : "light"}`
  if (configCache.has(cacheKey)) return configCache.get(cacheKey) ?? null

  const profile = findProfileIndex(profileName)
  if (!profile) {
    configCache.set(cacheKey, null)
    return null
  }

  const separateDark = plutil(`New Bookmarks.${profile.idx}.Use Separate Colors for Light and Dark Mode`, "raw") === "true"
  const preferDark = dark && separateDark

  const palette: Record<number, string> = { ...DEFAULT_THEME.palette }
  for (let i = 0; i <= 15; i++) {
    const hex = colorAt(profile.idx, `Ansi ${i} Color`, preferDark)
    if (hex) palette[i] = hex
  }

  const foreground = colorAt(profile.idx, "Foreground Color", preferDark) ?? DEFAULT_THEME.foreground
  const background = colorAt(profile.idx, "Background Color", preferDark) ?? DEFAULT_THEME.background
  const cursor = colorAt(profile.idx, "Cursor Color", preferDark) ?? DEFAULT_THEME.cursor

  const fontRaw = plutil(`New Bookmarks.${profile.idx}.Normal Font`, "raw")
  const parsedFont = fontRaw ? parseProfileFont(fontRaw) : null
  const fontMatch = parsedFont ? resolveFontFile(parsedFont.postscript) : null

  const config: Iterm2LiveConfig = {
    theme: {
      name: `iterm2:${profile.name}`,
      foreground,
      background,
      cursor,
      palette,
    },
    profileName: profile.name,
    fontFamily: fontMatch?.family ?? (parsedFont ? parsedFont.postscript.replace(/-.*$/, "") : undefined),
    fontFile: fontMatch?.path,
    fontSize: parsedFont?.size,
  }
  configCache.set(cacheKey, config)
  return config
}
