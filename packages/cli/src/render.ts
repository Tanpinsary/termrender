import { readFile, writeFile } from "node:fs/promises"
import { cloudFetch, requireOk, syncedProfileFont } from "./cloud.ts"
import { resolveConfig, type CloudConfig } from "./config.ts"
import type { RenderOptions as WireOptions } from "@termrender/shared/protocol"
import { getSystemTheme } from "./themes/index.ts"

export interface RenderOptions extends WireOptions, CloudConfig { fontFile?: string }

export function toCrlf(s: string) { return s.replace(/\r?\n/g, "\r\n") }

export async function renderAnsi(text: string, outputPath: string, input: RenderOptions = {}) {
  const { server, token, fontFile, ...options } = input
  const config = resolveConfig({ server, token })
  options.theme ??= getSystemTheme()
  if (!options.fontHash && fontFile) {
    options.fontHash = await syncedProfileFont(fontFile, config)
    if (!options.fontHash) delete options.fontFamily
  }
  const response = await requireOk(await cloudFetch("/api/render", config, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text, options }),
  }))
  const expected = options.format === "svg" ? "image/svg+xml" : "image/png"
  if (response.headers.get("content-type")?.split(";")[0] !== expected) throw new Error("Unexpected cloud image format")
  const bytes = new Uint8Array(await response.arrayBuffer())
  await writeFile(outputPath, bytes)
  return bytes
}

export function renderStdin(input: string, outputPath: string, options?: RenderOptions) {
  return renderAnsi(toCrlf(input), outputPath, options)
}

export async function renderCast(path: string, outputPath: string, options: RenderOptions = {}) {
  const lines = (await readFile(path, "utf8")).trim().split("\n")
  const header = JSON.parse(lines.shift() ?? "")
  if (header.version !== 2) throw new Error("Expected an asciicast v2 recording")
  const output: string[] = []
  for (const line of lines) {
    if (!line.trim()) continue
    const event = JSON.parse(line)
    if (!Array.isArray(event) || event.length < 3 || typeof event[2] !== "string") throw new Error("Invalid asciicast event")
    if (event[1] === "o") output.push(event[2])
  }
  return renderAnsi(output.join(""), outputPath, { ...options, cols: options.cols ?? header.width, rows: options.rows ?? header.height })
}
