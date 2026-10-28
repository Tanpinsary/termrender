#!/usr/bin/env bash
# Regenerate the README demo images.
# Requires: bun install, fish (for prompts), iTerm2 (for --theme auto).
set -euo pipefail

cd "$(dirname "$0")/.."

echo "=== demo-basic.png (real fish prompt, live iTerm2 theme) ==="
bun run bin/termrender.ts exec \
  --theme auto --window-bar rings -o assets/demo-basic.png \
  -- echo "Hello, termrender!"

echo "=== demo-highlight.png (fish syntax highlighting) ==="
bun run bin/termrender.ts exec \
  --theme auto --window-bar rings -o assets/demo-highlight.png \
  -- git log --oneline -5

echo "=== demo-theme.png (live iTerm2 palette + profile font) ==="
bun run bin/termrender.ts exec \
  --theme auto --window-bar rings -o assets/demo-theme.png \
  -- ls -la

echo "=== demo-rings.png / demo-colorful.png (outlined vs filled) ==="
bun run bin/termrender.ts exec \
  --theme auto --window-bar rings -o assets/demo-rings.png \
  -- echo "termrender"
bun run bin/termrender.ts exec \
  --theme auto --window-bar colorful -o assets/demo-colorful.png \
  -- echo "termrender"

echo "=== demo-zsh.png (zsh prompt) ==="
bun run bin/termrender.ts exec \
  --prompt zsh --theme auto --window-bar rings -o assets/demo-zsh.png \
  -- echo "zsh prompt"

echo "All demo images generated."
