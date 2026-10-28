import { afterAll, describe, expect, test } from "bun:test"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js"
import { canOpenPty, cleanup, decode, repoRoot, tempDir } from "./helpers"
import { join } from "node:path"

const hasPty = await canOpenPty()
const dir = tempDir("mcp")
afterAll(() => cleanup(dir))

interface ImageBlock {
  type: "image"
  data: string
  mimeType: string
}
interface TextBlock {
  type: "text"
  text: string
}

async function withClient(
  env: Record<string, string>,
  fn: (client: Client) => Promise<void>,
): Promise<void> {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["bin/termrender-mcp.ts"],
    cwd: repoRoot,
    env,
    stderr: "ignore",
  })
  const client = new Client({ name: "termrender-test", version: "0.0.0" })
  await client.connect(transport)
  try {
    await fn(client)
  } finally {
    await client.close()
  }
}

function baseEnv(extra: Record<string, string> = {}): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && k !== "TERMRENDER_MCP_ALLOW_EXEC") env[k] = v
  return { ...env, ...extra }
}

describe("MCP tools", () => {
  test("render_text returns a PNG image plus metadata", async () => {
    await withClient(baseEnv(), async (client) => {
      const result = await client.callTool({
        name: "render_text",
        arguments: { text: "\x1b[31mhello\x1b[0m\nworld", cols: 40, rows: 6, theme: "default", padding: 12 },
      })
      const content = result.content as Array<ImageBlock | TextBlock>
      expect(result.isError).toBeFalsy()
      const image = content.find((c) => c.type === "image") as ImageBlock
      const text = content.find((c) => c.type === "text") as TextBlock
      expect(image.mimeType).toBe("image/png")
      expect(text.text).toContain("Saved to")
      const png = Buffer.from(image.data, "base64")
      const img = decode(new Uint8Array(png))
      expect(img.width).toBeGreaterThan(100)
      expect(img.height).toBeGreaterThan(20)
    })
  })

  test("render_text measures wrapped rows instead of guessing from newlines", async () => {
    await withClient(baseEnv(), async (client) => {
      const result = await client.callTool({
        name: "render_text",
        arguments: { text: "x".repeat(200), cols: 20, theme: "default", padding: 12 },
      })
      const content = result.content as Array<ImageBlock | TextBlock>
      const image = content.find((c) => c.type === "image") as ImageBlock
      const img = decode(new Uint8Array(Buffer.from(image.data, "base64")))
      // 200 chars at 20 cols wrap to ~10 rows — definitely more than the old
      // 1-line estimate (clamped to 3 rows).
      expect(img.height).toBeGreaterThan(300)
    })
  })

  test("render_command is disabled unless explicitly enabled", async () => {
    await withClient(baseEnv(), async (client) => {
      const result = await client.callTool({
        name: "render_command",
        arguments: { command: ["echo", "should-not-run"], prompt: "none", theme: "default" },
      })
      expect(result.isError).toBe(true)
      const text = (result.content as TextBlock[]).find((c) => c.type === "text") as TextBlock
      expect(text.text).toContain("TERMRENDER_MCP_ALLOW_EXEC=1")
    })
  })

  test.skipIf(!hasPty)("render_command reports the exit code when enabled", async () => {
    await withClient(baseEnv({ TERMRENDER_MCP_ALLOW_EXEC: "1" }), async (client) => {
      const result = await client.callTool({
        name: "render_command",
        arguments: {
          command: ["bash", "-c", "exit 3"],
          prompt: "none",
          theme: "default",
          outputPath: join(dir, "mcp-exec.png"),
        },
      })
      expect(result.isError).toBeFalsy()
      const content = result.content as Array<ImageBlock | TextBlock>
      const text = content.find((c) => c.type === "text") as TextBlock
      expect(text.text).toContain("Exit code: 3")
    })
  })
})
