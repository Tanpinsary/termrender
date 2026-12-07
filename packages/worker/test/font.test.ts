import { describe, expect, test } from "vitest"
import { listFontFiles, readFontInfo, resolveFontFile } from "../../cli/src/fonts.ts"
import { loadIterm2LiveConfig } from "../../cli/src/themes/iterm2Live.ts"
import { existsSync } from "node:fs"

describe("profile font resolution", () => {
  test("maps a local font's PostScript name back to its family and file", () => {
    const files = listFontFiles()
    expect(files.length).toBeGreaterThan(0)
    // Pick the first font file that exposes a PostScript name.
    let info: ReturnType<typeof readFontInfo> = null
    for (const file of files) {
      info = readFontInfo(file)
      if (info?.postscript) break
    }
    expect(info?.postscript).toBeTruthy()
    const match = resolveFontFile(info!.postscript!)
    expect(match).not.toBeNull()
    expect(existsSync(match!.path)).toBe(true)
    expect(match!.family.length).toBeGreaterThan(0)
  })

  test("resolves the live iTerm2 profile font (when available)", () => {
    const config = loadIterm2LiveConfig()
    if (!config?.fontFamily) {
      // No iTerm2 install / no profile font on this machine.
      expect(config === null || config?.fontFamily === undefined).toBe(true)
      return
    }
    expect(config.fontFamily.length).toBeGreaterThan(0)
    if (config.fontFile) expect(existsSync(config.fontFile)).toBe(true)
  })

  test("unknown PostScript names resolve to null", () => {
    expect(resolveFontFile("DefinitelyNotARealFont-Regular")).toBeNull()
  })
})
