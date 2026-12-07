import { readFile } from "node:fs/promises"
import { buildPaletteMap } from "../src/screen.ts"
import { describe, expect, test } from "vitest"
import { loadTheme } from "../../cli/src/themes/index.ts"
import { DEFAULT_THEME } from "@termrender/shared/theme"
import { renderStdin } from "../../cli/src/render.ts"
import { cleanup, countColor, decode, tempDir, writeItermcolors } from "./helpers.ts"
import { join } from "node:path"

describe("16-color theme palette", () => {
  test("buildPaletteMap maps every fallback ANSI color to the theme palette", () => {
    const map = buildPaletteMap({
      foreground: "#ffffff",
      background: "#000000",
      cursor: "#ffffff",
      palette: { 1: "#123456", 2: "#00aa00", 4: "#224466" },
    })
    expect(map.get(0x800000)).toEqual([0x12, 0x34, 0x56])
    expect(map.get(0x008000)).toEqual([0x00, 0xaa, 0x00])
    expect(map.get(0x000080)).toEqual([0x22, 0x44, 0x66])
  })

  test("ANSI output is rendered with the .itermcolors palette, not xterm fallbacks", async () => {
    const dir = tempDir("palette")
    try {
      const themePath = join(dir, "custom.itermcolors")
      writeItermcolors(themePath, {
        background: "#101010",
        foreground: "#eeeeee",
        palette: { 1: "#123456", 2: "#00aa00", 4: "#224466" },
      })
      const theme = loadTheme(await readFile(themePath, "utf8"))
      const input = "\x1b[31mXXX\x1b[0m \x1b[32mYYY\x1b[0m \x1b[34mZZZ\x1b[0m\n"
      const png = await renderStdin(input, join(dir, "out.png"), { theme, rows: 3 })
      const img = decode(png)

      expect(countColor(img, "#123456")).toBeGreaterThan(10)
      expect(countColor(img, "#00aa00")).toBeGreaterThan(10)
      expect(countColor(img, "#224466")).toBeGreaterThan(10)
      // xterm.js fallback colors must not survive.
      expect(countColor(img, "#800000")).toBe(0)
      expect(countColor(img, "#008000")).toBe(0)
      // Background comes from the theme.
      expect(countColor(img, "#101010")).toBeGreaterThan(img.width * img.height * 0.5)
    } finally {
      cleanup(dir)
    }
  })

  test("default (built-in) theme palette is honored too", async () => {
    const dir = tempDir("palette-default")
    try {
      const png = await renderStdin("\x1b[31mXXX\x1b[0m\n", join(dir, "out.png"), {
        theme: DEFAULT_THEME,
        rows: 3,
      })
      const img = decode(png)
      expect(countColor(img, DEFAULT_THEME.palette[1]!)).toBeGreaterThan(10)
      expect(countColor(img, "#800000")).toBe(0)
    } finally {
      cleanup(dir)
    }
  })
})
