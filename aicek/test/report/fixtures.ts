/** Hand-made reports for the demo's Patch A and Patch B (roadmap.md#demo-setup). */
import { finalizeReport, type GateOptions, type PartialReport } from "../../src/report/assemble.js";
import type { Finding, ProbeResult, Report, ScoreTerm } from "../../src/types.js";

export const GATE: GateOptions = { failOn: "blocker", maxIncrease: null, onlyNew: true };
export const FP_API = "7c1e" + "a".repeat(60);
export const FP_BATCH = "41ad" + "b".repeat(60);
export const REPORT_SHA = "9c2e" + "0".repeat(60);

function base(head: string, score: PartialReport["score"], probe: ProbeResult, findings: Finding[]): PartialReport {
  return {
    tool: { name: "aicek", version: "0.1.0", deps: { typescript: "6.0.2", vitest: "5.1.2" } },
    config: { path: "aicek.yml", hash: "a3f9" + "1".repeat(60) },
    input: { mode: "diff", base: "main", head, treeHash: "e".repeat(40) },
    coverage: { base: { lcovHash: null }, head: { lcovHash: "c".repeat(64) } },
    score,
    findings,
    probes: [probe],
    notChecked: [],
  };
}

const probeCommon = {
  policy: "canDispatch",
  canonicalSite: "src/orders/policy.ts:3",
  columns: ["Portal", "API", "Batch"],
  approximate: false,
};

export const probeA: ProbeResult = {
  ...probeCommon,
  oneEdit: { Portal: "PASS", API: "PASS", Batch: "PASS" },
  matrix: [
    {
      site: "src/orders/policy.ts:3",
      direction: "allow",
      injected: "(o.ready && !o.hold) && ((o).shippingLabel != null)",
      results: { Portal: "PASS", API: "PASS", Batch: "PASS" },
    },
  ],
  sitesNeeded: 1,
  failures: [],
};

export const probeB: ProbeResult = {
  ...probeCommon,
  oneEdit: { Portal: "PASS", API: "FAIL", Batch: "FAIL" },
  matrix: [
    { site: "src/api.ts:5", direction: "reject", injected: "(!o.ready || o.hold) || !((o).shippingLabel != null)", results: { Portal: "FAIL", API: "PASS", Batch: "FAIL" } },
    { site: "src/batch.ts:5", direction: "reject", injected: "(!o.ready || o.hold) || !((o).shippingLabel != null)", results: { Portal: "FAIL", API: "FAIL", Batch: "PASS" } },
    { site: "src/orders/policy.ts:3", direction: "allow", injected: "(o.ready && !o.hold) && ((o).shippingLabel != null)", results: { Portal: "PASS", API: "FAIL", Batch: "FAIL" } },
  ],
  sitesNeeded: 3,
  failures: [
    {
      column: "API",
      test: "tests/requirements/label.req.ts#API > rejects an order without a label",
      input: "an order without a label",
      expected: "reject",
      actual: "accepted",
    },
  ],
};

export function chg002(file: string, symbol: string, fp: string): Finding {
  return {
    rule: "CHG-002",
    subject: "canDispatch",
    severity: "blocker",
    file,
    line: 4,
    symbol: `${file}#${symbol}`,
    message: "handler does not use the shared canDispatch",
    evidence: [
      {
        kind: "equivalence",
        message: `inline \`!o.ready || o.hold\` (${file}:5) ≡ ¬canDispatch (src/orders/policy.ts:3)`,
        loc: { file, line: 5, column: 7 },
        snippet: "!o.ready || o.hold",
      },
    ],
    cost: { sites: 3 },
    fix: "if (!canDispatch(o)) return reject(o);",
    fingerprint: fp,
  };
}

/** A scored handler with 100 % coverage and complexity `c` (CRAP = c). */
function term(file: string, name: string, line: number, c: number, dup: 0 | 1, sites: number): ScoreTerm {
  return { fn: `src/${file}.ts#${name}`, file: `src/${file}.ts`, line, symbol: name, complexity: c, coverage: 100, crap: c, dup, ...(dup === 1 ? { copies: "canDispatch" } : {}), sites, risk: c * (1 + dup) * sites };
}

export const partialA = (): PartialReport =>
  base("patch-a", { base: 0, head: 4, delta: 4, formula: "crap_dup_sites", coverage: "measured" as const, terms: [term("api", "apiDispatch", 5, 2, 0, 1), term("batch", "batchDispatch", 5, 2, 0, 1)] }, structuredClone(probeA), []);

/** Findings deliberately out of order: finalizeReport must sort them. */
export const partialB = (): PartialReport =>
  base("patch-b", { base: 0, head: 36, delta: 36, formula: "crap_dup_sites", coverage: "measured" as const, terms: [term("api", "apiDispatch", 4, 3, 1, 3), term("batch", "batchDispatch", 4, 3, 1, 3)] }, structuredClone(probeB), [
    chg002("src/batch.ts", "batchDispatch", FP_BATCH),
    chg002("src/api.ts", "apiDispatch", FP_API),
  ]);

export const reportA = (): Report => finalizeReport(partialA(), { gate: GATE });
export const reportB = (): Report => finalizeReport(partialB(), { gate: GATE });

/** Report B with its score replaced by `copies` copying handlers (risk 18 − i) and `plain` copy-free functions (risk 1). */
export function reportWithTerms(copies: number, plain: number, hostile = false): Report {
  const mk = (fnId: string, name: string, dup: 0 | 1, risk: number): ScoreTerm => ({
    fn: fnId, file: fnId.split("#")[0]!, line: 7, symbol: name, complexity: 3, coverage: 100, crap: dup ? 3 : 1, dup,
    ...(dup ? { copies: hostile ? "p\x1b[31mol" : "canDispatch" } : {}), sites: dup ? 3 : 1, risk,
  });
  const pad = (i: number): string => String(i).padStart(3, "0");
  const terms = [
    ...Array.from({ length: copies }, (_, i) => mk(`src/c${pad(i)}.ts#${hostile ? "ev\x1b[2Jil" : `copy${i}`}`, hostile ? "ev\x1b[2Jil" : `copy${i}`, 1, 18 - i)),
    ...Array.from({ length: plain }, (_, i) => mk(`src/p${pad(i)}.ts#plain${i}`, `plain${i}`, 0, 1)),
  ].sort((a, b) => (a.fn < b.fn ? -1 : 1));
  const head = Math.round(terms.reduce((a, t) => a + t.risk, 0) * 1e4) / 1e4;
  const p = partialB();
  return finalizeReport({ ...p, score: { ...p.score, base: 0, head, delta: head, terms } }, { gate: GATE });
}
