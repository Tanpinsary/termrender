import { spawnSync } from "node:child_process"
import { afterEach, describe, expect, test } from "vitest"
import { createTerminal } from "@termless/core"
import { createXtermBackend } from "@termless/xtermjs"
import { promptAnsi } from "../../cli/src/exec.ts"
import { formatCommandLine } from "../../cli/src/highlight.ts"
import { detectTerminalShell, getPrompt } from "../../cli/src/prompt.ts"
import { cleanup, tempDir } from "./helpers.ts"
import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"

const hasFish = spawnSync("fish", ["--version"]).status === 0
const savedEnv = { HOME: process.env.HOME, XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME, ZDOTDIR: process.env.ZDOTDIR, TERM: process.env.TERM }
const dirs: string[] = []

function restoreEnv(): void {
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
  }
}

function fakeFishConfig(body: string): string {
  const home = tempDir("fishhome")
  dirs.push(home)
  const configDir = join(home, ".config", "fish")
  mkdirSync(configDir, { recursive: true })
  writeFileSync(join(configDir, "config.fish"), body)
  process.env.HOME = home
  process.env.XDG_CONFIG_HOME = join(home, ".config")
  return home
}

function fakeZshConfig(body: string): string {
  const home = tempDir("zshhome")
  dirs.push(home)
  writeFileSync(join(home, ".zshrc"), body)
  process.env.HOME = home
  process.env.ZDOTDIR = home
  return home
}

afterEach(() => {
  restoreEnv()
  for (const dir of dirs.splice(0)) cleanup(dir)
})

describe("prompt acquisition", () => {
  test.skipIf(!hasFish)("fish left + right prompt and exit-status indicator", () => {
    fakeFishConfig(`
function fish_prompt
  printf 'LEFT[%s]> ' $status
end
function fish_right_prompt
  printf 'RIGHT'
end
`)
    expect(getPrompt({ mode: "fish", cwd: "/tmp", cols: 40, status: 0 })?.left).toBe("LEFT[0]> ")
    const failed = getPrompt({ mode: "fish", cwd: "/tmp", cols: 40, status: 3 })
    expect(failed?.left).toContain("LEFT[3]>")
    expect(failed?.right).toBe("RIGHT")
  })

  test.skipIf(!hasFish)("prompt stays colored when the caller's TERM is dumb", () => {
    fakeFishConfig(`
function fish_prompt
  set_color green; printf 'GREEN'; set_color normal
end
`)
    process.env.TERM = "dumb"
    const prompt = getPrompt({ mode: "fish", cwd: "/tmp", cols: 40, status: 0 })
    expect(prompt?.left).toContain("\x1b[")
  })

  test("zsh multi-line prompt keeps every real line and captures RPROMPT", () => {
    fakeZshConfig(`PROMPT=$'%F{blue}LINE1%f\\n%F{green}LINE2%f %# '
RPROMPT='%F{red}RPROMPT%f'
`)
    const prompt = getPrompt({ mode: "zsh", cwd: "/tmp", cols: 80, status: 0 })
    expect(prompt?.left).toContain("LINE1")
    expect(prompt?.left).toContain("LINE2")
    expect(prompt?.right).toContain("RPROMPT")
  })

  test("decorative separator lines are stripped, real first lines are not", () => {
    fakeZshConfig(`PROMPT=$'──────────\\nREAL-LINE %# '
`)
    const prompt = getPrompt({ mode: "zsh", cwd: "/tmp", cols: 80, status: 0 })
    expect(prompt?.left).not.toContain("──")
    expect(prompt?.left).toContain("REAL-LINE")
  })

  test("feeding a prompt right-aligns the right prompt and leaves the cursor after the left prompt", () => {
    const term = createTerminal({ backend: createXtermBackend(), cols: 40, rows: 5 })
    term.feed(promptAnsi({ left: "L> ", right: "R" }, 40))
    const line = term.getLine(0).map((c) => c.char).join("").trimEnd()
    expect(line.startsWith("L> ")).toBe(true)
    expect(line.endsWith("R")).toBe(true)
    expect(term.getCursor().x).toBe(3)
  })

  test("auto mode reads the *default* iTerm2 profile's custom command", () => {
    // A profile list where the default profile is not index 0 (the old code
    // hard-coded index 0 and would miss this).
    const home = tempDir("itermhome")
    dirs.push(home)
    mkdirSync(join(home, "Library", "Preferences"), { recursive: true })
    writeFileSync(join(home, "Library", "Preferences", "com.googlecode.iterm2.plist"), `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Default Bookmark Guid</key><string>GUID-D</string>
<key>New Bookmarks</key><array>
  <dict><key>Name</key><string>First</string><key>Guid</key><string>GUID-A</string></dict>
  <dict><key>Name</key><string>Second</string><key>Guid</key><string>GUID-B</string></dict>
  <dict><key>Name</key><string>RealDefault</string><key>Guid</key><string>GUID-D</string>
    <key>Custom Command</key><string>Yes</string>
    <key>Command</key><string>/opt/homebrew/bin/fish -l</string></dict>
</array>
</dict></plist>`)
    process.env.HOME = home
    // If index 0 were (wrongly) read, detection would fall back to dscl/$SHELL.
    process.env.SHELL = "/bin/zsh"
    expect(detectTerminalShell()).toBe("fish")
  })

  test("auto mode detects the terminal's shell", () => {
    const shell = detectTerminalShell()
    expect(shell === null || /^[^\s/]+$/.test(shell)).toBe(true)
  })
})

describe("command-line reconstruction", () => {
  test("quotes arguments instead of joining argv with spaces", () => {
    expect(formatCommandLine(["printf", "%s\\n", "a b"])).toBe("printf '%s\\n' 'a b'")
    expect(formatCommandLine(["bash", "-c", "ls | grep bin"])).toBe("bash -c 'ls | grep bin'")
    expect(formatCommandLine(["git", "commit", "-m", "fix stuff"])).toBe("git commit -m 'fix stuff'")
  })

  test.skipIf(!hasFish)("fish mode applies the user's fish colors", () => {
    const painted = formatCommandLine(["git", "status"], "fish")
    expect(painted).toContain("git")
    expect(painted).toContain("\x1b[")
  })

  test("non-fish shells get an uncolored command line", () => {
    expect(formatCommandLine(["git", "status"], "zsh")).toBe("git status")
  })
})
