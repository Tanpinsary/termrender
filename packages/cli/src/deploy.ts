import { randomBytes } from "node:crypto"
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import spawn from "cross-spawn"
import { Command, Option } from "commander"
import { readConfig, saveConfig } from "./config.ts"

type Target = "cloudflare" | "wrkst"
interface DeployOptions { target: Target; name: string; kvId?: string; token?: string; dryRun?: boolean }

const providers = {
  cloudflare: { command: "wrangler", version: "4.171.0", login: "wrangler login" },
  wrkst: { command: "wrkst", version: "0.0.22", login: "wrkst login byr.pub" },
}

function providerRunner(target: Target, cwd: string, dryRun: boolean) {
  const { command, version, login } = providers[target]
  const env: NodeJS.ProcessEnv = { ...process.env, NO_COLOR: "1", WRANGLER_LOG_SANITIZE: "true", WRANGLER_LOG_PATH: join(cwd, "provider.log") }
  delete env.TERMRENDER_API_TOKEN
  const api = process.env.CLOUDFLARE_API_BASE_URL || process.env.CF_API_BASE_URL
  const expected = target === "wrkst" ? "https://byr.pub/client/v4" : "https://api.cloudflare.com/client/v4"
  if (api && api.replace(/\/$/, "") !== expected) throw new Error(`The provider API base URL does not match --target ${target}.`)
  const apiCredentials = env.CLOUDFLARE_API_TOKEN || env.CF_API_TOKEN || env.CLOUDFLARE_API_KEY || env.CF_API_KEY
  if (!dryRun && target === "wrkst" && !api && apiCredentials) {
    throw new Error("Set CLOUDFLARE_API_BASE_URL=https://byr.pub/client/v4 when using byr.pub API credentials.")
  }
  Object.assign(env, { CLOUDFLARE_API_BASE_URL: expected })
  const options = { cwd, env, encoding: "utf8" as const, maxBuffer: 16 * 1024 * 1024, input: "" }
  // Keep the provider and its newer Node runtime out of the installed CLI.
  const [major, minor] = process.versions.node.split(".").map(Number)
  const needsNode = major < 22 || (major === 22 && minor < 12)
  const installed = !needsNode && spawn.sync(command, ["--version"], options).status === 0
  const executable = installed ? command : "npx"
  const prefix = installed ? [] : ["--yes", ...(needsNode ? ["--package=node@22"] : []), `--package=${command}@${version}`, "--", command]
  if (!dryRun && !apiCredentials) {
    const interactive = process.stdin.isTTY && process.stdout.isTTY
    // wrkst chooses OAuth credentials from its active instance.
    const active = target === "cloudflare" || /^\*\s+\S+\s+https:\/\/byr\.pub\/?\s*$/m.test(
      spawn.sync(executable, [...prefix, "instance", "list"], options).stdout ?? "",
    )
    if (!active && !interactive) throw new Error("Select the byr.pub account with wrkst login byr.pub.")
    if (interactive && (!active || spawn.sync(executable, [...prefix, "whoami", "--json"], options).status !== 0)) {
      const args = target === "wrkst" ? ["login", "byr.pub"] : ["login"]
      const auth = spawn.sync(executable, [...prefix, ...args], { cwd, env, stdio: "inherit" })
      if (auth.status !== 0) throw new Error(`Authentication failed. Run ${login} and retry.`)
    }
  }
  return (args: string[]) => {
    const result = spawn.sync(executable, [...prefix, ...args], options)
    if (result.status !== 0) {
      throw new Error(`${command} ${args.slice(0, args[0] === "kv" ? 3 : 1).join(" ")} failed. Check ${command} supports --secrets-file and authenticate with ${login}, or configure provider API credentials.`)
    }
    return result.stdout
  }
}

function ensureNamespace(run: (args: string[]) => string, title: string) {
  const find = (): string | undefined => {
    const output = run(["kv", "namespace", "list"])
    let namespaces: { title: string; id: string }[]
    try { namespaces = JSON.parse(output) } catch { throw new Error("Could not read the KV namespace list. Pass --kv-id <id>.") }
    return namespaces.find(item => item.title === title)?.id
  }
  const existing = find()
  if (existing) return existing
  try { run(["kv", "namespace", "create", title]) } catch (error) {
    // A concurrent deployment may have created the same namespace.
    const created = find()
    if (created) return created
    throw error
  }
  const id = find()
  if (!id) throw new Error("Created the KV namespace but could not resolve its ID. Retry with --kv-id <id>.")
  return id
}

async function deploy(opts: DeployOptions) {
  if (!/^[a-z][a-z0-9-]{0,61}[a-z0-9]$|^[a-z]$/.test(opts.name)) throw new Error("Choose a lowercase Worker name (1–63 letters, digits or hyphens).")
  const stored = readConfig()
  const token = opts.token ?? (process.env.TERMRENDER_API_TOKEN || stored.token || randomBytes(32).toString("hex"))
  if (!token.trim()) throw new Error("Expected a non-empty token.")
  const dir = await mkdtemp(join(tmpdir(), "termrender-deploy-"))
  try {
    const artifact = new URL("./worker/", import.meta.url)
    await cp(artifact, join(dir, "worker"), { recursive: true })
    const config = JSON.parse(await readFile(new URL("wrangler.json", artifact), "utf8"))
    config.name = opts.name
    config.workers_dev = true
    const run = providerRunner(opts.target, dir, !!opts.dryRun)
    config.kv_namespaces[0].id = opts.kvId ?? (opts.dryRun ? "0".repeat(32) : ensureNamespace(run, opts.name + "-fonts"))
    config.main = "worker/" + config.main
    config.base_dir = "worker"
    config.assets.directory = "worker/" + config.assets.directory
    await writeFile(join(dir, "wrangler.jsonc"), JSON.stringify(config))
    await writeFile(join(dir, "secrets.json"), JSON.stringify({ TERMRENDER_API_TOKEN: token }), { flag: "wx", mode: 0o600 })
    const output = run(["deploy", "--config", "wrangler.jsonc", "--secrets-file", "secrets.json", ...(opts.dryRun ? ["--dry-run"] : [])])
    if (opts.dryRun) {
      console.log(`Dry run passed for ${opts.name} (${opts.target}).`)
      return
    }
    const suffix = opts.target === "wrkst" ? "byr\\.pub" : "[a-z0-9-]+\\.workers\\.dev"
    const server = output.match(new RegExp(`^\\s*(https://${opts.name}\\.${suffix})/?\\s*$`, "m"))?.[1]
    if (!server) throw new Error("Provider completed deployment but did not report the expected HTTPS Worker URL. Check the deployment and rerun with --token to reconnect.")
    saveConfig({ server, token })
    console.log(`Deployed ${server} and saved the renderer configuration.`)
  } finally { await rm(dir, { recursive: true, force: true }) }
}

export function registerDeploy(program: Command) {
  program.command("deploy").description("Deploy the bundled renderer and configure this client")
    .addOption(new Option("--target <target>", "Hosting provider").choices(["cloudflare", "wrkst"]).default("cloudflare"))
    .option("--name <worker-name>", "Worker name", "termrender")
    .option("--token <token>", "Font management token to install")
    .option("--kv-id <id>", "Existing font KV namespace ID")
    .option("--dry-run", "Validate the deployment locally")
    .action(async (opts: DeployOptions) => deploy({ ...opts, token: opts.token ?? program.opts().token }))
}
