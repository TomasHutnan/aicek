/** Tone → picocolors style. The only place that knows colours (16-colour palette). */
import pc from "picocolors";
import { sanitize } from "./sanitize.js";

export type Tone = "danger" | "warn" | "ok" | "info" | "code" | "path" | "muted" | "accent" | "badgeFail" | "badgePass";

export interface Span {
  text: string;
  tone?: Tone;
  bold?: boolean;
  /** Repo-supplied text (paths, symbols, snippets): plain mode passes it through unchanged. */
  repo?: boolean;
  /** Inline code: plain mode wraps it in backticks, pretty mode only colours it. */
  tick?: boolean;
}

export type Painter = (span: Span) => string;

export function makePainter(color: boolean): Painter {
  const c = pc.createColors(color);
  const tones: Record<Tone, (s: string) => string> = {
    danger: c.red,
    warn: c.yellow,
    ok: c.green,
    info: c.blue,
    code: c.cyan,
    path: c.underline,
    muted: c.dim,
    accent: (s) => c.bold(c.cyan(s)),
    badgeFail: (s) => c.bold(c.black(c.bgRed(s))),
    badgePass: (s) => c.bold(c.black(c.bgGreen(s))),
  };
  return (span) => {
    // Every span passes the sanitiser here, so no renderer can emit a control character from repo text.
    let s = sanitize(span.text);
    if (s === "") return s;
    if (span.tone) s = tones[span.tone](s);
    if (span.bold) s = c.bold(s);
    return s;
  };
}

import type { Severity } from "../types.js";

export const SEVERITY_TONE: Record<Severity, Tone> = { blocker: "danger", high: "danger", medium: "warn", low: "info", info: "muted" };

/** The same tone table as `makePainter`, as plain data for renderers that style through props (the Ink UI). */
export interface ToneStyle {
  color?: "red" | "yellow" | "green" | "blue" | "cyan" | "black";
  background?: "red" | "green";
  bold?: boolean;
  dim?: boolean;
  underline?: boolean;
}

export const TONE_STYLE: Record<Tone, ToneStyle> = {
  danger: { color: "red" },
  warn: { color: "yellow" },
  ok: { color: "green" },
  info: { color: "blue" },
  code: { color: "cyan" },
  path: { underline: true },
  muted: { dim: true },
  accent: { color: "cyan", bold: true },
  badgeFail: { color: "black", background: "red", bold: true },
  badgePass: { color: "black", background: "green", bold: true },
};
