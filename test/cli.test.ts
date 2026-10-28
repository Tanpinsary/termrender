import { afterAll, describe, expect, test } from "bun:test"
import { existsSync } from "node:fs"
import { join } from "node:path"
import { canOpenPty, cleanup, decode, expectedRowsHeight, readPng, runCli, tempDir } from "./helpers"

const dir = tempDir("cli")
afterAll(() => cleanup(dir))
const hasPty = await canOpenPty()

function out(name: string): string {
  return join(dir, name)
}

describe("CLI end-to-end", () => {
  test("renders piped text, trims by default, and writes a valid PNG", () => {
    const result = runCli(["render", "-o", out("three.png")], { stdin: "a\nb\nc\n" })
    expect(result.status).toBe(0)
    expect(result.stdout).toContain("Screenshot saved")
    const png = readPng(out("three.png"))
    const img = decode(png)
    expect(img.height).toBe(expectedRowsHeight(3))
  })

  test("--no-auto-rows keeps the full terminal height", () => {
    const result = runCli(["render", "--no-auto-rows", "-o", out("full.png")], { stdin: "a\nb\n" })
    expect(result.status).toBe(0)
    expect(decode(readPng(out("full.png"))).height).toBe(expectedRowsHeight(24))
  })

  test("--theme default is accepted; missing theme files fail clearly", () => {
    const ok = runCli(["render", "--theme", "default", "-o", out("default.png")], { stdin: "x\n" })
    expect(ok.status).toBe(0)
    expect(existsSync(out("default.png"))).toBe(true)

    const missing = runCli(["render", "--theme", "/nonexistent/theme.itermcolors", "-o", out("bad.png")], {
      stdin: "x\n",
    })
    expect(missing.status).toBe(1)
    expect(missing.stderr).toContain("Theme file not found")
  })

  test("invalid window-bar values are rejected", () => {
    const result = runCli(["render", "--window-bar", "sparkles", "-o", out("bad-bar.png")], { stdin: "x\n" })
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("Invalid --window-bar")
  })

  test.skipIf(!hasPty)("reports the command exit code on stderr", () => {
    const result = runCli(["exec", "--prompt", "none", "-o", out("fail.png"), "--", "bash", "-c", "exit 3"])
    expect(result.status).toBe(0)
    expect(result.stderr).toContain("Command exited with code 3")
    expect(existsSync(out("fail.png"))).toBe(true)
  })
})
