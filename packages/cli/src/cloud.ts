import { createHash } from "node:crypto"
import { readFile } from "node:fs/promises"
import { existsSync } from "node:fs"
import { readFontInfo, resolveFontFile } from "./fonts.ts"
import { resolveConfig, type CloudConfig } from "./config.ts"
type Endpoint = ReturnType<typeof resolveConfig>

export function cloudFetch(path: string, config: Endpoint, init: RequestInit = {}) {
  const url = new URL(path, config.server)
  return fetch(url, { ...init, redirect: "error", signal: AbortSignal.timeout(60_000) })
}

async function fontRequest(path: string, config: Endpoint, init: RequestInit = {}) {
  const token = config.token
  if (!token) throw new Error("Run termrender config set token <token> or set TERMRENDER_API_TOKEN to manage fonts")
  return cloudFetch(path, config, { ...init, headers: { authorization: "Bearer " + token } })
}

export async function requireOk(response: Response) {
  if (!response.ok) throw new Error(`Cloud renderer returned HTTP ${response.status}: ${(await response.text()).slice(0, 240)}`)
  return response
}

async function hasFont(hash: string, config: Endpoint) {
  const response = await fontRequest("/api/fonts/" + hash, config, { method: "HEAD" })
  if (response.status === 404) return false
  await requireOk(response)
  return true
}
export function fontHash(bytes: Uint8Array) { return createHash("sha256").update(bytes).digest("hex") }

export async function syncedProfileFont(path: string, config: Endpoint) {
  if (!config.token) return undefined
  const hash = fontHash(await readFile(path))
  return await hasFont(hash, config) ? hash : undefined
}

export async function syncFont(name: string, flags: CloudConfig) {
  const config = resolveConfig(flags)
  const match = existsSync(name) ? undefined : resolveFontFile(name)
  const path = match?.path ?? name
  const info = readFontInfo(path)
  const family = match?.family ?? info?.typographicFamily ?? info?.family
  const postscript = match?.postscript ?? info?.postscript
  if (!family || !postscript) throw new Error("Could not resolve font family and PostScript name: " + name)
  const bytes = await readFile(path)
  const hash = fontHash(bytes)
  const exists = await hasFont(hash, config)
  if (!exists) {
    const query = new URLSearchParams({ family, postscript })
    await requireOk(await fontRequest("/api/fonts/" + hash + "?" + query, config, { method: "PUT", body: bytes }))
  }
  return { hash, family, postscript, uploaded: !exists }
}

export async function listFonts(flags: CloudConfig) {
  const config = resolveConfig(flags)
  const fonts: { hash: string; family: string; postscript: string }[] = []
  let cursor: string | null = null
  do {
    const query: string = cursor ? "?" + new URLSearchParams({ cursor }) : ""
    const response = await requireOk(await fontRequest("/api/fonts" + query, config))
    const page = await response.json() as { fonts: typeof fonts; cursor: string | null }
    fonts.push(...page.fonts)
    cursor = page.cursor
  } while (cursor)
  return fonts
}
