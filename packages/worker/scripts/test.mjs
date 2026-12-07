import { unstable_dev } from "wrangler"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { randomBytes } from "node:crypto"

const token = randomBytes(32).toString("hex")
const worker = await unstable_dev("../cli/dist/worker/index.js", {
  config: "../cli/dist/worker/wrangler.json", ip: "127.0.0.1", port: 0, local: true, persist: false, logLevel: "error",
  vars: { TERMRENDER_API_TOKEN: token },
  experimental: { disableExperimentalWarning: true, disableDevRegistry: true, watch: false },
})
try {
  const tests = spawn("pnpm", ["exec", "vitest", "run", ...process.argv.slice(2)], {
    stdio: "inherit", env: { ...process.env, TERMRENDER_CLOUD_URL: `http://127.0.0.1:${worker.port}`, TERMRENDER_API_TOKEN: token },
  })
  const [code] = await once(tests, "exit")
  process.exitCode = code ?? 1
} finally { await worker.stop() }
