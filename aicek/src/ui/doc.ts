/**
 * Shared building blocks for every command's terminal output (cli.md#output-style): a command builds `Line[]`
 * (pretty) and the stable plain text, and this module paints them with the same theme, glyphs and mode rules as verify.
 */
import { GLYPHS } from "./glyphs.js";
import { selectMode, terminalWidth, useColor, type ModeInput, type TerminalMode } from "./mode.js";
import { gutterRows, type Line } from "./render-pretty.js";
import { sanitize } from "./sanitize.js";
import { makePainter, type Span, type Tone } from "./theme.js";

export type { Line };

export interface Term {
  mode: TerminalMode;
  color: boolean;
  width: number;
}

export interface TermInput {
  flag?: TerminalMode | undefined;     // --pretty / --plain
  color?: boolean | undefined;          // --no-color gives false
  stream: { isTTY?: boolean | undefined; columns?: number | undefined };
  env: Record<string, string | undefined>;
}

/** Mode, colour and width for one output stream, by the same rules as verify (ui/mode.ts). */
export function resolveTerm(i: TermInput): Term {
  const m: ModeInput = { flag: i.flag, isTTY: i.stream.isTTY === true, env: i.env, color: i.color };
  const mode = selectMode(m);
  return { mode, color: useColor(mode, m), width: terminalWidth(i.stream.columns) };
}

/** A document of one command: the pretty lines and the plain text lines (already ASCII, stable prefixes). */
export interface Doc {
  pretty: Line[];
  plain: string[];
}

export function paintLines(lines: readonly Line[], color: boolean): string {
  const paint = makePainter(color);
  return lines.map((l) => l.map(paint).join("")).join("\n") + "\n";
}

export function renderDoc(doc: Doc, t: Term): string {
  return t.mode === "pretty" ? paintLines(doc.pretty, t.color) : doc.plain.length === 0 ? "" : doc.plain.join("\n") + "\n";
}

export const muted = (text: string): Span => ({ text, tone: "muted" });
/** Repo-supplied text: sanitised here, so no renderer can be handed a control character. */
export const repo = (text: string, tone?: Tone): Span => ({ text: sanitize(text), repo: true, ...(tone ? { tone } : {}) });
export const path = (text: string): Span => repo(text, "path");

export function verdictBadge(verdict: "PASS" | "FAIL"): Span {
  return { text: ` ${verdict} `, tone: verdict === "FAIL" ? "badgeFail" : "badgePass" };
}

/** The `next` footer: bold label, cyan commands, dim explanations. */
export function nextLine(items: readonly { command: string; label: string }[]): Line {
  const line: Line = [{ text: "next    ", bold: true }];
  items.forEach((n, i) => {
    if (i > 0) line.push({ text: "   " });
    line.push({ text: n.command, tone: "code" }, { text: " " }, muted(n.label));
  });
  return line;
}

/** Blocks as in verify: a head line, then rows behind │ and a closing └. */
export function block(head: Line, rows: { label?: string; labelTone?: "ok" | "warn" | "danger"; spans: Span[] }[], width: number, labelWidth = 0): Line[] {
  return [head, ...gutterRows(rows.map((r) => ({ label: r.label, ...(r.labelTone ? { labelTone: r.labelTone } : {}), spans: r.spans })), width, labelWidth)];
}

/** `aicek: message` for stderr: a red bold prefix in pretty mode, one line. `tone` picks the colour for notices. */
export function diagLine(message: string, t: { mode: TerminalMode; color: boolean }, tone: Tone = "danger"): string {
  const text = sanitize(message);
  if (t.mode !== "pretty" || !t.color) return `aicek: ${text}\n`;
  const paint = makePainter(true);
  return `${paint({ text: "aicek:", tone, bold: true })} ${text}\n`;
}

export { GLYPHS };
