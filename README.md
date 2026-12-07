# termrender

Capture a terminal screenshot with your shell prompt, ANSI colors, and iTerm2 theme. The CLI runs commands locally in a PTY and sends the captured output and appearance settings to your own renderer. Save the result as PNG or SVG.

![Terminal screenshot with a shell prompt](https://raw.githubusercontent.com/Tanpinsary/termrender/main/assets/demo-basic.png)

## Quick start

Install the CLI on Node.js 20 or later. With a Cloudflare Workers account and a workers.dev subdomain, deploy once and take a screenshot.

```sh
npm i -g @t4np/termrender
termrender deploy
termrender exec --theme auto --window-bar rings -o hello.png -- echo "Hello, open source!"
```

Deployment uses Wrangler for Cloudflare or wrkst for byr.pub. The CLI uses a provider executable on your PATH when compatible, or fetches a pinned version with npx on demand. On older Node versions, npx also supplies Node 22 for the deployment tool. Interactive deployment opens the provider login flow when needed. For a headless Cloudflare deployment, configure the provider account ID and API credentials. For a headless wrkst deployment, also set `CLOUDFLARE_API_BASE_URL=https://byr.pub/client/v4` and use credentials issued by byr.pub.

```sh
termrender deploy --target wrkst --name my-renderer
termrender deploy --target cloudflare --name my-renderer --dry-run
```

Choose a Worker name available in your account (on byr.pub it also determines the public hostname). Deployment reuses or creates the KV namespace `<name>-fonts`. Pass `--kv-id <id>` to use an existing namespace. The font-management secret comes from `--token`, then `TERMRENDER_API_TOKEN`, then your saved token. The CLI generates 32 random bytes when all three are absent. After a successful deployment it saves the Worker URL and token together. A dry run validates the bundled Worker locally and skips provisioning and config writes.

## Connect to an existing renderer

```sh
termrender config set server https://renderer.example.com
termrender config set token <font-management-token>
termrender config show
termrender config get server
termrender config unset token
```

The CLI and MCP server read `~/.config/termrender/config.json`. Writes use mode `0600`. Global CLI flags `--server` and `--token` override `TERMRENDER_CLOUD_URL` and `TERMRENDER_API_TOKEN`, which override saved settings. Both `config get token` and `config show` redact the token unless you pass `--reveal`. Provider login credentials authorize deployment. The renderer token authorizes font management.

## Render a command, recording, or text

```sh
termrender exec --prompt fish --cwd ~/some/repo --window-bar rings -o history.png -- git log --oneline -5
termrender render recording.cast -o session.svg
printf '\033[32mReady\033[0m\n' | termrender render --theme default -o ready.png
```

- **Exec** spawns the given argv directly in a PTY, captures its output, and reports the exit status on stderr. Fish and zsh generate the leading and trailing prompts locally, including the right prompt and the command’s final status. Use `--prompt none` for output alone. The default command timeout is 30 seconds.
- **Render** uses the size from an asciicast v2 header and sends its output events in order. Piped text defaults to 80 columns by 24 rows. `--cols` and `--rows` override the capture size. The screenshot shows the final viewport with blank trailing rows trimmed. Use `--no-auto-rows` to keep the full height.
- **Formats** are PNG at 2× and SVG. A `.svg` output extension selects SVG. An explicit `--format png|svg` takes precedence. PNG is the default.
- **Appearance** supports `--font-size`, `--padding`, `--border-radius`, `--margin`, `--margin-fill`, and `--window-bar none|rings|colorful|windows`. Run `termrender exec --help` or `termrender render --help` for all options.

| Theme | Source resolved on the client |
| --- | --- |
| `system` (default) | Built-in palette selected by macOS appearance |
| `default` | Built-in dark palette |
| `auto` | Live iTerm2 profile colors and font size, including separate dark palettes. Select a profile with `--profile`. |
| Path to an `.itermcolors` file | Exported iTerm2 color preset |

## Cloud fonts

The Worker loads JetBrains Mono, Symbols Nerd Font Mono, Noto Sans Symbols 2, and monochrome Noto Emoji from its Static Assets binding. To use a different face, sync a local TrueType or OpenType font by file path or installed name. The CLI reads its font name table and computes its SHA-256. A second sync checks the existing hash and skips the upload.

```sh
termrender font sync ~/Library/Fonts/FiraCode-Regular.ttf
termrender font sync FiraCode-Regular
termrender font list
termrender exec --font-hash <sha256-from-sync> -o custom.png -- echo hello
```

After syncing your iTerm2 profile font, `--theme auto` uses the token to check for its hash. An unsynced profile uses the default fonts. An explicit `--font-hash` selects the uploaded font directly. Its registered family is the default, with `--font-family` available for an override. PNG embeds the rendered pixels. SVG with a custom hash converts glyphs to paths so it displays on machines without that font. Standard SVG retains selectable text and uses the viewer’s available fonts.

## Endpoint and authentication

Rendering is public, including renders referencing a known font hash. Captured output and prompt text are sent to the configured endpoint.

| Endpoint | Request and response |
| --- | --- |
| `POST /api/render` | JSON with `text` and optional `options`. Returns `image/png` or `image/svg+xml`. |
| `GET /api/fonts` | Bearer-authenticated list of hashes, families and PostScript names. Use the returned `cursor` query parameter for the next page. |
| `HEAD /api/fonts/<sha256>` | Bearer-authenticated existence check. Returns 200 or 404. |
| `PUT /api/fonts/<sha256>?family=…&postscript=…` | Bearer-authenticated upload of the raw font bytes. The Worker verifies the digest and stores the binary and metadata together in KV. |

```sh
curl -fsS "$(termrender config get server)/api/render" \
  -H 'content-type: application/json' \
  -d '{"text":"Hello, cloud!","options":{"format":"svg","cols":40}}' > hello.svg
```

Render options include `theme` (foreground, background, cursor, palette, optional brightPalette), `format`, `fontHash`, `fontFamily`, dimensions and frame styling. The service accepts render requests up to 2 MiB, font uploads up to 8 MiB, and PNGs up to 8 million output pixels.

## MCP

Register the installed stdio binary with your MCP host. It reads the same config file as the CLI. Hosts running under another user can supply the renderer URL and token through the server environment.

```sh
codex mcp add termrender -- termrender-mcp
```

`render_text` sends ANSI text and returns the image with its local output path. Wrapped rows are trimmed on the Worker. `render_command` runs local argv in a PTY and also returns its exit status. To enable command execution, set `TERMRENDER_MCP_ALLOW_EXEC=1` in the server environment. Both tools accept `format`, `theme`, `fontHash`, dimensions, frame options, and an optional `outputPath`.

## Monorepo development

Use Node.js 26 and the pnpm version in the root manifest for development.

```sh
pnpm install --frozen-lockfile
pnpm typecheck
pnpm build
pnpm test
pnpm test:pack
```

| Package | Contents |
| --- | --- |
| `packages/shared` | Internal protocol types, palettes, theme types and the iTerm2 color parser. The builds inline the shared code. |
| `packages/cli` | The npm package, both Node entry points and the deployable renderer under `dist/worker/`. |
| `packages/worker` | The workerd handler, terminal emulation, build script, Wrangler template and integration tests. |

The Worker feeds ANSI into xterm, trims the viewport, remaps the palette, and generates SVG with the workspace-patched `@termless/core`. PNG rendering uses resvg WASM and the four bundled fonts. The integration suite starts local workerd with isolated KV and a temporary token. The pack check installs the npm tarball into a fresh directory, checks its runtime dependencies and exercises both binaries.

### Deploy from source

Copy the template and edit the Worker name and the `FONTS_KV` namespace ID. Create the namespace in the target account if needed.

```sh
cd packages/worker
cp wrangler.example.jsonc wrangler.jsonc
pnpm exec wrangler kv namespace create my-renderer-fonts
# For byr.pub use: wrkst kv namespace create my-renderer-fonts
```

The personal `wrangler.jsonc` is gitignored. The custom build bundles the Worker and stages its WASM and fonts before either provider CLI uploads them. Keep the font secret in a private JSON file outside the checkout, with key `TERMRENDER_API_TOKEN` and mode `0600`. Choose the command for your provider.

```sh
# From packages/worker
pnpm exec wrangler deploy --dry-run
pnpm exec wrangler deploy --secrets-file /path/to/secrets.json
# Or, after wrkst login byr.pub
wrkst deploy --secrets-file /path/to/secrets.json
```

From the repo root, `pnpm --filter @termrender/worker run deploy --secrets-file /path/to/secrets.json` invokes the same Wrangler deployment. pnpm reserves the bare `deploy` command, so the package script needs `run`. For local development use `pnpm exec wrangler dev` from `packages/worker`. After a manual deployment, use `termrender config set` to save the endpoint and font token.
