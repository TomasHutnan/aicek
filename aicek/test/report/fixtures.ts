/** Hand-made reports for the demo's Patch A and Patch B (roadmap.md#demo-setup). */
import { finalizeReport, type GateOptions, type PartialReport } from "../../src/report/assemble.js";
import type { Finding, ProbeResult, Report } from "../../src/types.js";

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

export const partialA = (): PartialReport =>
  base("patch-a", { base: 0, head: 4, delta: 4, formula: "crap_dup_sites", coverage: "measured" as const }, structuredClone(probeA), []);

/** Findings deliberately out of order: finalizeReport must sort them. */
export const partialB = (): PartialReport =>
  base("patch-b", { base: 0, head: 36, delta: 36, formula: "crap_dup_sites", coverage: "measured" as const }, structuredClone(probeB), [
    chg002("src/batch.ts", "batchDispatch", FP_BATCH),
    chg002("src/api.ts", "apiDispatch", FP_API),
  ]);

export const reportA = (): Report => finalizeReport(partialA(), { gate: GATE });
export const reportB = (): Report => finalizeReport(partialB(), { gate: GATE });
