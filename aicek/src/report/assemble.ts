/**
 * Turns the engine's raw results into a finished Report: sorted findings, verdict, decision hash.
 * Pure: no I/O, no clock. See determinism.md#two-hashes and config-format.md#gate.
 */
import { ToolError } from "../errors.js";
import type { AicekConfig } from "../config/schema.js";
import { EXIT, type ExitCode, type Finding, type NotChecked, type Report, type Severity } from "../types.js";
import { byteCompare, compareFindings, severityRank } from "../util/sort.js";
import { canonicalHash } from "./canonical.js";

/** Everything except what this module derives. */
export type PartialReport = Omit<Report, "verdict" | "decisionHash">;

export interface GateOptions {
  failOn: "blocker" | "high";          // gate.fail_on, or --fail-on
  maxIncrease: number | null;          // metrics.score.max_increase
  onlyNew: boolean;                    // gate.only_new; applies only when baseFindings is given
}

export interface FinalizeOptions {
  gate: GateOptions;
  /** Findings of the same rules on the base snapshot (diff mode). With `gate.onlyNew` they are subtracted as a multiset. */
  baseFindings?: readonly Pick<Finding, "rule" | "fingerprint">[];
}

/** Gate options from the head config, with the optional `--fail-on` override. */
export function gateFromConfig(config: AicekConfig, failOnOverride?: "blocker" | "high"): GateOptions {
  return {
    failOn: failOnOverride ?? config.gate.fail_on,
    maxIncrease: config.metrics.score.max_increase,
    onlyNew: config.gate.only_new,
  };
}

// ---------------------------------------------------------------------------
// Fingerprints
// ---------------------------------------------------------------------------

/**
 * sha256 over the canonical JSON array [rule, symbolPath, normCode, ordinal].
 * An array (not string concatenation) so that field boundaries can't collide. Never pass a line number.
 */
export function fingerprint(rule: string, symbolPath: string, normCode: string, ordinal: number): string {
  if (!Number.isInteger(ordinal) || ordinal < 0) throw new ToolError(`fingerprint ordinal must be a non-negative integer, got ${ordinal}`);
  return canonicalHash([rule, symbolPath, normCode, ordinal]);
}

/**
 * Occurrence ordinals for a list of matches in source order: the k-th (0-based) item with the same
 * (rule, symbolPath, normCode) gets ordinal k, so two identical violations in one function stay distinct.
 */
export function occurrenceOrdinals(items: readonly { rule: string; symbolPath: string; normCode: string }[]): number[] {
  const seen = new Map<string, number>();
  return items.map((it) => {
    const key = JSON.stringify([it.rule, it.symbolPath, it.normCode]);
    const k = seen.get(key) ?? 0;
    seen.set(key, k + 1);
    return k;
  });
}

/** Fingerprints for matches in source order (ordinals assigned by occurrenceOrdinals). */
export function fingerprintAll(items: readonly { rule: string; symbolPath: string; normCode: string }[]): string[] {
  const ordinals = occurrenceOrdinals(items);
  return items.map((it, i) => fingerprint(it.rule, it.symbolPath, it.normCode, ordinals[i]!));
}

// ---------------------------------------------------------------------------
// Sorting, only_new, verdict, decision hash
// ---------------------------------------------------------------------------

/** A sorted copy: severity → file → line → rule → fingerprint. */
export function sortFindings(findings: readonly Finding[]): Finding[] {
  return [...findings].sort(compareFindings);
}

function compareNotChecked(a: NotChecked, b: NotChecked): number {
  return byteCompare(a.site, b.site) || byteCompare(a.reason, b.reason);
}

const multisetKey = (f: Pick<Finding, "rule" | "fingerprint">): string => `${f.rule}\u0000${f.fingerprint}`;

/**
 * Head findings that are new relative to base, compared as a multiset of (rule, fingerprint):
 * three identical findings at head against two at base leaves one. Keeps head order;
 * the earliest matching head findings are the ones consumed by base.
 */
export function onlyNew<T extends Pick<Finding, "rule" | "fingerprint">>(
  base: readonly Pick<Finding, "rule" | "fingerprint">[],
  head: readonly T[],
): T[] {
  const left = new Map<string, number>();
  for (const f of base) left.set(multisetKey(f), (left.get(multisetKey(f)) ?? 0) + 1);
  return head.filter((f) => {
    const k = multisetKey(f);
    const n = left.get(k) ?? 0;
    if (n > 0) {
      left.set(k, n - 1);
      return false;
    }
    return true;
  });
}

/** True when the severity is at or above the gate threshold. `info` never fails. */
export function failsGate(severity: Severity, failOn: GateOptions["failOn"]): boolean {
  return severity !== "info" && severityRank(severity) <= severityRank(failOn);
}

export function computeVerdict(findings: readonly Finding[], score: Pick<Report["score"], "delta">, gate: GateOptions): Report["verdict"] {
  if (findings.some((f) => failsGate(f.severity, gate.failOn))) return "FAIL";
  if (gate.maxIncrease !== null && score.delta > gate.maxIncrease) return "FAIL";
  return "PASS";
}

/**
 * sha256 over the canonical {verdict, score (without its `coverage` mode), decisions}, where decisions is the sorted multiset of
 * [rule, severity, fingerprint]. Independent of lines, evidence, snippets, tree hash and finding order.
 */
export function decisionHash(report: Pick<Report, "verdict" | "findings"> & { score: Pick<Report["score"], "base" | "head" | "delta" | "formula"> }): string {
  const decisions = report.findings
    .map((f) => [f.rule, f.severity, f.fingerprint] as const)
    .sort((a, b) => byteCompare(a[0], b[0]) || byteCompare(a[1], b[1]) || byteCompare(a[2], b[2]));
  return canonicalHash({ verdict: report.verdict, score: { base: report.score.base, head: report.score.head, delta: report.score.delta, formula: report.score.formula }, decisions });
}

/** Throws unless `path` is a non-empty repo-relative path with `/` and no `.`/`..`/empty segments or drive letter. */
export function assertRelative(path: string, what: string): void {
  const bad =
    path === "" ||
    path.startsWith("/") ||
    path.includes("\\") ||
    /^[A-Za-z]:/.test(path) ||
    path.split("/").some((seg) => seg === "" || seg === "." || seg === "..");
  if (bad) throw new ToolError(`${what} must be a repo-relative path with '/', got ${JSON.stringify(path)}`);
}

/**
 * Sort findings and notChecked, apply only_new, decide the verdict and compute the decision hash.
 * Returns a new Report; the input is not mutated. Probes keep their (config) order.
 */
export function finalizeReport(partial: PartialReport, opts: FinalizeOptions): Report {
  for (const f of partial.findings) {
    assertRelative(f.file, `finding ${f.rule} file`);
    for (const e of f.evidence) if (e.loc) assertRelative(e.loc.file, `finding ${f.rule} evidence file`);
    if (!/^[0-9a-f]{64}$/.test(f.fingerprint)) throw new ToolError(`finding ${f.rule} at ${f.file}:${f.line} has no sha256 fingerprint`);
  }
  let findings = sortFindings(partial.findings);
  if (opts.gate.onlyNew && opts.baseFindings) findings = onlyNew(opts.baseFindings, findings);
  const verdict = computeVerdict(findings, partial.score, opts.gate);
  const report: Report = {
    ...partial,
    verdict,
    findings,
    notChecked: [...partial.notChecked].sort(compareNotChecked),
    decisionHash: "",
  };
  report.decisionHash = decisionHash(report);
  return report;
}

// ---------------------------------------------------------------------------
// Exit codes (cli.md#exit-codes)
// ---------------------------------------------------------------------------

/** 0 PASS · 1 FAIL · 2 for any error (config, tool, or unexpected). */
export function exitCodeFor(outcome: Pick<Report, "verdict"> | Error | unknown): ExitCode {
  if (outcome !== null && typeof outcome === "object" && !(outcome instanceof Error) && "verdict" in outcome) {
    const v = (outcome as Pick<Report, "verdict">).verdict;
    if (v === "PASS") return EXIT.PASS;
    if (v === "FAIL") return EXIT.FAIL;
  }
  return EXIT.ERROR;
}
