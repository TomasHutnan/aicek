import { describe, expect, it } from "vitest";
import {
  COVERAGE_INFO_RULE,
  CRAP_RULE,
  computeScore,
  crap,
  risk,
  roundScore,
  scoreDetail,
  scoreFindings,
  scoreFindingOptions,
  scoredFunctions,
  type ScoreInput,
} from "../../src/score/index.js";
import { parseLcov } from "../../src/score/lcov.js";
import { configSchema } from "../../src/config/schema.js";
import type { ChangedFile, FunctionFact } from "../../src/types.js";
import { baseFns, diffAB, fn, headA, headB, lcovA, lcovB, lcovBase } from "./fixtures.js";

describe("crap", () => {
  it.each([
    // comp, cov, CRAP
    [1, 100, 1],
    [1, 0, 2],
    [2, 100, 2],
    [3, 100, 3],
    [5, 0, 30],
    [5, 50, 5 * 5 * 0.125 + 5],
    [10, 0, 110],
    [10, 80, 100 * 0.008 + 10],
    [30, 100, 30],
    [31, 100, 31],
    [3, 150, 3], // clamped
    [3, -10, 12], // clamped
  ])("CRAP(comp %d, cov %d) = %d", (comp, cov, want) => {
    expect(crap(comp, cov)).toBeCloseTo(want, 10);
  });

  it("risk = CRAP × (1 + dup) × sites", () => {
    expect(risk(3, 1, 3)).toBe(18);
    expect(risk(2, 0, 1)).toBe(2);
    expect(risk(2, 0, 0)).toBe(2); // sites at least 1
  });

  it("roundScore drops float noise and −0", () => {
    expect(roundScore(0.1 + 0.2)).toBe(0.3);
    expect(Object.is(roundScore(-0), 0)).toBe(true);
  });
});

const input = (over: Partial<ScoreInput>): ScoreInput => ({
  baseFns,
  headFns: headA,
  diff: diffAB,
  mode: "diff",
  coverageBase: lcovBase,
  coverageHead: lcovA,
  dupSites: new Map(),
  ...over,
});

describe("coverage not measured (score.md)", () => {
  it("every function counts cov = 100 %: CRAP = complexity, no COV-001, even with no LCOV", () => {
    const d = scoreDetail({ ...input({ coverageHead: null }), coverageMeasured: false });
    expect(d.score.coverage).toBe("not-measured");
    expect(d.head.map((f) => [f.coverage, f.coverageSource, f.crap, f.crap === f.complexity])).toEqual([
      [100, "not-measured", 2, true],
      [100, "not-measured", 2, true],
    ]);
    expect(d.score.head).toBe(4);
    expect(scoreFindings(d.head, { max: 30, severity: "medium" })).toEqual([]);
  });

  it("ignores LCOV data that is passed in", () => {
    const d = scoreDetail({ ...input({ headFns: headB, coverageHead: lcovB }), coverageMeasured: false });
    expect(d.head.every((f) => f.coverage === 100 && f.crap === f.complexity)).toBe(true);
  });
});

describe("the demo numbers (score.md)", () => {
  it("Patch A: 0 → 4", () => {
    const d = scoreDetail(input({}));
    expect({ ...d.score, terms: undefined }).toEqual({ base: 0, head: 4, delta: 4, formula: "crap_dup_sites", coverage: "measured" });
    expect(d.head.map((f) => [f.id, f.complexity, f.coverage, f.crap, f.dup, f.sites, f.risk])).toEqual([
      ["src/api.ts#apiDispatch", 2, 100, 2, 0, 1, 2],
      ["src/batch.ts#batchDispatch", 2, 100, 2, 0, 1, 2],
    ]);
  });

  it("Patch B: 0 → 36", () => {
    const dupSites = new Map([["src/api.ts#apiDispatch", 3], ["src/batch.ts#batchDispatch", 3]]);
    const d = scoreDetail(input({ headFns: headB, coverageHead: lcovB, dupSites }));
    expect({ ...d.score, terms: undefined }).toEqual({ base: 0, head: 36, delta: 36, formula: "crap_dup_sites", coverage: "measured" });
    expect(d.head.map((f) => [f.crap, f.dup, f.sites, f.risk])).toEqual([[3, 1, 3, 18], [3, 1, 3, 18]]);
  });

  it("no CHG-005 and no COV-001 on either patch", () => {
    const opts = scoreFindingOptions(configSchema.parse({ version: 1, requires: "aicek 0.2.2", language: "typescript", source: ["src/**"], tests: ["tests/**"] }));
    expect(opts).toMatchObject({ max: 30, severity: "medium" });
    expect(scoreFindings(scoreDetail(input({})).head, opts)).toEqual([]);
    expect(scoreFindings(scoreDetail(input({ headFns: headB, coverageHead: lcovB })).head, opts)).toEqual([]);
  });
});

describe("scored functions", () => {
  const ids = (fs: FunctionFact[]) => fs.map((f) => f.id);

  it("diff mode: only added or changed functions; unchanged ones are skipped", () => {
    const changedPortal = headA.map((f) => (f.name === "portalDispatch" ? { ...f, bodyHash: "h-portal-2" } : f));
    const diff: ChangedFile[] = [...diffAB, { path: "src/portal.ts", status: "modified" }];
    const s = scoredFunctions({ baseFns, headFns: changedPortal, diff, mode: "diff" });
    expect(ids(s.head)).toEqual(["src/api.ts#apiDispatch", "src/batch.ts#batchDispatch", "src/portal.ts#portalDispatch"]);
    expect(ids(s.base)).toEqual(["src/portal.ts#portalDispatch"]);
  });

  it("a changed function counts on both sides; delta is the difference", () => {
    const head = baseFns.map((f) => (f.name === "portalDispatch" ? { ...f, complexity: 4, bodyHash: "h-portal-2" } : f));
    const s = computeScore(input({ headFns: head, diff: [{ path: "src/portal.ts", status: "modified" }], coverageHead: lcovBase }));
    expect({ ...s, terms: undefined }).toEqual({ base: 2, head: 4, delta: 2, formula: "crap_dup_sites", coverage: "measured" });
  });

  it("a function deleted at head counts on base only", () => {
    const head = baseFns.filter((f) => f.name !== "portalDispatch");
    const s = computeScore(input({ headFns: head, diff: [{ path: "src/portal.ts", status: "deleted" }], coverageHead: null }));
    expect({ ...s, terms: undefined }).toEqual({ base: 2, head: 0, delta: -2, formula: "crap_dup_sites", coverage: "measured" });
  });

  it("a function removed from a modified file counts on base only", () => {
    const head = baseFns.filter((f) => f.name !== "reject");
    const s = scoredFunctions({ baseFns, headFns: head, diff: [{ path: "src/orders/dispatch.ts", status: "modified" }], mode: "diff" });
    expect(ids(s.base)).toEqual(["src/orders/dispatch.ts#reject"]);
    expect(s.head).toEqual([]);
  });

  it("a function outside the diff is never scored, even if its bodyHash differs", () => {
    const head = baseFns.map((f) => ({ ...f, bodyHash: `${f.bodyHash}-x` }));
    expect(scoredFunctions({ baseFns, headFns: head, diff: [], mode: "diff" })).toEqual({ base: [], head: [] });
  });

  it("a pure rename scores nothing; a rename with an edit scores both sides", () => {
    const moved = (f: FunctionFact, bodyHash = f.bodyHash) => ({ ...fn("src/web.ts", f.name, f.span.startLine, f.span.endLine, f.complexity, bodyHash) });
    const portal = baseFns.find((f) => f.name === "portalDispatch")!;
    const rest = baseFns.filter((f) => f !== portal);
    const diff: ChangedFile[] = [{ path: "src/web.ts", status: "renamed", oldPath: "src/portal.ts" }];
    expect(scoredFunctions({ baseFns, headFns: [...rest, moved(portal)], diff, mode: "diff" })).toEqual({ base: [], head: [] });
    const s = scoredFunctions({ baseFns, headFns: [...rest, moved(portal, "edited")], diff, mode: "diff" });
    expect(ids(s.base)).toEqual(["src/portal.ts#portalDispatch"]);
    expect(ids(s.head)).toEqual(["src/web.ts#portalDispatch"]);
  });

  it("a deleted file and a rename onto its path don't collide", () => {
    const a = fn("src/a.ts", "f", 1, 3, 2, "h-a");
    const b = fn("src/b.ts", "f", 1, 3, 3, "h-b");
    const movedB = fn("src/a.ts", "f", 1, 3, 3, "h-b");
    const diff: ChangedFile[] = [
      { path: "src/a.ts", status: "renamed", oldPath: "src/b.ts" },
      { path: "src/a.ts", status: "deleted" },
    ];
    const s = scoredFunctions({ baseFns: [a, b], headFns: [movedB], diff, mode: "diff" });
    // b.ts#f moved unchanged → not scored; the deleted a.ts#f is scored on base only.
    expect(s.base).toEqual([a]);
    expect(s.head).toEqual([]);
  });

  it("full scan: every head function, base 0", () => {
    for (const mode of ["at", "tree"] as const) {
      const d = scoreDetail(input({ mode, baseFns: [], diff: [], coverageBase: null }));
      expect(d.base).toEqual([]);
      expect(d.head).toHaveLength(headA.length);
      // canDispatch 2 + dispatch 1 + reject 1 + portal 2 + api 2 + batch 2
      expect({ ...d.score, terms: undefined }).toEqual({ base: 0, head: 10, delta: 10, formula: "crap_dup_sites", coverage: "measured" });
    }
  });

  it("base dup sites apply to base functions only", () => {
    const head = baseFns.map((f) => (f.name === "portalDispatch" ? { ...f, bodyHash: "h-portal-2" } : f));
    const s = computeScore(input({
      headFns: head,
      diff: [{ path: "src/portal.ts", status: "modified" }],
      coverageHead: lcovBase,
      dupSitesBase: new Map([["src/portal.ts#portalDispatch", 2]]),
    }));
    expect({ ...s, terms: undefined }).toEqual({ base: 8, head: 2, delta: -6, formula: "crap_dup_sites", coverage: "measured" });
  });
});

describe("determinism", () => {
  it("input order does not change the score or the per-function order", () => {
    const dupSites = new Map([["src/batch.ts#batchDispatch", 3], ["src/api.ts#apiDispatch", 3]]);
    const a = scoreDetail(input({ headFns: headB, coverageHead: lcovB, dupSites }));
    const b = scoreDetail(input({ headFns: [...headB].reverse(), baseFns: [...baseFns].reverse(), diff: [...diffAB].reverse(), coverageHead: lcovB, dupSites }));
    expect(JSON.stringify(b)).toBe(JSON.stringify(a));
  });

  it("fractional coverage gives a rounded, repeatable score", () => {
    const lcov = parseLcov("SF:src/api.ts\nDA:5,1\nDA:6,0\nDA:7,0\nend_of_record\n", ["/x"]).data;
    const s1 = computeScore(input({ headFns: headB, coverageHead: lcov }));
    const s2 = computeScore(input({ headFns: headB, coverageHead: lcov }));
    expect(s1).toEqual(s2);
    // api: 9 × (2/3)³ + 3 = 5.6667; batch has no LCOV record → 0 % → 12
    expect(s1.head).toBe(roundScore(9 * (2 / 3) ** 3 + 3 + 12));
  });
});

describe("scoreFindings", () => {
  const opts = { max: 30, severity: "medium" as const, coverageNotes: ["coverage command exited with code 1: coverage counts as 0 %"] };

  it("CHG-005 for CRAP over the limit, at the function's AST line, fingerprint without the line", () => {
    const big = fn("src/api.ts", "apiDispatch", 4, 20, 6);
    const moved = fn("src/api.ts", "apiDispatch", 40, 56, 6);
    const [f] = scoreFindings(scoreDetail(input({ headFns: [...baseFns, big], coverageHead: parseLcov("SF:src/api.ts\nDA:5,0\nend_of_record\n", ["/x"]).data })).head, opts);
    expect(f).toMatchObject({ rule: CRAP_RULE, severity: "medium", file: "src/api.ts", line: 4, symbol: "src/api.ts#apiDispatch" });
    expect(f!.message).toBe("CRAP 42 is over the limit 30");
    const [g] = scoreFindings(scoreDetail(input({ headFns: [...baseFns, moved], coverageHead: parseLcov("SF:src/api.ts\nDA:41,0\nend_of_record\n", ["/x"]).data })).head, opts);
    expect(g!.line).toBe(40);
    expect(g!.fingerprint).toBe(f!.fingerprint);
  });

  it("CRAP equal to the limit does not fire", () => {
    const at = fn("src/api.ts", "apiDispatch", 4, 7, 5); // 5² + 5 = 30 at 0 %
    const lcov = parseLcov("SF:src/api.ts\nDA:5,0\nend_of_record\n", ["/x"]).data;
    expect(scoreFindings(scoreDetail(input({ headFns: [...baseFns, at], coverageHead: lcov })).head, opts)).toEqual([]);
  });

  it("decides on the rounded CRAP that the message shows", () => {
    const base = scoreDetail(input({})).head[0]!;
    expect(scoreFindings([{ ...base, crap: 30.00004 }], opts)).toEqual([]);
    const [f] = scoreFindings([{ ...base, crap: 30.00006 }], opts);
    expect(f!.message).toBe("CRAP 30.0001 is over the limit 30");
  });

  it("COV-001 INFO per scored function without coverage, with the run notes as evidence", () => {
    const fs = scoreFindings(scoreDetail(input({ coverageHead: null })).head, opts);
    expect(fs.map((f) => [f.rule, f.severity, f.symbol])).toEqual([
      [COVERAGE_INFO_RULE, "info", "src/api.ts#apiDispatch"],
      [COVERAGE_INFO_RULE, "info", "src/batch.ts#batchDispatch"],
    ]);
    expect(fs[0]!.message).toBe("no coverage for this function (no coverage data): counted as 0 %");
    expect(fs[0]!.evidence).toEqual([{ kind: "note", message: opts.coverageNotes[0] }]);
    // Without coverage, comp 2 at 0 %: CRAP 6, risk 6 per handler.
    expect(computeScore(input({ coverageHead: null })).head).toBe(12);
  });
});

describe("score terms (the per-function breakdown)", () => {
  const sumOf = (ts: { risk: number }[]): number => roundScore(ts.reduce((a, t) => a + t.risk, 0));

  it("patch B: two terms with the policy name, summing to head", () => {
    const s = computeScore(input({ headFns: headB, coverageHead: lcovB, dupSites: new Map([[headB[4]!.id, 3], [headB[5]!.id, 3]]), dupPolicies: new Map([[headB[4]!.id, "canDispatch"], [headB[5]!.id, "canDispatch"]]) }));
    expect(s.terms).toEqual([
      { fn: "src/api.ts#apiDispatch", file: "src/api.ts", line: 4, symbol: "apiDispatch", complexity: 3, coverage: 100, crap: 3, dup: 1, copies: "canDispatch", sites: 3, risk: 18 },
      { fn: "src/batch.ts#batchDispatch", file: "src/batch.ts", line: 4, symbol: "batchDispatch", complexity: 3, coverage: 100, crap: 3, dup: 1, copies: "canDispatch", sites: 3, risk: 18 },
    ]);
    expect(sumOf(s.terms)).toBe(s.head);
  });

  it("patch A and an empty diff: terms sum to head (4 = 2 + 2, 0)", () => {
    const a = computeScore(input({}));
    expect(a.terms.map((t) => t.risk)).toEqual([2, 2]);
    expect(a.terms.every((t) => t.copies === undefined && t.dup === 0)).toBe(true);
    expect(sumOf(a.terms)).toBe(a.head);
    const none = computeScore(input({ headFns: baseFns }));
    expect(none.terms).toEqual([]);
    expect(none.head).toBe(0);
  });

  it("rounds every number to 4 decimals and head is the sum of the rounded risks", () => {
    // 3 functions of complexity 5 at 33.333 % coverage: CRAP has many decimals.
    const fns = [fn("src/z.ts", "z", 1, 9, 5), fn("src/a.ts", "a", 1, 9, 5), fn("src/m.ts", "m", 1, 9, 5)];
    const lcov = parseLcov(["src/z.ts", "src/a.ts", "src/m.ts"].map((f) => `SF:${f}\nDA:1,1\nDA:2,0\nDA:3,0\nend_of_record`).join("\n"), ["/x"]).data;
    const s = computeScore(input({ baseFns: [], headFns: fns, diff: fns.map((f) => ({ path: f.file, status: "added" as const })), coverageBase: null, coverageHead: lcov }));
    for (const t of s.terms) {
      for (const v of [t.crap, t.risk, t.coverage!]) expect(v).toBe(roundScore(v));
      expect(String(t.crap).split(".")[1]?.length ?? 0).toBeLessThanOrEqual(4);
    }
    expect(sumOf(s.terms)).toBe(s.head);
    expect(s.terms.map((t) => t.fn)).toEqual(["src/a.ts#a", "src/m.ts#m", "src/z.ts#z"]);   // sorted by id
  });

  it("coverage not measured: coverage is null, CRAP = complexity", () => {
    const s = computeScore({ ...input({ headFns: headB, coverageHead: null }), coverageMeasured: false });
    expect(s.coverage).toBe("not-measured");
    expect(s.terms.map((t) => [t.coverage, t.crap])).toEqual([[null, 3], [null, 3]]);
  });

  it("is deterministic and leaves the decision hash alone", () => {
    const i = input({ headFns: headB, coverageHead: lcovB });
    expect(JSON.stringify(computeScore(i))).toBe(JSON.stringify(computeScore(i)));
  });
});
