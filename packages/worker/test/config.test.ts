import { afterEach, expect, test } from "vitest"
import { existsSync, statSync } from "node:fs"
import { join } from "node:path"
import { cleanup, runCli, tempDir } from "./helpers.ts"

const homes: string[] = []
function isolated() {
  const home = tempDir("home")
  homes.push(home)
  const env = { HOME: home, TERMRENDER_API_TOKEN: "", TERMRENDER_CLOUD_URL: "" }
  return { home, cli: (args: string[], overrides = {}) => runCli(args, { env: { ...env, ...overrides } }) }
}
afterEach(() => { for (const home of homes.splice(0)) cleanup(home) })

test("config commands store mode 0600, redact by default, reveal explicitly and unset", () => {
  const { home, cli } = isolated()
  expect(cli(["config", "set", "token", "test-value"]).status).toBe(0)
  expect(statSync(join(home, ".config/termrender/config.json")).mode & 0o777).toBe(0o600)
  expect(JSON.parse(cli(["config", "show"]).stdout)).toEqual({ token: "[redacted]" })
  expect(cli(["config", "get", "token"]).stdout.trim()).toBe("[redacted]")
  expect(cli(["config", "get", "token", "--reveal"]).stdout.trim()).toBe("test-value")
  expect(cli(["config", "unset", "token"]).status).toBe(0)
  expect(cli(["config", "get", "token"]).status).toBe(1)
})

test("missing server fails before input, font lookup or command execution", () => {
  const { home, cli } = isolated()
  const marker = join(home, "ran")
  for (const args of [["exec", "--", "touch", marker], ["render", "missing.cast"], ["font", "sync", "missing.ttf"], ["font", "list"]]) {
    const result = cli(args)
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("termrender config set server <url>")
  }
  expect(existsSync(marker)).toBe(false)
})

test("font management resolves flags before environment before saved settings", () => {
  const { cli } = isolated()
  const server = process.env.TERMRENDER_CLOUD_URL!
  const token = process.env.TERMRENDER_API_TOKEN!
  // The token belongs only to the ephemeral local workerd.
  expect(cli(["config", "set", "server", server]).status).toBe(0)
  expect(cli(["config", "set", "token", token]).status).toBe(0)
  expect(cli(["font", "list"]).status).toBe(0)
  expect(cli(["font", "list"], { TERMRENDER_API_TOKEN: "unprivileged" }).stderr).toContain("401")
  expect(cli(["config", "set", "server", "http://127.0.0.1:1"]).status).toBe(0)
  expect(cli(["font", "list"], { TERMRENDER_CLOUD_URL: server }).status).toBe(0)
  const override = cli(["--server", server, "--token", token, "font", "list"], {
    TERMRENDER_CLOUD_URL: "http://127.0.0.1:1", TERMRENDER_API_TOKEN: "unprivileged",
  })
  expect(override.status).toBe(0)
})
