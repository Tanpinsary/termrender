import { createTerminal, decodePngRgba, type RgbaImage } from "@termless/core"
import { makeBackend } from "../src/render"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

export const repoRoot = join(import.meta.dir, "..")

export function tempDir(prefix = ""): string {
  return mkdtempSync(join(tmpdir(), `termrender-test-${prefix}`))
}

export function cleanup(dir: string): void {
  rmSync(dir, { recursive: true, force: true })
}

export function readPng(path: string): Uint8Array {
  return new Uint8Array(readFileSync(path))
}

export function decode(png: Uint8Array): RgbaImage {
  return decodePngRgba(png)
}

export function pixel(img: RgbaImage, x: number, y: number): [number, number, number, number] {
  const i = (y * img.width + x) * 4
  return [img.data[i]!, img.data[i + 1]!, img.data[i + 2]!, img.data[i + 3]!]
}

function hexRgb(hex: string): [number, number, number] {
  const h = hex.replace(/^#/, "")
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)]
}

/** Count pixels exactly matching `hex` (opaque). */
export function countColor(img: RgbaImage, hex: string): number {
  const [r, g, b] = hexRgb(hex)
  let count = 0
  for (let i = 0; i < img.data.length; i += 4) {
    if (img.data[i] === r && img.data[i + 1] === g && img.data[i + 2] === b && img.data[i + 3] === 255) count++
  }
  return count
}

export function countSaturated(img: RgbaImage): number {
  let count = 0
  for (let i = 0; i < img.data.length; i += 4) {
    const r = img.data[i]!, g = img.data[i + 1]!, b = img.data[i + 2]!
    if (Math.max(r, g, b) - Math.min(r, g, b) > 60) count++
  }
  return count
}

export function diffPixels(a: RgbaImage, b: RgbaImage): number {
  if (a.width !== b.width || a.height !== b.height) throw new Error(`size mismatch ${a.width}x${a.height} vs ${b.width}x${b.height}`)
  let diff = 0
  for (let i = 0; i < a.data.length; i += 4) {
    if (a.data[i] !== b.data[i] || a.data[i + 1] !== b.data[i + 1] || a.data[i + 2] !== b.data[i + 2]) diff++
  }
  return diff
}

/** Fixed cell geometry used by the renderer for the default 16px font. */
export const CELL_W = 9.6 * 2
export const CELL_H = 20 * 2

export function expectedRowsHeight(rows: number, opts: { padding?: number; windowBar?: boolean } = {}): number {
  const padding = opts.padding ?? 12
  const bar = opts.windowBar ? 40 : 0
  return (rows * 20 + padding * 2 + bar) * 2
}

function colorDict(hex: string): string {
  const [r, g, b] = hexRgb(hex)
  return `<dict>
    <key>Alpha Component</key><real>1</real>
    <key>Blue Component</key><real>${(b / 255).toFixed(6)}</real>
    <key>Color Space</key><string>sRGB</string>
    <key>Green Component</key><real>${(g / 255).toFixed(6)}</real>
    <key>Red Component</key><real>${(r / 255).toFixed(6)}</real>
  </dict>`
}

export function writeItermcolors(
  path: string,
  colors: { background: string; foreground: string; cursor?: string; palette?: Record<number, string> },
): void {
  const entries: string[] = []
  entries.push(`<key>Background Color</key>${colorDict(colors.background)}`)
  entries.push(`<key>Foreground Color</key>${colorDict(colors.foreground)}`)
  entries.push(`<key>Cursor Color</key>${colorDict(colors.cursor ?? colors.foreground)}`)
  for (const [idx, hex] of Object.entries(colors.palette ?? {})) {
    entries.push(`<key>Ansi ${idx} Color</key>${colorDict(hex)}`)
  }
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
${entries.join("\n")}
</dict></plist>`
  writeFileSync(path, xml)
}

export interface CliResult {
  status: number
  stdout: string
  stderr: string
}

/** Run the CLI in a child process (exercises argument parsing end-to-end). */
export function runCli(
  args: string[],
  options: { stdin?: string; env?: Record<string, string> } = {},
): CliResult {
  const proc = Bun.spawnSync({
    cmd: [process.execPath, "bin/termrender.ts", ...args],
    cwd: repoRoot,
    stdin: options.stdin !== undefined ? Buffer.from(options.stdin) : "ignore",
    stdout: "pipe",
    stderr: "pipe",
    env: { ...process.env, ...options.env } as Record<string, string>,
  })
  return {
    status: proc.exitCode ?? -1,
    stdout: proc.stdout.toString(),
    stderr: proc.stderr.toString(),
  }
}

/** Whether a PTY can be allocated in this environment. */
export async function canOpenPty(): Promise<boolean> {
  try {
    const term = createTerminal({ backend: makeBackend(), cols: 20, rows: 5 })
    try {
      await term.spawn(["/usr/bin/true"])
    } finally {
      await term.close()
    }
    return true
  } catch {
    return false
  }
}
