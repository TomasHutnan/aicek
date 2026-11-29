/** The one sanitiser for repo-derived text; applied when text enters the view model (so every renderer gets clean strings). */
const NAMED: Record<string, string> = { "\x1b": "\\x1b", "\r": "\\r", "\n": "\\n", "\b": "\\b", "\x07": "\\a", "\f": "\\f", "\v": "\\v", "\x7f": "\\x7f" };

/** Replaces C0 controls (TAB becomes a space), DEL, C1 and U+2028/2029 with visible ASCII escapes; never passes them through. */
export function sanitize(s: string): string {
  let out = "";
  for (const ch of s) {
    const c = ch.codePointAt(0)!;
    if (ch === "\t") out += " ";
    else if (NAMED[ch] !== undefined) out += NAMED[ch];
    else if (c < 0x20) out += `\\x${c.toString(16).padStart(2, "0")}`;
    else if ((c >= 0x80 && c <= 0x9f) || c === 0x2028 || c === 0x2029) out += `\\u${c.toString(16).padStart(4, "0")}`;
    else out += ch;
  }
  return out;
}

const WIDE: readonly [number, number][] = [
  [0x1100, 0x115f], [0x2e80, 0xa4cf], [0xac00, 0xd7a3], [0xf900, 0xfaff], [0xfe30, 0xfe6f], [0xff00, 0xff60],
  [0xffe0, 0xffe6], [0x1f300, 0x1f64f], [0x1f900, 0x1f9ff], [0x20000, 0x3fffd],
];
const ZERO: readonly [number, number][] = [[0x0300, 0x036f], [0x200b, 0x200f], [0x20d0, 0x20ff], [0xfe00, 0xfe0f], [0xfe20, 0xfe2f]];

const inRanges = (c: number, r: readonly [number, number][]): boolean => r.some(([a, b]) => c >= a && c <= b);

/** Terminal columns of one code point: 0 for combining marks, 2 for East Asian wide / fullwidth, else 1. */
export function charWidth(ch: string): number {
  const c = ch.codePointAt(0)!;
  return inRanges(c, ZERO) ? 0 : inRanges(c, WIDE) ? 2 : 1;
}

export function displayWidth(s: string): number {
  let n = 0;
  for (const ch of s) n += charWidth(ch);
  return n;
}
