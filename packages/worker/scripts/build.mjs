import { build } from "esbuild"
import { copyFile, cp, mkdir, rm } from "node:fs/promises"

const dist = new URL("../dist/", import.meta.url)
await rm(dist, { recursive: true, force: true })
await mkdir(dist, { recursive: true })
await build({
  entryPoints: ["src/index.ts"], outfile: "dist/index.js", format: "esm",
  bundle: true, minify: true, platform: "browser", target: "es2022",
  external: ["node:*"], define: { "process.env.NODE_ENV": '"production"' },
  plugins: [{
    name: "workerd-wasm-module",
    setup(builder) {
      builder.onResolve({ filter: /^@resvg\/resvg-wasm\/index_bg\.wasm$/ }, () => ({
        path: "./resvg_bg.wasm", external: true,
      }))
    },
  }],
})
await copyFile(new URL(import.meta.resolve("@resvg/resvg-wasm/index_bg.wasm")), new URL("resvg_bg.wasm", dist))
await cp(new URL("../assets/fonts/", import.meta.resolve("@termless/core")), new URL("assets/fonts/", dist), {
  recursive: true, filter: path => !path.endsWith(".md"),
})
