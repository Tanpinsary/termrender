import { spawnSync } from "node:child_process"
import { afterAll, describe, expect, test } from "vitest"
import { join } from "node:path"
import { execAndRender } from "../../cli/src/exec.ts"
import { DEFAULT_THEME } from "@termrender/shared/theme"
import { cleanup, countColor, decode, expectedRowsHeight, tempDir } from "./helpers.ts"

const dir = tempDir("exec")
afterAll(() => cleanup(dir))

describe("exec fidelity", () => {
  test("captures the visible screen, not the start of the scrollback", async () => {
    const result = await execAndRender(
      ["bash", "-c", 'printf "\\033[31mSTART\\033[0m\\n"; seq 200; printf "\\033[32mEND\\033[0m\\n"'],
      join(dir, "viewport.png"),
      { theme: DEFAULT_THEME, padding: 12, promptMode: "none", timeout: 10_000 },
    )
    const img = decode(result.png)
    // The final screen shows the tail: the green END marker is visible, the
    // red START marker has scrolled away.
    expect(countColor(img, "#0dbc79")).toBeGreaterThan(0)
    expect(countColor(img, "#cd3131")).toBe(0)
    // Fixed viewport: never taller than the requested rows (+ padding).
    expect(img.height).toBeLessThanOrEqual(expectedRowsHeight(24))
  })

  test("reports the command's exit code", async () => {
    const result = await execAndRender(["bash", "-c", "exit 3"], join(dir, "exit.png"), {
      theme: DEFAULT_THEME,
      padding: 12,
      promptMode: "none",
      timeout: 5000,
    })
    expect(result.exitCode).toBe(3)
    expect(decode(result.png).height).toBe(expectedRowsHeight(3))
  })

  test("shows the failed status in the trailing prompt", async () => {
    if (spawnSync("fish", ["--version"]).status !== 0) return // no fish → prompt generation is unavailable
    const result = await execAndRender(["bash", "-c", "exit 3"], join(dir, "status.png"), {
      theme: DEFAULT_THEME,
      padding: 12,
      promptMode: "fish",
      timeout: 5000,
    })
    const img = decode(result.png)
    // Default fish prompt renders the non-zero status in red (ANSI 1).
    expect(result.exitCode).toBe(3)
    expect(countColor(img, DEFAULT_THEME.palette[1]!)).toBeGreaterThan(0)
  })

  test("times out instead of hanging forever", async () => {
    await expect(
      execAndRender(["sleep", "2"], join(dir, "timeout.png"), {
        theme: DEFAULT_THEME,
        padding: 12,
        promptMode: "none",
        timeout: 300,
      }),
    ).rejects.toThrow(/did not exit within 300ms/)
  })
})
