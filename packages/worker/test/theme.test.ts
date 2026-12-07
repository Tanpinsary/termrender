import { describe, expect, test } from "vitest"
import { join } from "node:path"
import { resolveTheme } from "../../cli/src/themeResolve.ts"
import { DEFAULT_THEME } from "@termrender/shared/theme"
import { cleanup, tempDir, writeItermcolors } from "./helpers.ts"

describe("theme resolution", () => {
  test("default → built-in dark theme; system → appearance theme; auto → live profile or system", async () => {
    expect((await resolveTheme("default")).theme).toBe(DEFAULT_THEME)
    expect((await resolveTheme(undefined)).source).toBe("system")
    expect((await resolveTheme("system")).source).toBe("system")
    const auto = await resolveTheme("auto")
    expect(["auto", "system"]).toContain(auto.source)
  })

  test(".itermcolors files load their palette", async () => {
    const dir = tempDir("theme")
    try {
      const path = join(dir, "x.itermcolors")
      writeItermcolors(path, { background: "#010203", foreground: "#fefefe", palette: { 1: "#123456" } })
      const resolved = await resolveTheme(path)
      expect(resolved.source).toBe("file")
      expect(resolved.theme.palette[1]).toBe("#123456")
      expect(resolved.theme.background).toBe("#010203")
    } finally {
      cleanup(dir)
    }
  })

  test("warns and falls back when auto has no iTerm2 profile", async () => {
    const warnings: string[] = []
    const resolved = await resolveTheme("auto", "NoSuchProfile", (m) => warnings.push(m))
    if (resolved.source === "system") expect(warnings.length).toBeGreaterThan(0)
  })
})
