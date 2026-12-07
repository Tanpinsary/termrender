import assert from "node:assert/strict"
import { execFileSync, spawnSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

const cli = fileURLToPath(new URL("../packages/cli/", import.meta.url))
const dir = mkdtempSync(join(tmpdir(), "termrender-npm-"))
const npm = (args, cwd) => execFileSync("npm", args, { cwd, encoding: "utf8" })
try {
  const [preview] = JSON.parse(npm(["pack", "--dry-run", "--json"], cli))
  const files = preview.files.map(file => file.path)
  const expected = ["package.json", "README.md", "LICENSE", "dist/termrender.js", "dist/termrender-mcp.js",
    "dist/worker/index.js", "dist/worker/resvg_bg.wasm", "dist/worker/wrangler.json",
    ...["JetBrainsMono", "SymbolsNerdFontMono", "NotoSansSymbols2", "NotoEmoji"].map(font => `dist/worker/assets/fonts/${font}-Regular.ttf`),
    ...["MPL-2.0", "Nerd-Fonts", "NOTICES", "OFL", "val-parsers", "xterm"].map(name => `licenses/${name}.txt`),
  ]
  assert.deepEqual([...files].sort(), expected.sort(), "Unexpected npm pack contents")
  const [packed] = JSON.parse(npm(["pack", "--json", "--pack-destination", dir], cli))
  assert.deepEqual(packed.files, preview.files)
  console.log(`${packed.filename}: ${packed.size} bytes compressed, ${packed.unpackedSize} unpacked\n${files.join("\n")}`)
  npm(["install", "--no-audit", "--no-fund", "./" + packed.filename], dir)
  const lock = JSON.parse(readFileSync(join(dir, "package-lock.json"), "utf8"))
  for (const path of Object.keys(lock.packages)) {
    assert(!/node_modules\/(?:@termless\/|@resvg\/|@termrender\/|wrangler$|workerd$)/.test(path), `Unexpected runtime dependency: ${path}`)
  }
  const bin = join(dir, "node_modules", ".bin")
  assert.match(execFileSync(join(bin, "termrender"), ["--help"], { cwd: dir, encoding: "utf8" }), /deploy/)
  const request = { jsonrpc: "2.0", id: 1, method: "initialize", params: {
    protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "pack-check", version: "1" },
  } }
  const mcp = spawnSync(join(bin, "termrender-mcp"), [], { cwd: dir, encoding: "utf8", timeout: 15000, input: JSON.stringify(request) + "\n" })
  assert.equal(mcp.status, 0, mcp.stderr)
  assert.equal(JSON.parse(mcp.stdout.trim()).result.serverInfo.name, "termrender")
  console.log(`Plain npm install, CLI help and MCP initialization passed on ${process.version}.`)
} finally { rmSync(dir, { recursive: true, force: true }) }
