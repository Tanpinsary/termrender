/**
 * Visible-width helpers.
 *
 * Prompt strings come back from the user's shell as ANSI-decorated text. To
 * right-align a right prompt (fish_right_prompt / RPROMPT) we need the number
 * of terminal cells the string occupies, ignoring escape sequences and
 * accounting for wide (CJK/emoji) and zero-width (combining) codepoints.
 */

// CSI (ESC [ ... final), OSC (ESC ] ... BEL/ST) and simple two-char escapes.
const ANSI_RE = /\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|[@-_])/g

export function stripAnsi(input: string): string {
  return input.replace(ANSI_RE, "")
}

/** Codepoint ranges rendered two cells wide by xterm-compatible terminals. */
function isWide(cp: number): boolean {
  return (
    (cp >= 0x1100 && cp <= 0x115f) || // Hangul Jamo
    (cp >= 0x2e80 && cp <= 0x303e) || // CJK radicals / punctuation
    (cp >= 0x3041 && cp <= 0x33ff) || // Hiragana .. CJK compatibility
    (cp >= 0x3400 && cp <= 0x4dbf) || // CJK ext A
    (cp >= 0x4e00 && cp <= 0x9fff) || // CJK unified
    (cp >= 0xa000 && cp <= 0xa4cf) || // Yi
    (cp >= 0xac00 && cp <= 0xd7a3) || // Hangul syllables
    (cp >= 0xf900 && cp <= 0xfaff) || // CJK compatibility ideographs
    (cp >= 0xfe30 && cp <= 0xfe4f) || // CJK compatibility forms
    (cp >= 0xff00 && cp <= 0xff60) || // Fullwidth forms
    (cp >= 0xffe0 && cp <= 0xffe6) ||
    (cp >= 0x1f300 && cp <= 0x1f64f) || // emoji
    (cp >= 0x1f900 && cp <= 0x1f9ff) ||
    (cp >= 0x1f680 && cp <= 0x1f6ff) ||
    (cp >= 0x1f1e6 && cp <= 0x1f1ff) || // flags
    (cp >= 0x20000 && cp <= 0x3fffd) // CJK ext B+
  )
}

function isZeroWidth(cp: number): boolean {
  return (
    (cp >= 0x0300 && cp <= 0x036f) || // combining diacritics
    (cp >= 0x1ab0 && cp <= 0x1aff) ||
    (cp >= 0x1dc0 && cp <= 0x1dff) ||
    (cp >= 0x20d0 && cp <= 0x20ff) ||
    (cp >= 0xfe00 && cp <= 0xfe0f) || // variation selectors
    (cp >= 0xfe20 && cp <= 0xfe2f) ||
    cp === 0x200d // zero-width joiner
  )
}

/** Width of a cell-spanning string, ignoring ANSI escapes. */
export function visibleWidth(input: string): number {
  let width = 0
  for (const ch of stripAnsi(input)) {
    const cp = ch.codePointAt(0)!
    if (cp === 0x09) width += 8 - (width % 8)
    else if (isZeroWidth(cp)) continue
    else width += isWide(cp) ? 2 : 1
  }
  return width
}

/** Last visible line of a (possibly multi-line) prompt string. */
export function lastLine(input: string): string {
  const idx = input.lastIndexOf("\n")
  return idx === -1 ? input : input.slice(idx + 1)
}
