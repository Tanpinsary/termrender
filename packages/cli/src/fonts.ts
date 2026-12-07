/**
 * Font-file resolution.
 *
 * iTerm2 stores a profile's font as a PostScript name (e.g.
 * `MesloLGMDZForPowerline-Regular 12`). Passing that string to a CSS
 * `font-family` does not work: CSS families are the typographic family name
 * (`Meslo LG M DZ for Powerline`), not the PostScript name — a distinction the
 * previous implementation never bridged, so the profile font silently fell back
 * to a bundled font.
 *
 * This module reads the `name` table out of local font files and maps a
 * PostScript name to `{ path, family }`, so the renderer can load the user's
 * actual font file and address it by its real family name. No system font
 * enumeration API (CoreText / fontconfig) is required.
 */

import { closeSync, openSync, readSync, readdirSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"

export interface FontMatch {
  path: string
  /** Typographic family name (nameID 16 when present, else 1). */
  family: string
  postscript: string
}

const cache = new Map<string, FontMatch | null>()
let fileList: string[] | null = null

function fontDirs(): string[] {
  if (process.platform === "linux") {
    return [join(homedir(), ".local/share/fonts"), join(homedir(), ".fonts"), "/usr/local/share/fonts", "/usr/share/fonts"]
  }
  return [
    join(homedir(), "Library/Fonts"),
    "/Library/Fonts",
    "/System/Library/Fonts",
    "/System/Library/Fonts/Supplemental",
    "/Network/Library/Fonts",
  ]
}

/** All local .ttf/.otf/.ttc files, shallow-recursive (depth 2). */
export function listFontFiles(): string[] {
  if (fileList) return fileList
  const out: string[] = []
  const walk = (dir: string, depth: number) => {
    let entries: import("node:fs").Dirent[]
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      const p = join(dir, entry.name)
      if (entry.isDirectory() && depth > 0) walk(p, depth - 1)
      else if (entry.isFile() && /\.(ttf|otf|ttc|otc)$/i.test(entry.name)) out.push(p)
    }
  }
  for (const dir of fontDirs()) walk(dir, 2)
  fileList = out
  return out
}

function readAt(fd: number, offset: number, length: number): Buffer {
  const buf = Buffer.alloc(length)
  const n = readSync(fd, buf, 0, length, offset)
  return n === length ? buf : buf.subarray(0, n)
}

interface SfntHeader {
  offset: number
  nameOffset: number
  nameLength: number
}

function sfntHeader(fd: number, offset: number): SfntHeader | null {
  const hdr = readAt(fd, offset, 12)
  if (hdr.length < 12) return null
  const numTables = hdr.readUInt16BE(4)
  if (numTables === 0 || numTables > 512) return null
  const dir = readAt(fd, offset + 12, numTables * 16)
  if (dir.length < numTables * 16) return null
  for (let i = 0; i < numTables; i++) {
    const rec = dir.subarray(i * 16, i * 16 + 16)
    const tag = rec.toString("ascii", 0, 4)
    if (tag === "name") {
      return { offset, nameOffset: rec.readUInt32BE(8), nameLength: rec.readUInt32BE(12) }
    }
  }
  return null
}

export interface RawNames {
  family?: string
  typographicFamily?: string
  postscript?: string
  full?: string
}

/** Decode one name record. Supports Windows/Unicode and Macintosh encodings. */
function decodeName(platformID: number, buf: Buffer): string {
  if (platformID === 0 || platformID === 3) {
    let s = ""
    for (let i = 0; i + 1 < buf.length; i += 2) s += String.fromCharCode(buf.readUInt16BE(i))
    return s.trim()
  }
  // Macintosh Roman: approximate with latin1; font names are ASCII in practice.
  return buf.toString("latin1").trim()
}

function readNames(fd: number, header: SfntHeader): RawNames {
  if (header.nameLength > 1024 * 1024) return {}
  const table = readAt(fd, header.nameOffset, header.nameLength)
  if (table.length < 6) return {}
  const count = table.readUInt16BE(2)
  const stringOffset = table.readUInt16BE(4)
  const names: RawNames = {}
  const record = (id: number, value: string) => {
    if (!value) return
    if (id === 1 && !names.family) names.family = value
    else if (id === 16) names.typographicFamily = value
    else if (id === 6) names.postscript = value
    else if (id === 4) names.full = value
  }
  for (let i = 0; i < count; i++) {
    const recOff = 6 + i * 12
    if (recOff + 12 > table.length) break
    const platformID = table.readUInt16BE(recOff)
    const languageID = table.readUInt16BE(recOff + 4)
    const nameID = table.readUInt16BE(recOff + 6)
    const length = table.readUInt16BE(recOff + 8)
    const offset = table.readUInt16BE(recOff + 10)
    if (![1, 4, 6, 16].includes(nameID)) continue
    // Prefer Windows/English records; fall back to any Unicode record.
    const isEnglish = platformID === 3 && (languageID === 0x409 || languageID === 0)
    if (!isEnglish && names.family && nameID !== 16) continue
    const start = stringOffset + offset
    if (start + length > table.length) continue
    record(nameID, decodeName(platformID, table.subarray(start, start + length)))
  }
  return names
}

function emptyNames(): RawNames {
  return {}
}

function mergeNames(a: RawNames, b: RawNames): RawNames {
  return {
    family: a.family ?? b.family,
    typographicFamily: a.typographicFamily ?? b.typographicFamily,
    postscript: a.postscript ?? b.postscript,
    full: a.full ?? b.full,
  }
}

/** Read names for every font contained in a file (TTC files hold several). */
function namesInFile(path: string): RawNames[] {
  let fd: number
  try {
    fd = openSync(path, "r")
  } catch {
    return []
  }
  try {
    const head = readAt(fd, 0, 12)
    if (head.length < 12) return []
    if (head.toString("ascii", 0, 4) === "ttcf") {
      const numFonts = head.readUInt32BE(8)
      if (numFonts === 0 || numFonts > 256) return []
      const offsets = readAt(fd, 12, numFonts * 4)
      const out: RawNames[] = []
      for (let i = 0; i < numFonts && i * 4 + 4 <= offsets.length; i++) {
        const header = sfntHeader(fd, offsets.readUInt32BE(i * 4))
        if (header) out.push(readNames(fd, header))
        else out.push(emptyNames())
      }
      return out
    }
    const header = sfntHeader(fd, 0)
    return header ? [readNames(fd, header)] : []
  } catch {
    return []
  } finally {
    closeSync(fd)
  }
}

/**
 * Resolve a PostScript font name (case-insensitive) to a local font file and
 * its real family name. Returns null when no local file matches.
 */
export function resolveFontFile(name: string): FontMatch | null {
  const key = name.toLowerCase()
  if (cache.has(key)) return cache.get(key) ?? null

  const normalize = (s: string) => s.toLowerCase().replace(/[\s_-]+/g, "")
  const wanted = normalize(name)
  let match: FontMatch | null = null

  files: for (const file of listFontFiles()) {
    for (const names of namesInFile(file)) {
      const ps = names.postscript
      if (!ps) continue
      const family = names.typographicFamily ?? names.family ?? ps.replace(/-.*$/, "")
      if (normalize(ps) === wanted || normalize(names.full ?? "") === wanted) {
        match = { path: file, family, postscript: ps }
        break files
      }
      if (normalize(family) === wanted && (!match || /regular$/i.test(ps))) {
        match = { path: file, family, postscript: ps }
      }
    }
  }

  cache.set(key, match)
  return match
}

/** Inspect the name records of a local font file (tests / debugging). */
export function readFontInfo(path: string): RawNames | null {
  const all = namesInFile(path)
  return all.find((n) => n.postscript) ?? all[0] ?? null
}

/** Test seam: drop the in-process font file cache. */
export function clearFontCache(): void {
  cache.clear()
  fileList = null
}
