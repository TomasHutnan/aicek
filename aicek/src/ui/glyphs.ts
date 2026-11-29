/** Glyph table: pretty glyphs and their ASCII fallbacks (cli.md#terminal-output). */
export const GLYPHS = {
  fail: "×",
  warn: "!",
  minor: "·",
  ok: "✓",
  bar: "│",
  end: "└",
  pointer: "›",
} as const;

/** aicek's own text uses the pretty glyphs; plain mode maps them with `asciify`. */
const ASCII_MAP: Readonly<Record<string, string>> = {
  "Σ": "sum",
  "×": "*",
  "¬": "!",
  "≡": "==",
  "→": "->",
  "…": "...",
  "·": " ",
  "✓": "PASS",
  "✗": "FAIL",
  "–": "-",
  "—": "-",
};

export function asciify(text: string): string {
  let out = "";
  for (const ch of text) out += ASCII_MAP[ch] ?? ch;
  return out;
}
