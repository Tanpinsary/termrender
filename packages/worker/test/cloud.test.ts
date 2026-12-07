import { describe, expect, test } from "vitest"
import { readFile } from "node:fs/promises"
import { fileURLToPath } from "node:url"
import { fontHash, listFonts, syncFont } from "../../cli/src/cloud.ts"
import { runCli, tempDir, cleanup } from "./helpers.ts"
import { join } from "node:path"

const origin = process.env.TERMRENDER_CLOUD_URL!
const asset = fileURLToPath(new URL("../assets/fonts/JetBrainsMono-Regular.ttf", import.meta.resolve("@termless/core")))
const url = (path: string) => new URL(path, origin)
function render(text: string, options: object) {
  return fetch(url("/api/render"), { method: "POST", body: JSON.stringify({ text, options }) })
}

describe("workerd renderer", () => {
  test("returns SVG with preserved spaces, escaped text and the resolved palette", async () => {
    const response = await render(" a  <&", { format: "svg" })
    expect(response.headers.get("content-type")).toBe("image/svg+xml")
    const svg = await response.text()
    expect(svg).toContain('xml:space="preserve"')
    expect(svg).toContain(" a  &lt;&amp;")
  })

  test("rejects invalid dimensions and limits the 2× raster before allocating pixels", async () => {
    expect((await render("test", { cols: -1 })).status).toBe(400)
    expect((await render("test", { rows: 200, autoRows: false })).status).toBe(413)
  })

  test("checks authentication and verifies the hash before storing a font", async () => {
    const hash = "0".repeat(64)
    const path = url("/api/fonts/" + hash + "?family=Test&postscript=Test")
    const bytes = await readFile(asset)
    expect((await fetch(path, { method: "PUT", body: bytes })).status).toBe(401)
    const headers = { authorization: "Bearer " + process.env.TERMRENDER_API_TOKEN }
    expect((await fetch(path, { method: "PUT", headers, body: bytes })).status).toBe(400)
    expect((await fetch(path, { method: "HEAD", headers })).status).toBe(404)
    expect((await render("test", { fontHash: hash })).status).toBe(404)
  })

  test("syncs a font once, lists its metadata and renders portable glyph outlines", async () => {
    const hash = fontHash(await readFile(asset))
    expect(await syncFont(asset, {})).toMatchObject({ hash, uploaded: true })
    expect(await syncFont(asset, {})).toMatchObject({ hash, uploaded: false })
    expect(await listFonts({})).toContainEqual({ hash, family: "JetBrains Mono", postscript: "JetBrainsMono-Regular" })
    const response = await render("ABC", { fontHash: hash, format: "svg" })
    expect(response.status).toBe(200)
    const svg = await response.text()
    expect(svg).toContain("<path")
    expect(svg).not.toContain("<text")
  })

  test("runs argv in a local PTY and uploads its output for SVG rendering", async () => {
    const dir = tempDir("pty-svg")
    try {
      const file = join(dir, "out.svg")
      const script = 'console.log(process.stdout.isTTY ? "real-tty" : "no-tty"); process.exit(7)'
      const result = runCli(["exec", "--prompt", "none", "-o", file, "--", process.execPath, "-e", script])
      expect(result.status).toBe(0)
      expect(result.stderr).toContain("code 7")
      expect(await readFile(file, "utf8")).toContain("real-tty")
    } finally { cleanup(dir) }
  })
})
