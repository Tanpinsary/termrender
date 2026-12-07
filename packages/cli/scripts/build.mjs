import { build } from "esbuild"
import { chmod, copyFile, cp, readFile, rm, writeFile } from "node:fs/promises"

const manifest = JSON.parse(await readFile("package.json", "utf8"))
await rm("dist", { recursive: true, force: true })
await build({
  entryPoints: ["bin/termrender.ts", "bin/termrender-mcp.ts"], outdir: "dist",
  bundle: true, platform: "node", format: "esm", target: "node20",
  external: Object.keys(manifest.dependencies),
})
for (const file of Object.values(manifest.bin)) await chmod(file, 0o755)
await cp("../worker/dist", "dist/worker", { recursive: true })
const config = JSON.parse(await readFile("../worker/wrangler.example.jsonc", "utf8"))
delete config.$schema
delete config.build
config.main = "index.js"
config.base_dir = "."
config.assets.directory = "assets"
await writeFile("dist/worker/wrangler.json", JSON.stringify(config, null, 2))
await copyFile("../../README.md", "README.md")
await copyFile("../../LICENSE", "LICENSE")
