import { describe, expect, test } from "bun:test"
import { needsSystemFonts, renderCast, renderStdin } from "../src/render"
import { DEFAULT_THEME } from "../src/themes/types"
import { cleanup, decode, diffPixels, expectedRowsHeight, tempDir } from "./helpers"
import { writeFileSync } from "node:fs"
import { join } from "node:path"

const lines = Array.from({ length: 40 }, (_, i) => `line ${i + 1}`)
const head24 = lines.slice(0, 24)
const tail24 = lines.slice(16)

function pngPath(dir: string, name: string): string {
  return join(dir, name)
}

describe("font selection", () => {
  test("wide text auto-selects the system-font path unless explicitly disabled", () => {
    expect(needsSystemFonts("中文测试", undefined)).toBe(true)
    expect(needsSystemFonts("plain ascii", undefined)).toBe(false)
    expect(needsSystemFonts("中文测试", false)).toBe(false)
    expect(needsSystemFonts("plain ascii", true)).toBe(true)
  })
})

describe("screen capture semantics", () => {
  test("renders the visible screen (tail), not the start of the scrollback", async () => {
    const dir = tempDir("viewport")
    try {
      const full = await renderStdin(lines.join("\n") + "\n", pngPath(dir, "full.png"), {
        theme: DEFAULT_THEME,
        rows: 24,
      })
      const tail = await renderStdin(tail24.join("\n") + "\n", pngPath(dir, "tail.png"), {
        theme: DEFAULT_THEME,
        rows: 24,
      })
      const head = await renderStdin(head24.join("\n") + "\n", pngPath(dir, "head.png"), {
        theme: DEFAULT_THEME,
        rows: 24,
      })
      expect(diffPixels(decode(full), decode(tail))).toBe(0)
      expect(diffPixels(decode(full), decode(head))).toBeGreaterThan(1000)
    } finally {
      cleanup(dir)
    }
  })

  test("auto-trims trailing empty rows (3 lines → 3 rows)", async () => {
    const dir = tempDir("trim")
    try {
      const png = await renderStdin("a\nb\nc\n", pngPath(dir, "s3.png"), { theme: DEFAULT_THEME, padding: 12 })
      expect(decode(png).height).toBe(expectedRowsHeight(3))
    } finally {
      cleanup(dir)
    }
  })

  test("--no-auto-rows keeps the full terminal height", async () => {
    const dir = tempDir("no-trim")
    try {
      const png = await renderStdin("a\nb\nc\n", pngPath(dir, "s3.png"), {
        theme: DEFAULT_THEME,
        padding: 12,
        autoRows: false,
      })
      expect(decode(png).height).toBe(expectedRowsHeight(24))
    } finally {
      cleanup(dir)
    }
  })

  test("cast replay captures the final screen, not its beginning", async () => {
    const dir = tempDir("cast")
    try {
      const castPath = pngPath(dir, "long.cast")
      const cast = [
        JSON.stringify({ version: 2, width: 80, height: 24, timestamp: 0, env: { TERM: "xterm-256color" } }),
        JSON.stringify([0.1, "o", lines.join("\r\n") + "\r\n"]),
      ].join("\n")
      writeFileSync(castPath, cast)
      const castPng = await renderCast(castPath, pngPath(dir, "cast.png"), { theme: DEFAULT_THEME })
      const tail = await renderStdin(tail24.join("\n") + "\n", pngPath(dir, "tail.png"), {
        theme: DEFAULT_THEME,
        rows: 24,
      })
      expect(diffPixels(decode(castPng), decode(tail))).toBe(0)
    } finally {
      cleanup(dir)
    }
  })

  test("CRLF input is not double-converted", async () => {
    const dir = tempDir("crlf")
    try {
      const lf = await renderStdin("a\nb\n", pngPath(dir, "lf.png"), { theme: DEFAULT_THEME })
      const crlf = await renderStdin("a\r\nb\r\n", pngPath(dir, "crlf.png"), { theme: DEFAULT_THEME })
      expect(diffPixels(decode(lf), decode(crlf))).toBe(0)
    } finally {
      cleanup(dir)
    }
  })
})
