import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { afterEach, beforeEach, expect, test } from "vitest"
import { cleanup, runCli, tempDir } from "./helpers.ts"

let home: string
beforeEach(() => { home = tempDir("deploy") })
afterEach(() => cleanup(home))

function cli(args: string[], env = {}) {
  return runCli(["deploy", ...args], { env: {
    HOME: home, PATH: home + ":" + process.env.PATH,
    TERMRENDER_API_TOKEN: "", TERMRENDER_CLOUD_URL: "", ...env,
  } })
}

test("Wrangler accepts the bundled modules and assets offline", () => {
  expect(cli(["--dry-run"]).status).toBe(0)
  expect(existsSync(join(home, ".config/termrender/config.json"))).toBe(false)
}, 30000)

// The fixture inspects provider inputs without contacting a hosting account.
function provider(command: string) {
  writeFileSync(join(home, command), `#!/usr/bin/env node
const fs = require("node:fs")
const { join } = require("node:path")
const home = process.env.HOME
const args = process.argv.slice(2)
if (args[0] === "instance") { console.log("* byr-pub   https://byr.pub"); process.exit(0) }
if (args[0] === "--version") process.exit(0)
const namespace = join(home, "namespace")
if (args[0] === "kv") {
  if (args[2] === "list") console.log(JSON.stringify(fs.existsSync(namespace) ? [{title: "sample-fonts", id: "test-id"}] : []))
  else fs.writeFileSync(namespace, args[3], {flag: "wx"})
} else {
  const cfg = JSON.parse(fs.readFileSync("wrangler.jsonc"))
  const secret = args[args.indexOf("--secrets-file") + 1]
  const token = JSON.parse(fs.readFileSync(secret)).TERMRENDER_API_TOKEN
  if (!token || args.includes(token) || (fs.statSync(secret).mode & 0o777) !== 0o600) process.exit(2)
  if (!fs.existsSync(cfg.main) || !fs.existsSync(join(cfg.base_dir, "resvg_bg.wasm"))) process.exit(3)
  fs.writeFileSync(join(home, "observation"), JSON.stringify({dir: process.cwd(), id: cfg.kv_namespaces[0].id}))
  if (process.env.FAIL_DEPLOY) process.exit(4)
  if (!args.includes("--dry-run")) console.log("  https://" + cfg.name + ".byr.pub")
}
`, { mode: 0o755 })
}

test("wrkst creates and reuses KV, generates and reuses credentials, and cleans temporary files", () => {
  provider("wrkst")
  const args = ["--target", "wrkst", "--name", "sample"]
  const configPath = join(home, ".config/termrender/config.json")
  const observation = () => JSON.parse(readFileSync(join(home, "observation"), "utf8"))
  expect(cli(args).status).toBe(0)
  expect(readFileSync(join(home, "namespace"), "utf8")).toBe("sample-fonts")
  expect(observation().id).toBe("test-id")
  expect(existsSync(observation().dir)).toBe(false)
  const saved = readFileSync(configPath, "utf8")
  expect(JSON.parse(saved).server).toBe("https://sample.byr.pub")
  expect(/^[a-f0-9]{64}$/.test(JSON.parse(saved).token)).toBe(true)
  expect(statSync(configPath).mode & 0o777).toBe(0o600)
  expect(cli(args).status).toBe(0)
  expect(readFileSync(configPath, "utf8") === saved).toBe(true)
  expect(cli([...args, "--kv-id", "explicit", "--token", "changed"], { FAIL_DEPLOY: "1" }).status).toBe(1)
  expect(observation().id).toBe("explicit")
  expect(existsSync(observation().dir)).toBe(false)
  expect(readFileSync(configPath, "utf8") === saved).toBe(true)
  expect(cli([...args, "--dry-run"]).status).toBe(0)
  expect(readFileSync(configPath, "utf8") === saved).toBe(true)
})
