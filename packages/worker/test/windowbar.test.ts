import { describe, expect, test } from "vitest"
import { renderStdin } from "../../cli/src/render.ts"
import { DEFAULT_THEME } from "@termrender/shared/theme"
import { cleanup, countColor, diffPixels, decode, tempDir } from "./helpers.ts"
import { join } from "node:path"

describe("window bar styles", () => {
  test("rings (outlined) and colorful (filled) are visibly different", async () => {
    const dir = tempDir("bar")
    try {
      const opts = { theme: DEFAULT_THEME, rows: 3, padding: 12, borderRadius: 8 }
      const rings = await renderStdin("x\n", join(dir, "rings.png"), { ...opts, windowBar: "rings" })
      const colorful = await renderStdin("x\n", join(dir, "colorful.png"), { ...opts, windowBar: "colorful" })
      const ringImg = decode(rings)
      const colorImg = decode(colorful)
      expect(diffPixels(ringImg, colorImg)).toBeGreaterThan(500)
      // "colorful" fills the traffic lights; "rings" only strokes them.
      const red = "#ff5f57"
      expect(countColor(colorImg, red)).toBeGreaterThan(countColor(ringImg, red) * 2)
    } finally {
      cleanup(dir)
    }
  })

  test("windows style renders a different bar from rings", async () => {
    const dir = tempDir("bar-win")
    try {
      const opts = { theme: DEFAULT_THEME, rows: 3 }
      const rings = await renderStdin("x\n", join(dir, "rings.png"), { ...opts, windowBar: "rings" })
      const windows = await renderStdin("x\n", join(dir, "win.png"), { ...opts, windowBar: "windows" })
      expect(diffPixels(decode(rings), decode(windows))).toBeGreaterThan(1000)
    } finally {
      cleanup(dir)
    }
  })
})
