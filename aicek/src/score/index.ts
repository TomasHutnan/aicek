/**
 * The score (score.md): Σ CRAP × (1 + dup) × sites over the scored functions, base → head → delta,
 * plus the CHG-005 per-function limit and the INFO finding for missing coverage.
 *
 * Scored functions (the same rule for both sides):
 * - diff mode: functions in a changed file that are new at head, deleted at head, or whose bodyHash
 *   differs. A function that exists on one side only counts 0 on the other. A renamed file maps
 *   `oldPath#x` at base to `path#x` at head, so a pure rename scores nothing.
 * - full scan (`at`, `tree`): every head function; base is 0.
 * Sums run over functions sorted by id (byte-wise). base and head are rounded to 4 decimals and
 * delta = round(head − base), so the report never shows float noise like 0.30000000000000004.
 * head and base are the sum of the rounded per-function risks, so the report's `terms` add up to `head` exactly.
 * The entropy term (w_entropy × Δ approach entropy) is not implemented.
 */
import type { AicekConfig } from "../config/schema.js";
import { fingerprint } from "../report/assemble.js";
import type { ChangedFile, Finding, FunctionFact, InputMode, Report, ScoreTerm, Severity } from "../types.js";
import { byteCompare } from "../util/sort.js";
import { functionCoverage, type CoverageSource, type LcovData } from "./lcov.js";

export * from "./lcov.js";
export * from "./coverage.js";

/** CRAP(m) = comp² × (1 − cov/100)³ + comp. `cov` in percent, clamped to 0..100. */
export function crap(comp: number, cov: number): number {
  const c = Math.min(100, Math.max(0, cov));
  return comp * comp * Math.pow(1 - c / 100, 3) + comp;
}

/** risk(m) = CRAP × (1 + dup) × sites. `sites` is at least 1. */
export function risk(crapValue: number, dup: 0 | 1, sites: number): number {
  return crapValue * (1 + dup) * Math.max(1, sites);
}

/** Rounds to 4 decimals and turns −0 into 0. */
export function roundScore(x: number): number {
  const r = Math.round(x * 1e4) / 1e4;
  return r === 0 ? 0 : r;
}

export interface FunctionScore {
  id: string;
  file: string;
  line: number;                 // FunctionFact.loc.line (AST position)
  complexity: number;
  coverage: number;             // percent
  coverageSource: CoverageSource | "not-measured";
  coverageReason?: string;      // only when coverageSource is "missing"
  crap: number;
  dup: 0 | 1;
  copies?: string;              // policy name when dup = 1
  sites: number;
  risk: number;
  bodyHash: string;
}

export interface ScoreInput {
  baseFns: readonly FunctionFact[];   // empty for full scans
  headFns: readonly FunctionFact[];
  diff: readonly ChangedFile[];
  mode: InputMode;
  coverageBase: LcovData | null;
  coverageHead: LcovData | null;
  /** Head functions that copy a policy's condition (CHG-002 / DUP-001) → edit sites of that policy. */
  dupSites: ReadonlyMap<string, number>;
  /** The same for base functions; default empty. */
  dupSitesBase?: ReadonlyMap<string, number>;
  /** Head function id → name of the policy it copies (for `terms[].copies`); optional. */
  dupPolicies?: ReadonlyMap<string, string>;
  formula?: string;             // metrics.score.formula; default "crap_dup_sites"
  /** false: coverage was not measured (no metrics.coverage, or --no-tests); every function counts cov = 100 %. Default true. */
  coverageMeasured?: boolean;
}

export interface ScoreDetail {
  score: Report["score"];
  base: FunctionScore[];        // sorted by id
  head: FunctionScore[];        // sorted by id
}

function scoreFn(fn: FunctionFact, lcov: LcovData | null, dupSites: ReadonlyMap<string, number>, measured: boolean, policies: ReadonlyMap<string, string> = new Map()): FunctionScore {
  const cov: { pct: number; source: CoverageSource | "not-measured"; reason?: string } = measured
    ? functionCoverage(lcov, fn)
    : { pct: 100, source: "not-measured" };
  const c = crap(fn.complexity, cov.pct);
  const s = dupSites.get(fn.id);
  const dup: 0 | 1 = s !== undefined ? 1 : 0;
  const sites = s !== undefined ? Math.max(1, s) : 1;
  return {
    id: fn.id,
    file: fn.file,
    line: fn.loc.line,
    complexity: fn.complexity,
    coverage: cov.pct,
    coverageSource: cov.source,
    ...(cov.reason !== undefined ? { coverageReason: cov.reason } : {}),
    crap: c,
    dup,
    ...(dup === 1 && policies.has(fn.id) ? { copies: policies.get(fn.id)! } : {}),
    sites,
    risk: risk(c, dup, sites),
    bodyHash: fn.bodyHash,
  };
}

/** `file#rest` with the file part replaced. */
function rebase(id: string, from: string, to: string): string {
  return id.startsWith(`${from}#`) ? `${to}${id.slice(from.length)}` : id;
}

/**
 * Which base and head functions are scored (see the module comment). Returns them sorted by id.
 */
export function scoredFunctions(input: Pick<ScoreInput, "baseFns" | "headFns" | "diff" | "mode">): { base: FunctionFact[]; head: FunctionFact[] } {
  const byId = (a: FunctionFact, b: FunctionFact): number => byteCompare(a.id, b.id);
  if (input.mode !== "diff") return { base: [], head: [...input.headFns].sort(byId) };

  const headFiles = new Set<string>();
  const baseFiles = new Set<string>();
  const deletedFiles = new Set<string>();
  const renames = new Map<string, string>();   // base path → head path
  for (const d of input.diff) {
    if (d.status === "deleted") deletedFiles.add(d.path);
    else if (d.status === "renamed" && d.oldPath !== undefined) {
      headFiles.add(d.path);
      baseFiles.add(d.oldPath);
      renames.set(d.oldPath, d.path);
    } else {
      headFiles.add(d.path);
      baseFiles.add(d.path);
    }
  }
  const head: FunctionFact[] = [];
  const base: FunctionFact[] = [];
  // Base functions keyed by their head-side id. Functions of deleted files never get a head id: a
  // deleted `a.ts` and a rename `b.ts → a.ts` in one diff would otherwise collide.
  const baseByHeadId = new Map<string, FunctionFact>();
  for (const fn of input.baseFns) {
    if (deletedFiles.has(fn.file)) {
      base.push(fn);   // deleted at head: base only
      continue;
    }
    const to = renames.get(fn.file);
    baseByHeadId.set(to !== undefined ? rebase(fn.id, fn.file, to) : fn.id, fn);
  }
  const headIds = new Set(input.headFns.map((f) => f.id));

  for (const fn of input.headFns) {
    if (!headFiles.has(fn.file)) continue;
    const old = baseByHeadId.get(fn.id);
    if (old === undefined) head.push(fn);
    else if (old.bodyHash !== fn.bodyHash) {
      head.push(fn);
      base.push(old);
    }
  }
  for (const [hid, fn] of baseByHeadId) {
    if (baseFiles.has(fn.file) && !headIds.has(hid)) base.push(fn);   // deleted at head
  }
  return { base: base.sort(byId), head: head.sort(byId) };
}

/** Per-function scores and the totals. */
export function scoreDetail(input: ScoreInput): ScoreDetail {
  const sel = scoredFunctions(input);
  const measured = input.coverageMeasured !== false;
  const base = sel.base.map((f) => scoreFn(f, input.coverageBase, input.dupSitesBase ?? new Map(), measured));
  const head = sel.head.map((f) => scoreFn(f, input.coverageHead, input.dupSites, measured, input.dupPolicies));
  const sum = (xs: FunctionScore[]): number => roundScore(xs.reduce((acc, x) => acc + roundScore(x.risk), 0));
  const b = sum(base);
  const h = sum(head);
  const terms = head.map(toTerm);
  const termSum = roundScore(terms.reduce((acc, t) => acc + t.risk, 0));
  if (termSum !== h) throw new Error(`score terms sum to ${termSum}, head score is ${h}`);
  return { score: { base: b, head: h, delta: roundScore(h - b), formula: input.formula ?? "crap_dup_sites", coverage: measured ? "measured" : "not-measured", terms }, base, head };
}

/** The report's per-function term (all numbers rounded to 4 decimals). */
export function toTerm(f: FunctionScore): ScoreTerm {
  return {
    fn: f.id,
    file: f.file,
    line: f.line,
    symbol: f.id.slice(f.id.indexOf("#") + 1),
    complexity: f.complexity,
    coverage: f.coverageSource === "not-measured" ? null : roundScore(f.coverage),
    crap: roundScore(f.crap),
    dup: f.dup,
    ...(f.copies !== undefined ? { copies: f.copies } : {}),
    sites: f.sites,
    risk: roundScore(f.risk),
  };
}

/** `Report.score` for the input. */
export function computeScore(input: ScoreInput): Report["score"] {
  return scoreDetail(input).score;
}

// ---------------------------------------------------------------------------
// Findings: CHG-005 (CRAP over the limit) and COV-001 (INFO: coverage missing)
// ---------------------------------------------------------------------------

export const CRAP_RULE = "CHG-005";
export const COVERAGE_INFO_RULE = "COV-001";

const fmt = (x: number): string => String(roundScore(x));

export interface ScoreFindingOptions {
  max: number;                  // metrics.crap.max
  severity: Severity;           // metrics.crap.severity (default medium)
  /** Run-level coverage notes (runCoverage().notes for head), attached as evidence to COV-001. */
  coverageNotes?: readonly string[];
}

export function scoreFindingOptions(config: Pick<AicekConfig, "metrics">, coverageNotes: readonly string[] = []): ScoreFindingOptions {
  return { max: config.metrics.crap.max, severity: config.metrics.crap.severity, coverageNotes };
}

/**
 * CHG-005 for each scored head function with CRAP (rounded to 4 decimals) > max, and an INFO COV-001 for each scored head
 * function whose coverage is missing (counted as 0 %). Fingerprint = rule + function id + bodyHash,
 * ordinal 0: stable under line moves and reformatting, never the line. Unsorted; the report sorts.
 */
export function scoreFindings(head: readonly FunctionScore[], opts: ScoreFindingOptions): Finding[] {
  const out: Finding[] = [];
  for (const f of head) {
    // Decide on the rounded value the message shows, so "CRAP 30 is over the limit 30" can't happen.
    if (roundScore(f.crap) > opts.max) {
      out.push({
        rule: CRAP_RULE,
        severity: opts.severity,
        file: f.file,
        line: f.line,
        symbol: f.id,
        message: `CRAP ${fmt(f.crap)} is over the limit ${opts.max}`,
        evidence: [{ kind: "note", message: `complexity ${f.complexity}, coverage ${fmt(f.coverage)} %: CRAP = ${f.complexity}² × (1 − ${fmt(f.coverage)}/100)³ + ${f.complexity}` }],
        fix: "split the function or cover it with tests",
        fingerprint: fingerprint(CRAP_RULE, f.id, f.bodyHash, 0),
      });
    }
    if (f.coverageSource === "missing") {
      out.push({
        rule: COVERAGE_INFO_RULE,
        severity: "info",
        file: f.file,
        line: f.line,
        symbol: f.id,
        message: `no coverage for this function (${f.coverageReason ?? "unknown"}): counted as 0 %`,
        evidence: (opts.coverageNotes ?? []).map((m) => ({ kind: "note" as const, message: m })),
        fingerprint: fingerprint(COVERAGE_INFO_RULE, f.id, f.bodyHash, 0),
      });
    }
  }
  return out;
}
