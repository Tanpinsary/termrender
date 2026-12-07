import { timingSafeEqual } from "node:crypto"
import { Resvg, initWasm } from "@resvg/resvg-wasm"
import wasm from "@resvg/resvg-wasm/index_bg.wasm"
import { z } from "zod"
import { renderSvg } from "./screen.ts"

interface Env extends WorkerBindings {
  TERMRENDER_API_TOKEN?: string
}

const color = z.string().regex(/^#(?:[a-f\d]{3}|[a-f\d]{6}|[a-f\d]{8})$/i)
const palette = z.record(z.string().regex(/^(?:[0-9]|1[0-5])$/), color)
const hashPattern = /^[0-9a-f]{64}$/
const fontName = z.string().trim().min(1).max(150)
const size = (max: number) => z.number().positive().max(max)
const options = z.strictObject({
  format: z.enum(["png", "svg"]).optional(),
  theme: z.object({ name: z.string().optional(), foreground: color, background: color, cursor: color, palette, brightPalette: palette.optional() }).optional(),
  cols: size(400).int().optional(), rows: size(300).int().optional(),
  fontHash: z.string().regex(hashPattern).optional(), fontFamily: fontName.optional(), fontSize: size(64).optional(),
  cellWidth: size(128).optional(), cellHeight: size(128).optional(),
  padding: z.number().min(0).max(128).optional(), margin: z.number().min(0).max(128).optional(),
  borderRadius: z.number().min(0).max(128).optional(), marginFill: color.optional(),
  windowBar: z.enum(["none", "rings", "colorful", "windows"]).optional(),
  windowBarSize: size(128).optional(), windowTitle: z.string().max(256).optional(), autoRows: z.boolean().optional(),
})
const payload = z.object({ text: z.string(), options: options.default({}) })
const files = ["JetBrainsMono-Regular.ttf", "SymbolsNerdFontMono-Regular.ttf", "NotoSansSymbols2-Regular.ttf", "NotoEmoji-Regular.ttf"]
interface FontMeta { family: string; postscript: string }
let defaults: Uint8Array[] | undefined
let lastFont: { hash: string; bytes: Uint8Array; family: string } | undefined
let ready: Promise<void> | undefined

class HttpError extends Error {
  constructor(readonly status: number, message: string) { super(message) }
}

async function body(request: Request, limit: number) {
  const reader = request.body?.getReader()
  if (!reader) throw new HttpError(400, "Missing request body")
  const chunks: Uint8Array[] = []
  let length = 0
  for (;;) {
    const { value, done } = await reader.read()
    if (done) break
    length += value.length
    if (length > limit) {
      await reader.cancel()
      throw new HttpError(413, "Request exceeds byte limit")
    }
    chunks.push(value)
  }
  const bytes = new Uint8Array(length)
  let offset = 0
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length }
  return bytes
}

async function defaultFonts(env: Env) {
  if (!defaults) {
    const loaded = await Promise.all(files.map(async file => {
      const response = await env.ASSETS.fetch("https://assets.local/fonts/" + file)
      if (!response.ok) throw new Error("Missing font asset")
      return new Uint8Array(await response.arrayBuffer())
    }))
    defaults = loaded
  }
  return defaults
}

async function customFont(hash: string, env: Env) {
  if (lastFont?.hash === hash) return lastFont
  const { value, metadata } = await env.FONTS_KV.getWithMetadata<FontMeta>(hash, "arrayBuffer")
  if (!value || !metadata) throw new HttpError(404, "Unknown font hash")
  return lastFont = { hash, bytes: new Uint8Array(value), family: metadata.family }
}

async function render(request: Request, env: Env) {
  const bytes = await body(request, 2 * 1024 * 1024)
  const { text, options } = payload.parse(JSON.parse(new TextDecoder().decode(bytes)))
  const custom = options.fontHash ? await customFont(options.fontHash, env) : undefined
  const family = options.fontFamily ?? custom?.family ?? "JetBrains Mono"
  const svg = renderSvg(text, { ...options, fontFamily: family })
  const headers = { "cache-control": "no-store", "content-type": "image/svg+xml", "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'" }
  if (options.format === "svg" && !custom) return new Response(svg, { headers })
  const fonts = await defaultFonts(env)
  await (ready ??= initWasm(wasm))
  const renderer = new Resvg(svg, { fitTo: { mode: "zoom", value: 2 }, font: {
    fontBuffers: custom ? [custom.bytes, ...fonts] : fonts, defaultFontFamily: family, monospaceFamily: family,
  } })
  try {
    if (options.format === "svg") return new Response(renderer.toString(), { headers })
    if (Math.ceil(renderer.width * 2) * Math.ceil(renderer.height * 2) > 8_000_000) throw new HttpError(413, "PNG exceeds 8 megapixels")
    const image = renderer.render()
    try { return new Response(new Uint8Array(image.asPng()), { headers: { ...headers, "content-type": "image/png" } }) }
    finally { image.free() }
  } finally { renderer.free() }
}

const encoder = new TextEncoder()
async function fonts(request: Request, url: URL, env: Env) {
  const supplied = request.headers.get("authorization") ?? ""
  const token = env.TERMRENDER_API_TOKEN
  if (!token || !timingSafeEqual(
    await crypto.subtle.digest("SHA-256", encoder.encode(supplied)),
    await crypto.subtle.digest("SHA-256", encoder.encode("Bearer " + token)),
  )) throw new HttpError(401, "Font management requires a bearer token")
  const hash = url.pathname.slice("/api/fonts/".length)
  if (request.method === "GET" && url.pathname === "/api/fonts") {
    const page = await env.FONTS_KV.list<FontMeta>({ cursor: url.searchParams.get("cursor") ?? undefined })
    return Response.json({ fonts: page.keys.map(k => ({ hash: k.name, ...k.metadata })), cursor: page.list_complete ? null : page.cursor })
  }
  if (!hashPattern.test(hash)) throw new HttpError(400, "Expected SHA-256 font hash")
  if (request.method === "HEAD") {
    const page = await env.FONTS_KV.list({ prefix: hash, limit: 1 })
    return new Response(null, { status: page.keys[0]?.name === hash ? 200 : 404 })
  }
  if (request.method !== "PUT") throw new HttpError(405, "Expected HEAD or PUT")
  const family = fontName.parse(url.searchParams.get("family"))
  const postscript = fontName.parse(url.searchParams.get("postscript"))
  const bytes = await body(request, 8 * 1024 * 1024)
  const signature = new DataView(bytes.buffer)
  if (bytes.length < 12 || ![0x00010000, 0x4f54544f, 0x74746366, 0x74727565].includes(signature.getUint32(0))) throw new HttpError(400, "Expected OpenType or TrueType font")
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))
  if (Array.from(digest, n => n.toString(16).padStart(2, "0")).join("") !== hash) throw new HttpError(400, "Font hash mismatch")
  await env.FONTS_KV.put(hash, bytes, { metadata: { family, postscript } })
  return new Response(null, { status: 201 })
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url)
    try {
      if (url.pathname === "/api/render") {
        if (request.method !== "POST") throw new HttpError(405, "Expected POST")
        return await render(request, env)
      }
      if (url.pathname === "/api/fonts" || url.pathname.startsWith("/api/fonts/")) return await fonts(request, url, env)
      return new Response("Not found", { status: 404 })
    } catch (error) {
      if (error instanceof HttpError) return new Response(error.message, { status: error.status })
      if (error instanceof z.ZodError || error instanceof SyntaxError) return new Response("Invalid render or font parameters", { status: 400 })
      console.error("Renderer failed", error instanceof Error ? error.name : "Unknown error")
      return new Response("Rendering failed", { status: 500 })
    }
  },
} satisfies ExportedHandler<Env>
