/** Tone → picocolors style. The only place that knows colours (16-colour palette). */
import pc from "picocolors";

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
    let s = span.text;
    if (s === "") return s;
    if (span.tone) s = tones[span.tone](s);
    if (span.bold) s = c.bold(s);
    return s;
  };
}

import type { Severity } from "../types.js";

export const SEVERITY_TONE: Record<Severity, Tone> = { blocker: "danger", high: "danger", medium: "warn", low: "info", info: "muted" };
