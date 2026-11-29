/**
 * Golden-report helpers: a zod schema for `Report`, the placeholder mask, a readable deep diff
 * and the internal-consistency checks. See README.md in this folder for how the goldens were derived.
 */
import { readFileSync } from "node:fs";
import { z } from "zod";
import type { Report, Severity } from "../../src/types.js";
import { SEVERITY_ORDER } from "../../src/types.js";
import { byteCompare, compareFindings } from "../../src/util/sort.js";

// ---------------------------------------------------------------------------
// Schema (strict: an unknown key in a golden or a report is an error)
// ---------------------------------------------------------------------------

const severity = z.enum(["blocker", "high", "medium", "low", "info"]);
const outcome = z.enum(["PASS", "FAIL"]);
const loc = z.strictObject({ file: z.string(), line: z.number().int().positive(), column: z.number().int().positive() });

const evidence = z.strictObject({
  kind: z.enum(["location", "equivalence", "probe", "path", "note"]),
  message: z.string(),
  loc: loc.optional(),
  snippet: z.string().optional(),
});

const finding = z.strictObject({
  rule: z.string(),
  subject: z.string().optional(),
  severity,
  file: z.string(),
  line: z.number().int().positive(),
  symbol: z.string().optional(),
  message: z.string(),
  evidence: z.array(evidence),
  cost: z.strictObject({ sites: z.number().int().nonnegative() }).optional(),
  fix: z.string().optional(),
  edits: z
    .array(
      z.strictObject({
        file: z.string(),
        line: z.number().int().positive(),
        column: z.number().int().positive(),
        endLine: z.number().int().positive(),
        endColumn: z.number().int().positive(),
        replacement: z.string(),
      }),
    )
    .optional(),
  fingerprint: z.string(),
});

const probeResult = z.strictObject({
  policy: z.string(),
  canonicalSite: z.string(),
  columns: z.array(z.string()),
  oneEdit: z.record(z.string(), outcome),
  matrix: z.array(
    z.strictObject({
      site: z.string(),
      direction: z.enum(["allow", "reject"]),
      injected: z.string(),
      results: z.record(z.string(), outcome),
    }),
  ),
  sitesNeeded: z.number().int().nonnegative(),
  approximate: z.boolean(),
  failures: z.array(
    z.strictObject({ column: z.string(), test: z.string(), input: z.string(), expected: z.string(), actual: z.string() }),
  ),
});

const lcov = z.strictObject({ lcovHash: z.string().nullable() });

export const reportSchema = z.strictObject({
  tool: z.strictObject({ name: z.literal("aicek"), version: z.string(), deps: z.record(z.string(), z.string()) }),
  config: z.strictObject({ path: z.string(), hash: z.string(), approved: z.string().optional() }),
  input: z.strictObject({
    mode: z.enum(["diff", "at", "tree"]),
    base: z.string().optional(),
    head: z.string(),
    treeHash: z.string(),
  }),
  coverage: z.strictObject({ base: lcov.optional(), head: lcov }),
  verdict: z.enum(["PASS", "FAIL"]),
  score: z.strictObject({
    base: z.number(),
    head: z.number(),
    delta: z.number(),
    formula: z.string(),
    coverage: z.enum(["measured", "not-measured"]),
    terms: z.array(
      z.strictObject({
        fn: z.string(),
        file: z.string(),
        line: z.number().int().positive(),
        symbol: z.string(),
        complexity: z.number().int().positive(),
        coverage: z.number().min(0).max(100).nullable(),
        crap: z.number(),
        dup: z.union([z.literal(0), z.literal(1)]),
        copies: z.string().optional(),
        sites: z.number().int().positive(),
        risk: z.number(),
      }),
    ),
  }),
  findings: z.array(finding),
  probes: z.array(probeResult),
  notChecked: z.array(z.strictObject({ site: z.string(), reason: z.string() })),
  decisionHash: z.string(),
});

// Type-level check: the schema and the frozen `Report` contract are mutually assignable.
type SchemaReport = z.infer<typeof reportSchema>;
export const _schemaMatchesReport: [SchemaReport extends Report ? true : never, Report extends SchemaReport ? true : never] = [
  true,
  true,
];

// ---------------------------------------------------------------------------
// Placeholders and masking
// ---------------------------------------------------------------------------

/** A golden string equal to a key matches any actual string matching the pattern. */
export const PLACEHOLDERS: Readonly<Record<string, RegExp>> = {
  "<hash>": /^[0-9a-f]{64}$/,                 // sha256 hex: fingerprints, config/lcov/decision hashes
  "<sha>": /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/, // git object id (SHA-1 or SHA-256 repos): commits, tree hash
};

/** The only paths where a golden may hold a placeholder (`[]` = any array index). */
export const PLACEHOLDER_PATHS: readonly string[] = [
  "config.hash",
  "config.approved",
  "coverage.base.lcovHash",
  "coverage.head.lcovHash",
  "decisionHash",
  "findings[].fingerprint",
  "input.base",
  "input.head",
  "input.treeHash",
];

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** Every placeholder in a golden, as [path with indices, generic path with `[]`]. */
export function placeholderPaths(golden: unknown, path = "", generic = ""): [string, string][] {
  if (typeof golden === "string") return golden in PLACEHOLDERS ? [[path, generic]] : [];
  if (Array.isArray(golden)) return golden.flatMap((v, i) => placeholderPaths(v, `${path}[${i}]`, `${generic}[]`));
  if (isObj(golden)) {
    return Object.entries(golden).flatMap(([k, v]) =>
      placeholderPaths(v, path ? `${path}.${k}` : k, generic ? `${generic}.${k}` : k),
    );
  }
  return [];
}

/**
 * A copy of `actual` where every value that sits under a golden placeholder and matches its
 * pattern is replaced by the placeholder. Everything else is left as is, so the deep compare sees it.
 */
export function mask(golden: unknown, actual: unknown): unknown {
  if (typeof golden === "string" && golden in PLACEHOLDERS) {
    return typeof actual === "string" && PLACEHOLDERS[golden]!.test(actual) ? golden : actual;
  }
  if (Array.isArray(golden) && Array.isArray(actual)) return actual.map((v, i) => mask(golden[i], v));
  if (isObj(golden) && isObj(actual)) {
    return Object.fromEntries(Object.entries(actual).map(([k, v]) => [k, mask(golden[k], v)]));
  }
  return actual;
}

// ---------------------------------------------------------------------------
// Deep diff
// ---------------------------------------------------------------------------

const show = (v: unknown): string => (v === undefined ? "(missing)" : JSON.stringify(v));

/** Differences between two JSON values, one line each: `path: expected …, got …`. */
export function diff(expected: unknown, actual: unknown, path = "$"): string[] {
  if (Array.isArray(expected) && Array.isArray(actual)) {
    const out: string[] = [];
    if (expected.length !== actual.length) out.push(`${path}: expected ${expected.length} items, got ${actual.length}`);
    const n = Math.max(expected.length, actual.length);
    for (let i = 0; i < n; i++) out.push(...diff(expected[i], actual[i], `${path}[${i}]`));
    return out;
  }
  if (isObj(expected) && isObj(actual)) {
    const keys = [...new Set([...Object.keys(expected), ...Object.keys(actual)])].sort(byteCompare);
    return keys.flatMap((k) => diff(expected[k], actual[k], `${path}.${k}`));
  }
  return Object.is(expected, actual) ? [] : [`${path}: expected ${show(expected)}, got ${show(actual)}`];
}

export function loadGolden(goldenPath: string | URL): Report {
  return reportSchema.parse(JSON.parse(readFileSync(goldenPath, "utf8"))) as Report;
}

/** Masks placeholder fields, deep-compares, and throws a readable diff on mismatch. */
export function assertMatchesGolden(actual: Report, goldenPath: string | URL): void {
  const golden = loadGolden(goldenPath);
  // Round-trip through JSON so `undefined` fields compare like they do in report.json.
  const masked = mask(golden, JSON.parse(JSON.stringify(actual)));
  const lines = diff(golden, masked);
  if (lines.length === 0) return;
  const max = 40;
  const shown = lines.slice(0, max).map((l) => `  ${l}`);
  if (lines.length > max) shown.push(`  … and ${lines.length - max} more`);
  throw new Error(`report does not match golden ${String(goldenPath)} (${lines.length} differences):\n${shown.join("\n")}`);
}

// ---------------------------------------------------------------------------
// Internal consistency
// ---------------------------------------------------------------------------

export interface ConsistencyOptions {
  failOn: Severity;                       // gate.fail_on of the head config
  columns: Record<string, string[]>;      // policy → used_by labels in config order (head config)
}

/** Parses "src/api.ts:5" into [file, line]. */
function splitSite(site: string): [string, number] {
  const i = site.lastIndexOf(":");
  return [site.slice(0, i), Number(site.slice(i + 1))];
}

/** Exact minimal set cover size: the smallest set of rows that has a PASS in every column. */
export function minimalCover(matrix: Report["probes"][number]["matrix"], allColumns: string[]): number | null {
  const n = matrix.length;
  // Columns no single-site edit passes are reported in notChecked and ignored (probe.md), as the engine does.
  const columns = allColumns.filter((c) => matrix.some((r) => r.results[c] === "PASS"));
  for (let size = 1; size <= n; size++) {
    const pick = (start: number, chosen: number[]): boolean => {
      if (chosen.length === size) return columns.every((c) => chosen.some((i) => matrix[i]!.results[c] === "PASS"));
      for (let i = start; i < n; i++) if (pick(i + 1, [...chosen, i])) return true;
      return false;
    };
    if (pick(0, [])) return size;
  }
  return null;
}

/** Problems with a report that no correct engine could produce; empty when consistent. */
export function checkConsistency(r: Report, opts: ConsistencyOptions): string[] {
  const out: string[] = [];
  const sameKeys = (o: Record<string, unknown>, cols: string[]) =>
    JSON.stringify(Object.keys(o).sort(byteCompare)) === JSON.stringify([...cols].sort(byteCompare));

  // Findings: sorted severity → file → line → rule.
  for (let i = 1; i < r.findings.length; i++) {
    if (compareFindings(r.findings[i - 1]!, r.findings[i]!) > 0) out.push(`findings[${i}] is out of order`);
  }

  // Verdict: FAIL iff a finding is at or above gate.fail_on (no score limit in the demo config).
  const limit = SEVERITY_ORDER.indexOf(opts.failOn);
  const failing = r.findings.some((f) => SEVERITY_ORDER.indexOf(f.severity) <= limit);
  if ((r.verdict === "FAIL") !== failing) out.push(`verdict ${r.verdict} contradicts findings at/above ${opts.failOn}`);

  if (r.score.delta !== r.score.head - r.score.base) out.push("score.delta != head - base");
  const termSum = Math.round(r.score.terms.reduce((a, t) => a + t.risk, 0) * 1e4) / 1e4;
  if (termSum !== r.score.head) out.push(`score.terms sum to ${termSum}, head is ${r.score.head}`);
  if (r.score.terms.some((t, i, ts) => i > 0 && byteCompare(ts[i - 1]!.fn, t.fn) >= 0)) out.push("score.terms not sorted by fn");

  // Probes.
  for (let i = 1; i < r.probes.length; i++) {
    if (byteCompare(r.probes[i - 1]!.policy, r.probes[i]!.policy) > 0) out.push(`probes[${i}] is out of order`);
  }
  for (const p of r.probes) {
    const where = `probe ${p.policy}`;
    const cols = opts.columns[p.policy];
    if (!cols) {
      out.push(`${where}: no such policy with an experiment`);
      continue;
    }
    if (JSON.stringify(p.columns) !== JSON.stringify(cols)) out.push(`${where}: columns ${p.columns} != used_by order ${cols}`);
    if (!sameKeys(p.oneEdit, p.columns)) out.push(`${where}: oneEdit keys != columns`);
    p.matrix.forEach((row, i) => {
      if (!sameKeys(row.results, p.columns)) out.push(`${where}: matrix[${i}] result keys != columns`);
      if (i > 0) {
        const [fa, la] = splitSite(p.matrix[i - 1]!.site);
        const [fb, lb] = splitSite(row.site);
        if ((byteCompare(fa, fb) || la - lb) >= 0) out.push(`${where}: matrix[${i}] is out of site order`);
      }
    });
    const canonical = p.matrix.find((row) => row.site === p.canonicalSite);
    if (canonical && JSON.stringify(canonical.results) !== JSON.stringify(p.oneEdit)) {
      out.push(`${where}: oneEdit differs from the canonical site's matrix row`);
    }
    if (p.approximate !== p.matrix.length > 12) out.push(`${where}: approximate must be true exactly above 12 sites`);
    if (!p.approximate && minimalCover(p.matrix, p.columns) !== p.sitesNeeded) {
      out.push(`${where}: sitesNeeded ${p.sitesNeeded} != exact minimal cover ${minimalCover(p.matrix, p.columns)}`);
    }
    for (const c of p.columns) {
      const has = p.failures.some((f) => f.column === c);
      if ((p.oneEdit[c] === "FAIL") !== has) out.push(`${where}: failures for ${c} don't match oneEdit ${p.oneEdit[c]}`);
    }
    for (let i = 1; i < p.failures.length; i++) {
      const a = p.failures[i - 1]!, b = p.failures[i]!;
      const order = p.columns.indexOf(a.column) - p.columns.indexOf(b.column) || byteCompare(a.test, b.test);
      if (order > 0) out.push(`${where}: failures[${i}] is out of order`);
    }
    // A policy finding's site count is the probe's number of decision sites; drifted copies (DUP-002) are
    // edit sites the probe can't inject into, so DUP-002 findings add them.
    const drifted = r.findings.filter((f) => f.rule === "DUP-002" && f.subject === p.policy).length;
    for (const f of r.findings) {
      const want = f.rule === "DUP-002" ? p.matrix.length + drifted : p.matrix.length;
      if (f.subject === p.policy && f.cost && f.cost.sites !== want) {
        out.push(`${where}: finding ${f.rule} ${f.file}:${f.line} cost.sites ${f.cost.sites} != ${want} sites`);
      }
    }
  }

  for (let i = 1; i < r.notChecked.length; i++) {
    const a = r.notChecked[i - 1]!, b = r.notChecked[i]!;
    if ((byteCompare(a.site, b.site) || byteCompare(a.reason, b.reason)) > 0) out.push(`notChecked[${i}] is out of order`);
  }
  return out;
}
