import { randomUUID } from "node:crypto"
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, join } from "node:path"
import type { Command } from "commander"

export interface CloudConfig { server?: string; token?: string }

function configPath() {
  return join(homedir(), ".config", "termrender", "config.json")
}

function keyName(key: string): keyof CloudConfig {
  if (key === "server" || key === "token") return key
  throw new Error("Choose a config key: server or token.")
}

function validateServer(value: string) {
  let url: URL
  try { url = new URL(value) } catch { throw new Error("Expected a renderer URL starting with https:// or http://.") }
  if (!["https:", "http:"].includes(url.protocol) || url.username || url.password || url.search || url.hash || url.pathname !== "/") {
    throw new Error("Use the renderer origin, such as https://renderer.example.com.")
  }
  return url.origin
}

export function readConfig(): CloudConfig {
  let raw: string
  try { raw = readFileSync(configPath(), "utf8") } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {}
    throw error
  }
  try {
    const data = JSON.parse(raw)
    if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error()
    const config: CloudConfig = {}
    if (data.server !== undefined) config.server = validateServer(data.server)
    if (data.token !== undefined) {
      if (typeof data.token !== "string" || !data.token.trim()) throw new Error()
      config.token = data.token
    }
    return config
  } catch { throw new Error(`Invalid termrender configuration in ${configPath()}.`) }
}

export function saveConfig(config: CloudConfig) {
  const path = configPath()
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
  const temporary = path + "." + randomUUID()
  try {
    writeFileSync(temporary, JSON.stringify(config, null, 2) + "\n", { flag: "wx", mode: 0o600 })
    renameSync(temporary, path)
  } finally { rmSync(temporary, { force: true }) }
}

export function resolveConfig(flags: CloudConfig = {}) {
  const stored = readConfig()
  const server = flags.server ?? (process.env.TERMRENDER_CLOUD_URL || stored.server)
  if (!server) throw new Error("No renderer configured. Run termrender deploy or termrender config set server <url>.")
  return { server: validateServer(server), token: flags.token ?? (process.env.TERMRENDER_API_TOKEN || stored.token) }
}

export function registerConfig(program: Command) {
  const cmd = program.command("config").description("Manage saved renderer settings")
  cmd.command("set <key> <value>").action((key, value) => {
    const name = keyName(key)
    if (!value.trim()) throw new Error("Expected a non-empty value.")
    saveConfig({ ...readConfig(), [name]: name === "server" ? validateServer(value) : value })
  })
  cmd.command("unset <key>").action(key => {
    const data = readConfig()
    delete data[keyName(key)]
    saveConfig(data)
  })
  cmd.command("get <key>").option("--reveal", "Display the saved token").action((key, opts) => {
    const value = readConfig()[keyName(key)]
    if (value === undefined) { process.exitCode = 1; return }
    console.log(key === "token" && !opts.reveal ? "[redacted]" : value)
  })
  cmd.command("show").option("--reveal", "Display the saved token").action(opts => {
    const data = readConfig()
    if (data.token && !opts.reveal) data.token = "[redacted]"
    console.log(JSON.stringify(data, null, 2))
  })
}
