# termrender

Terminal screenshots that replicate your real terminal: run a command in a real PTY, capture the
program's true colors, and draw the prompt with **your own shell**, using **your iTerm2 palette and
font**. Dark/light mode follows macOS.

![Basic demo](assets/demo-basic.png)

```bash
termrender exec --theme auto --window-bar rings -o demo.png -- echo "Hello, termrender!"
```

termrender is not a text-to-image wrapper: `exec` actually runs the command (so `ls`, `git`, `eza`
emit their interactive colors), the prompt is printed by your prompt engine — including its
right prompt and the command's exit status — and the final visible screen is rasterized at 2× for
retina-quality PNGs.

Built on [termless](https://github.com/beorn/termless) for terminal emulation and
[resvg](https://github.com/thx/resvg-js) for PNG rendering.

## Install

Requires [Bun](https://bun.sh) and, for PNG output, `@resvg/resvg-js` (an optional dependency that
`bun install` handles on macOS/Linux).

```bash
bun install
bun link        # registers `termrender` and `termrender-mcp` (~/.bun/bin)
```

## Usage

### `exec` — run a command and screenshot the visible screen

```bash
termrender exec --theme auto --window-bar rings -o ls.png -- eza -la

# Pin the prompt engine and working directory
termrender exec --prompt fish --cwd ~/some/repo -o git.png -- git log --oneline -5

# Deterministic look: built-in dark theme, no window chrome
termrender exec --theme default --prompt none -o out.png -- echo hi
```

| Option | Default | Description |
| --- | --- | --- |
| `--prompt <mode>` | `auto` | Prompt source: `auto`, `fish`, `zsh`, `none`. `auto` resolves the terminal's real shell (iTerm2 profile command → login shell via `dscl` → `$SHELL`) |
| `--cwd <dir>` | cwd | Working directory for the command and the prompt's path/git segments |
| `--timeout <ms>` | 30000 | Max wait for the command to exit |
| `--no-auto-rows` | — | Keep the full terminal height instead of trimming trailing empty rows |
| `--no-trailing-prompt` | — | Don't repeat the prompt after the command exits |
| `--rows <n>` | 24 | Visible screen height. Output longer than this scrolls, exactly like a terminal |

The command's exit status is printed to stderr (and included in MCP tool output); the screenshot
itself shows it the way your prompt does (e.g. fish's `[1]`).

### `render` — render a `.cast` recording or piped ANSI text

```bash
termrender render recording.cast -o screenshot.png   # cols/rows from the cast header

printf '\e[32mgreen\e[0m\n' | termrender render -o out.png
```

`render` replays the recording and captures its **final visible screen** (`--rows`/`--cols`
override the cast header). For a longer terminal, pass `--rows`.

### Common options

Available on both `exec` and `render`:

| Option | Default | Description |
| --- | --- | --- |
| `-o, --output <path>` | `output.png` | Output PNG path |
| `--theme <system\|default\|auto\|path>` | `system` | `system` follows macOS dark/light mode; `default` is the built-in dark theme; `auto` uses the live iTerm2 profile; otherwise an `.itermcolors` file path |
| `--profile <name>` | default profile | iTerm2 profile for `--theme auto` and prompt-shell detection |
| `--cols <n>` / `--rows <n>` | cast header, else 80×24 | Terminal size (and captured screen size) |
| `--font-family <family>` | profile or bundled | CSS font family |
| `--font-size <n>` | profile or 16 | Font size in px; cell geometry scales with it |
| `--font-system` | auto | Force full system-font resolution (slower). Auto-enabled when the captured text contains CJK/wide characters |
| `--padding <n>` | 12 | Padding around terminal content |
| `--border-radius <n>` | 8 | Border radius for the terminal frame |
| `--window-bar <style>` | none | `none`, `rings` (outlined dots), `colorful` (filled dots), `windows` |
| `--margin <n>` | 0 | Outer image margin |
| `--margin-fill <color>` | — | Margin fill color (hex) |
| `--no-auto-rows` | — | Keep full height |

## Fidelity: what "real" means here

**Prompt.** `exec` asks your shell to render the prompt with the command's exit status:

- fish: `fish_prompt` + `fish_right_prompt` (right prompt right-aligned, cursor left after the left prompt)
- zsh: `PROMPT` + `RPROMPT`, multi-line prompts preserved (decorative separator lines are stripped)
- `%?` / `[1]`-style failure indicators appear after failed commands
- prompts are generated with `TERM=xterm-256color`, so running termrender from tmux/CI does not silently produce a colourless prompt
- unsupported shells (bash, etc.) get no fabricated prompt — use `--prompt none` or force fish/zsh

**Colors.** `--theme auto` reads the live iTerm2 profile (sRGB or Display P3) and applies its full
16-color ANSI palette. termless's xterm backend resolves ANSI indexes to its own fallback colors, so
termrender re-maps those cells to the theme palette before rasterizing — 16-color output, 256-color
and truecolor all match. Profiles with separate light/dark palettes use the dark (`(Dark)`) keys when
macOS is in Dark Mode.

**Font.** iTerm2 stores a PostScript name (`MesloLGMDZForPowerline-Regular 12`), which is not a CSS
family name. termrender reads local font `name` tables, maps the PostScript name to the real family
and font file, and loads only that file (plus bundled fallbacks) — so the screenshot uses your actual
profile font instead of a shipped default.

**Screen semantics.** A screenshot is the final screen, not the whole scrollback: output longer than
`--rows` scrolls, and the captured image shows the bottom of the buffer. This keeps images readable
and rendering fast; raise `--rows` for more history. There is no unbounded auto-grow (which used to
produce 80,000px-tall images and could silently drop output).

**Command echo.** The displayed command line is rebuilt from argv with shell quoting, so it shows a
command that would reproduce the execution (e.g. `printf '%s\n' 'a b'`, not `printf %s\n a b`). In
fish mode its colors come from your `fish_color_*` variables; zsh gets an uncoloured line (stock zsh
has no syntax highlighting).

## Theme sources

| Source | What you get |
| --- | --- |
| `--theme system` (default) | Built-in light/dark theme following macOS appearance |
| `--theme default` | Built-in dark theme (deterministic; good for docs/CI) |
| `--theme auto` | Live iTerm2 profile: 16-color palette, fg/bg/cursor, profile font + size, dark variants |
| `.itermcolors` file | Exported iTerm2 color preset |

## Demos

Fish syntax highlighting (`fish_color_*` respected):

![Syntax highlighting](assets/demo-highlight.png)

Live iTerm2 palette + profile font, with `ls` output:

![iTerm2 live theme](assets/demo-theme.png)

Window bars — `rings` are outlined, `colorful` filled, `windows` is a Windows-style title bar:

![Rings window bar](assets/demo-rings.png)
![Colorful window bar](assets/demo-colorful.png)

zsh prompt (`--prompt zsh`):

![zsh prompt](assets/demo-zsh.png)

Regenerate them with:

```bash
bash assets/generate-demos.sh
```

## Performance

Measured on macOS 26 / Apple M4 / Bun 1.4.3, warm process (numbers vary with machine, theme, and
fonts; no synthetic "before/after" claims):

| Scenario | Time |
| --- | --- |
| `render`, 3 lines piped, auto-trim | ~0.3s |
| `render`, 40 lines piped (24-row viewport) | ~0.7s |
| `exec echo` with fish prompt + system theme | ~1.5s |
| `exec echo --theme auto` (plist + profile font) | ~1.7s |
| `exec` 200 lines of output (24-row viewport) | ~0.8s |
| `render --rows 200` (12.7MP raster) | ~5s |
| first CJK/system-font render | +~3s (system font scan) |

The default viewport keeps images small; large pinned heights are rasterization-bound.

## MCP server

`bin/termrender-mcp.ts` exposes two stdio tools. PNGs are returned inline as image content blocks
and also written to `outputPath`.

| Tool | Description |
| --- | --- |
| `render_command` | Run argv in a real PTY, capture the final visible screen, return the PNG plus the command's exit code. **Disabled unless `TERMRENDER_MCP_ALLOW_EXEC=1`** — a screenshot server should not be an unsandboxed command runner by default |
| `render_text` | Render ANSI text you already captured; rows are measured by emulation (wrapped lines included), not estimated from `\n` count |

Common arguments: `theme` (`system` default, `default`, `auto`, or an `.itermcolors` path), `profile`,
`cols`, `rows`, `fontSize`, `fontFamily`, `windowBar`, `padding`, `margin`, `fontSystem`, `autoRows`,
`outputPath`.

`render_command` also accepts `command` (argv), `cwd`, `prompt` (`auto`/`fish`/`zsh`/`none`), and
`timeoutMs`.

### Registration

**Claude Code:**

```bash
claude mcp add --scope user --transport stdio termrender -- bun run /path/to/termrender/bin/termrender-mcp.ts
```

**Codex:**

```bash
codex mcp add termrender -- bun run /path/to/termrender/bin/termrender-mcp.ts
```

Or `~/.codex/config.toml`:

```toml
[mcp_servers.termrender]
enabled = true
transport = { type = "stdio", command = "bun", args = ["run", "/path/to/termrender/bin/termrender-mcp.ts"] }
```

**OpenCode:**

```jsonc
{
  "mcp": {
    "termrender": {
      "type": "local",
      "command": ["bun", "run", "bin/termrender-mcp.ts"]
    }
  }
}
```

To enable command execution in trusted environments, add
`env = { TERMRENDER_MCP_ALLOW_EXEC = "1" }` (or the equivalent) to the server entry.

### DeepSeek Harness (dsh)

Add an `@deepseek-ai/dsh-mcp-client` row to `$DSH_HOME/config.yaml`; the TUI and Web surfaces pick it
up:

```yaml
- insert:
    - id: mcp-termrender
      name: '@deepseek-ai/dsh-mcp-client'
      config:
        serverName: termrender
        transport: stdio
        command: /opt/homebrew/bin/bun
        args:
          - run
          - /path/to/termrender/bin/termrender-mcp.ts
        cwd: /path/to/termrender
```

MCP servers run outside editor/agent sandboxes. Keep `render_command` disabled unless you intend the
agent to execute commands with your user privileges.

## How it works

- **Real output**: `exec` spawns argv in a PTY via termless (`Terminal.spawn`), so programs detect a
  terminal and emit their interactive colors.
- **Real prompt**: the prompt engine is invoked with `-i` (fish loads prompt color variables only in
  interactive mode) and with `TERM=xterm-256color`, at the right `--cwd`, with the command's status.
- **Real theme**: `--theme auto` reads `com.googlecode.iterm2.plist` key-by-key with `plutil -extract`
  (the binary plist contains blobs), handles Display P3 → sRGB, and reads `(Dark)` keys when needed.
- **Palette remap**: ANSI cells arrive from the backend with xterm's fixed fallback RGB values;
  termrender recognises those values and substitutes the theme palette before SVG generation.
- **Profile font**: PostScript name → local font-file `name` table → CSS family + `fontFiles` entry.
- **Viewport capture**: the renderer wraps the terminal in a row-window view (viewport offset +
  screen height) and maps colors; `screenshotSvg` then sees exactly the rows a user would see.
- **Fast path**: bundled JetBrains Mono + the profile font are the only loaded fonts; system fonts
  are scanned only for CJK/wide text or with `--font-system`.

### Repository layout

```
bin/termrender.ts       CLI
bin/termrender-mcp.ts   MCP server
src/exec.ts             PTY execution, prompt composition, viewport capture
src/render.ts           terminal→SVG→PNG, palette remap, trim
src/prompt.ts           fish/zsh prompt acquisition, shell detection
src/highlight.ts        command-line quoting + fish colors
src/fonts.ts            PostScript name → font file/family resolution
src/themes/             iTerm2 plist/.itermcolors readers, built-in themes
test/                   bun:test suite (palette, viewport, prompt, fonts, CLI, MCP, exec)
patches/                pinned termless patch (see below)
```

## Development

```bash
bun run typecheck   # tsc --noEmit
bun test            # behavior tests (PNG pixels, prompt parsing, CLI, MCP, PTY)
bun run build       # dist/termrender.js + dist/termrender-mcp.js
bash assets/generate-demos.sh
```

`patches/@termless%2Fcore@0.7.0.patch` makes two targeted fixes to termless 0.7.0's dist:

1. `xml:space="preserve"` on text nodes so trailing/leading spaces are not collapsed.
2. Clear the 2s timeout in PTY `close()` — the leaked timer kept every CLI process alive for two
   extra seconds after rendering.

The patch is pinned to the exact version and regenerated only alongside a termless upgrade.

## Known limitations

- `--theme auto`, live-font resolution, dark palette variants and login-shell detection are
  macOS/iTerm2-centric. Prompt rendering (fish/zsh) works on other platforms when those shells exist.
- Only fish and zsh prompts are supported; other shells fall back to no prompt.
- Screenshots capture the final visible screen. TUIs, servers and watch modes must be recorded with
  asciinema and replayed with `render`.
- System-font CJK rendering scans host fonts and is slower than the bundled-font path.
- `render --rows N` rasterizes an N-row canvas; very large N is intentionally expensive.

## Migrating from 0.2

- `exec` no longer auto-grows the terminal; it captures the visible screen (`--rows`, default 24).
  Increase `--rows` if you need a taller capture. Long output therefore scrolls, like a terminal.
- `render`/`render cast` now show the final screen instead of the start of the buffer.
- `--theme default` is accepted; omitted `--theme` means `system`.
- MCP `render_command` requires `TERMRENDER_MCP_ALLOW_EXEC=1`.

## License

MIT
