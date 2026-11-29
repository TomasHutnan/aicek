/**
 * Report → view model for the terminal (cli.md#terminal-output). Pure and deterministic: no ANSI, no widths,
 * no environment. Renderers decide layout, colour and glyphs.
 */
import type { Evidence, Finding, ProbeResult, Report, Severity } from "../types.js";
import { SEVERITY_ORDER } from "../types.js";
import { sanitize as san } from "./sanitize.js";
import type { Span } from "./theme.js";

export interface ViewOptions {
  evidence: boolean;            // why / input / proof rows
  fix: boolean;                 // fix rows
  notChecked: boolean;          // the not-checked block
  maxFindings?: number | undefined;   // print only the first N findings
  reportSha?: string | undefined;     // sha256 of the written report.json
  reportPath?: string | undefined;    // default ".aicek/report.json"
  hashChars?: number | undefined;     // shown prefix of hashes, default 4
}

export const DEFAULT_VIEW_OPTIONS: ViewOptions = { evidence: true, fix: true, notChecked: true };

export type RowLabel = "msg" | "why" | "input" | "proof" | "cost" | "fix";
export interface RowVM {
  label: RowLabel;
  spans: Span[];
}

export interface FindingVM {
  n: number;
  severity: Severity;
  rule: string;
  subject?: string;
  file: string;
  line: number;
  symbol?: string;
  fp: string;
  rows: RowVM[];
}

export interface ProbeVM {
  policy: string;
  site: string;
  sitesNeeded: number;
  approximate: boolean;
  outcomes: { column: string; outcome: string | undefined }[];
  failures: { column: string; text: Span[]; test: string }[];
}

export interface NotCheckedVM {
  site: string;
  reason: Span[];
}

export interface TermVM {
  name: string;                 // symbol, e.g. `apiDispatch`
  loc: string;                  // `src/api.ts:4`
  crap: string;
  dup: 0 | 1;
  copies?: string;              // policy name
  sites: string;
  risk: string;
}

/** The "Score" block: rows by risk (descending), at most SCORE_MAX_ROWS; functions without copies are summed up when there are many. */
export interface ScoreBreakdownVM {
  formula: string;              // "Σ CRAP × (1 + copy) × sites"
  formulaPlain: string;         // "sum(CRAP*(1+dup)*sites)"
  rows: TermVM[];
  plain?: { count: number; risk: string };   // functions without copies, summarised in one line
  more: number;                 // terms not shown (beyond the row cap)
  reportPath: string;
}

export const SCORE_MAX_ROWS = 10;
export const SCORE_PLAIN_COLLAPSE = 5;   // more than this many functions without copies → one summary line

export interface VerifyViewModel {
  verdict: "PASS" | "FAIL";
  score: { head: string; base?: string; delta?: string; deltaSign: -1 | 0 | 1 };
  coverageNotMeasured: boolean;
  counts: { severity: Severity; n: number }[];        // all five, in severity order
  range: string;                                      // "f562e1a..4a5cb70", "at:abc1234" or "tree"
  config: string;                                     // "aicek.yml@6adb"
  version: string;                                    // tool version, e.g. "0.2.0"
  findings: FindingVM[];
  omitted?: { count: number; counts: { severity: Severity; n: number }[]; reportPath: string };
  probes: ProbeVM[];
  notChecked: NotCheckedVM[];
  scoreBreakdown: ScoreBreakdownVM;
  report: { path: string; sha?: string; decision: string };
  next: { command: string; label: string }[];
}

/** Human names for score formulas (config-format.md: metrics.score.formula). */
const FORMULAS: Record<string, { text: string; plain: string }> = {
  crap_dup_sites: { text: "Σ CRAP × (1 + copy) × sites", plain: "sum(CRAP*(1+dup)*sites)" },
};

/** The score breakdown of the head side (score.md#breakdown); text from the report goes through the sanitiser. */
export function scoreBreakdown(report: Report, reportPath: string): ScoreBreakdownVM {
  const terms = report.score.terms;
  const f = FORMULAS[report.score.formula];
  const noCopy = terms.filter((t) => t.dup === 0 && t.sites === 1);
  const collapse = noCopy.length > SCORE_PLAIN_COLLAPSE;
  const listed = (collapse ? terms.filter((t) => !(t.dup === 0 && t.sites === 1)) : [...terms]).sort(
    (a, b) => b.risk - a.risk || (a.fn < b.fn ? -1 : a.fn > b.fn ? 1 : 0),
  );
  const shown = listed.slice(0, SCORE_MAX_ROWS);
  return {
    formula: san(f?.text ?? report.score.formula),
    formulaPlain: san(f?.plain ?? report.score.formula),
    rows: shown.map((t) => ({
      name: san(t.symbol),
      loc: san(`${t.file}:${t.line}`),
      crap: String(t.crap),
      dup: t.dup,
      ...(t.copies !== undefined ? { copies: san(t.copies) } : {}),
      sites: String(t.sites),
      risk: String(t.risk),
    })),
    ...(collapse ? { plain: { count: noCopy.length, risk: String(Math.round(noCopy.reduce((a, t) => a + t.risk, 0) * 1e4) / 1e4) } } : {}),
    more: listed.length - shown.length,
    reportPath,
  };
}

const NEXT_FLAG = { blocker: "-B", high: "-H", medium: "-M", low: "-L", info: "-L" } as const;
const NEXT_LABEL = { "-B": "fix all blockers", "-H": "fix high and above", "-M": "fix medium and above", "-L": "fix all" } as const;

function fmtNum(n: number): string {
  return Number.isInteger(n) ? String(n) : String(Math.round(n * 100) / 100);
}

const short = (hash: string, n: number): string => hash.slice(0, n);
const symbolName = (symbol: string): string => symbol.slice(symbol.indexOf("#") + 1);

const PATH_RE = /(?:[\w.@-]+\/)*[\w.@-]+\.(?:ts|tsx|js|mjs|json|yml|yaml|md):\d+|\.aicek\/[\w./-]+/g;

/** Backtick segments become inline code, `file:line` tokens and `.aicek/…` paths become path spans. */
export function rich(raw: string): Span[] {
  const out: Span[] = [];
  san(raw).split("`").forEach((seg, i) => {
    if (i % 2 === 1) {
      if (seg !== "") out.push({ text: seg, tone: "code", tick: true, repo: true });
      return;
    }
    let last = 0;
    for (const m of seg.matchAll(PATH_RE)) {
      if (m.index > last) out.push({ text: seg.slice(last, m.index) });
      out.push({ text: m[0], tone: "path", repo: true });
      last = m.index + m[0].length;
    }
    if (last < seg.length) out.push({ text: seg.slice(last) });
  });
  return out;
}

/** `src/x.ts#name` → `name`; `(src/x.ts:3)` → `src/x.ts:3` so every location is a standalone token. */
function clean(msg: string): string {
  return san(msg).replace(/[\w.@/-]+\.(?:ts|tsx|js|mjs)#(\w+)/g, "$1").replace(/\(([^\s()]+\.\w+:\d+)\)/g, "$1");
}

const pathSpan = (text: string): Span => ({ text: san(text), tone: "path", repo: true });

function evidenceRows(f: Finding, hasProbe: boolean): RowVM[] {
  const rows: RowVM[] = [];
  const ev: Evidence[] = f.evidence.filter((e) => !(hasProbe && e.kind === "probe"));
  for (let i = 0; i < ev.length; i++) {
    const e = ev[i]!;
    const msg = clean(e.message);
    const ce = /^counterexample: (.*)$/s.exec(msg);
    if (ce) {
      const next = ev[i + 1];
      const spans: Span[] = [{ text: ce[1]!, tone: "warn" }];
      if (next && next.kind === "note" && next.loc) {
        spans.push({ text: " → " }, ...rich(clean(next.message).replace("says no", "rejects")));
        i++;
      }
      rows.push({ label: "input", spans });
      continue;
    }
    const proof = /^confirmed by running (\S+?):?(?:\s|$)/.exec(msg);
    if (proof) {
      rows.push({ label: "proof", spans: [{ text: "confirmed by running " }, pathSpan(proof[1]!)] });
      continue;
    }
    if (e.kind === "note" && !e.loc && /^inside /.test(msg)) continue;
    const spans = rich(msg);
    if (e.loc) {
      const where = san(`${e.loc.file}:${e.loc.line}`);
      if (!msg.includes(where)) spans.push({ text: " " }, pathSpan(where));
    }
    rows.push({ label: "why", spans });
  }
  return rows;
}

/** A code fix (it has structured edits) is code; otherwise prose where `name(…)` is highlighted. */
function fixSpans(f: Finding): Span[] {
  const fix = san(f.fix ?? "");
  if (f.edits && f.edits.length > 0) return [{ text: fix, tone: "code", repo: true }];
  const spans: Span[] = [];
  let last = 0;
  for (const m of fix.matchAll(/[A-Za-z_]\w*\(…\)/g)) {
    if (m.index > last) spans.push(...rich(fix.slice(last, m.index)));
    spans.push({ text: m[0], tone: "code" });
    last = m.index + m[0].length;
  }
  if (last < fix.length) spans.push(...rich(fix.slice(last)));
  return spans;
}

function findingVM(f: Finding, n: number, hasProbe: boolean, o: ViewOptions, hn: number): FindingVM {
  const rows: RowVM[] = [{ label: "msg", spans: rich(f.message) }];
  if (o.evidence) rows.push(...evidenceRows(f, hasProbe));
  if (f.cost) rows.push({ label: "cost", spans: [{ text: `${f.cost.sites} edit site${f.cost.sites === 1 ? "" : "s"}` }] });
  if (o.fix && f.fix) rows.push({ label: "fix", spans: fixSpans(f) });
  return {
    n,
    severity: f.severity,
    rule: san(f.rule),
    ...(f.subject ? { subject: san(f.subject) } : {}),
    file: san(f.file),
    line: f.line,
    ...(f.symbol ? { symbol: san(symbolName(f.symbol)) } : {}),
    fp: san(short(f.fingerprint, hn)),
    rows,
  };
}

function probeVM(p: ProbeResult): ProbeVM {
  return {
    policy: san(p.policy),
    site: san(p.canonicalSite),
    sitesNeeded: p.sitesNeeded,
    approximate: p.approximate,
    outcomes: p.columns.map((column) => ({ column: san(column), outcome: p.oneEdit[column] })),
    failures: p.failures.map((f) => ({
      column: san(f.column),
      text: [{ text: san(f.input), repo: true }, { text: san(` → expected ${f.expected}, got ${f.actual}`) }],
      test: san(f.test.includes("#") ? f.test.slice(0, f.test.indexOf("#")) : f.test),
    })),
  };
}

function rangeOf(r: Report): string {
  switch (r.input.mode) {
    case "diff":
      return `${short(r.input.base ?? "?", 7)}..${short(r.input.head, 7)}`;
    case "at":
      return `at:${short(r.input.head, 7)}`;
    default:
      return "tree";
  }
}

export function buildViewModel(report: Report, opts: Partial<ViewOptions> = {}): VerifyViewModel {
  const o: ViewOptions = { ...DEFAULT_VIEW_OPTIONS, ...opts };
  const hn = o.hashChars ?? 4;
  const reportPath = san(o.reportPath ?? ".aicek/report.json");
  const count = (fs: readonly Finding[]) => SEVERITY_ORDER.map((severity) => ({ severity, n: fs.filter((f) => f.severity === severity).length }));
  const limit = o.maxFindings !== undefined && o.maxFindings >= 0 ? o.maxFindings : report.findings.length;
  const shown = report.findings.slice(0, limit);
  const rest = report.findings.slice(limit);
  const diff = report.input.mode === "diff";
  const first = report.findings[0];
  const flag = first ? NEXT_FLAG[first.severity] : undefined;

  return {
    verdict: report.verdict,
    score: {
      head: fmtNum(report.score.head),
      ...(diff ? { base: fmtNum(report.score.base), delta: (report.score.delta > 0 ? "+" : "") + fmtNum(report.score.delta) } : {}),
      deltaSign: report.score.delta > 0 ? 1 : report.score.delta < 0 ? -1 : 0,
    },
    coverageNotMeasured: report.score.coverage === "not-measured",
    counts: count(report.findings),
    range: san(rangeOf(report)),
    config: san(`${report.config.path}@${short(report.config.hash, hn)}`),
    version: san(report.tool.version),
    findings: shown.map((f, i) =>
      findingVM(f, i + 1, f.subject !== undefined && report.probes.some((p) => p.policy === f.subject), o, hn),
    ),
    ...(rest.length > 0 ? { omitted: { count: rest.length, counts: count(rest).filter((c) => c.n > 0), reportPath } } : {}),
    probes: report.probes.map(probeVM),
    notChecked: o.notChecked ? report.notChecked.map((nc) => ({ site: san(nc.site), reason: rich(nc.reason) })) : [],
    scoreBreakdown: scoreBreakdown(report, reportPath),
    report: { path: reportPath, ...(o.reportSha ? { sha: short(o.reportSha, hn) } : {}), decision: san(short(report.decisionHash, hn)) },
    next: flag ? [{ command: `aicek patch ${flag}`, label: NEXT_LABEL[flag] }, { command: "aicek patch -n1", label: "fix #1" }] : [],
  };
}
