import { describe, expect, it } from "vitest";
import {
  assertRelative,
  computeVerdict,
  decisionHash,
  exitCodeFor,
  finalizeReport,
  fingerprint,
  fingerprintAll,
  occurrenceOrdinals,
  onlyNew,
  sortFindings,
} from "../../src/report/assemble.js";
import { ConfigError } from "../../src/errors.js";
import type { Finding } from "../../src/types.js";
import { chg002, FP_API, FP_BATCH, GATE, partialB, reportA, reportB } from "./fixtures.js";

const fp = (c: string) => c.repeat(64);
const f = (severity: Finding["severity"], file: string, line: number, rule: string, fingerprint: string): Finding => ({
  rule, severity, file, line, message: "m", evidence: [], fingerprint,
});

describe("fingerprint", () => {
  it("is sha256 hex, deterministic, and separates its fields", () => {
    const a = fingerprint("CHG-002", "src/api.ts#apiDispatch", "!o.ready||o.hold", 0);
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(fingerprint("CHG-002", "src/api.ts#apiDispatch", "!o.ready||o.hold", 0)).toBe(a);
    expect(fingerprint("CHG-002", "src/api.ts#apiDispatch", "!o.ready||o.hold", 1)).not.toBe(a);
    expect(fingerprint("ab", "c", "x", 0)).not.toBe(fingerprint("a", "bc", "x", 0));
  });
  it("rejects bad ordinals", () => {
    expect(() => fingerprint("R", "s", "c", -1)).toThrow();
    expect(() => fingerprint("R", "s", "c", 1.5)).toThrow();
  });
  it("numbers identical matches within a symbol", () => {
    const m = (symbolPath: string, normCode = "x") => ({ rule: "R", symbolPath, normCode });
    expect(occurrenceOrdinals([m("a"), m("a"), m("b"), m("a"), m("a", "y")])).toEqual([0, 1, 0, 2, 0]);
    const [x, y] = fingerprintAll([m("a"), m("a")]);
    expect(x).not.toBe(y);
  });
});

describe("sorting", () => {
  it("orders severity → file → line → rule → fingerprint and is input-order independent", () => {
    const items = [
      f("high", "a.ts", 1, "DUP-001", fp("1")),
      f("blocker", "b.ts", 4, "CHG-002", fp("2")),
      f("blocker", "b.ts", 4, "CHG-002", fp("0")),
      f("blocker", "b.ts", 4, "AAA", fp("9")),
      f("blocker", "a.ts", 9, "CHG-002", fp("3")),
      f("info", "a.ts", 1, "X", fp("4")),
    ];
    const want = [`a.ts:9`, `b.ts:4 AAA`, `b.ts:4 CHG-002 0`, `b.ts:4 CHG-002 2`, `a.ts:1 DUP-001`, `a.ts:1 X`];
    const label = (x: Finding) =>
      x.file === "b.ts" && x.rule === "CHG-002" ? `${x.file}:${x.line} ${x.rule} ${x.fingerprint[0]}` : x.rule === "CHG-002" ? `${x.file}:${x.line}` : `${x.file}:${x.line} ${x.rule}`;
    expect(sortFindings(items).map(label)).toEqual(want);
    expect(sortFindings([...items].reverse()).map(label)).toEqual(want);
    expect(items[0]!.rule).toBe("DUP-001"); // input not mutated
  });
  it("finalizeReport numbers Patch B's findings api before batch", () => {
    expect(reportB().findings.map((x) => x.file)).toEqual(["src/api.ts", "src/batch.ts"]);
  });
});

describe("only_new", () => {
  const h = (c: string) => f("blocker", "a.ts", 1, "R", fp(c));
  it("subtracts base as a multiset", () => {
    expect(onlyNew([h("1"), h("1")], [h("1"), h("1"), h("1")])).toHaveLength(1);
    expect(onlyNew([h("1")], [h("1"), h("2")]).map((x) => x.fingerprint)).toEqual([fp("2")]);
    expect(onlyNew([h("1"), h("1"), h("1")], [h("1")])).toEqual([]);
    expect(onlyNew([], [h("1")])).toHaveLength(1);
  });
  it("compares rule too", () => {
    expect(onlyNew([{ rule: "Other", fingerprint: fp("1") }], [h("1")])).toHaveLength(1);
  });
  it("turns pre-existing blockers into PASS in finalizeReport", () => {
    const r = finalizeReport(partialB(), { gate: GATE, baseFindings: [{ rule: "CHG-002", fingerprint: FP_API }, { rule: "CHG-002", fingerprint: FP_BATCH }] });
    expect(r.findings).toEqual([]);
    expect(r.verdict).toBe("PASS");
    const off = finalizeReport(partialB(), { gate: { ...GATE, onlyNew: false }, baseFindings: [{ rule: "CHG-002", fingerprint: FP_API }] });
    expect(off.findings).toHaveLength(2);
  });
});

describe("verdict", () => {
  const score = { base: 0, head: 10, delta: 10, formula: "crap_dup_sites", coverage: "measured" as const };
  it("fails on the fail_on severity or higher; info never fails", () => {
    expect(computeVerdict([f("high", "a", 1, "R", fp("1"))], score, GATE)).toBe("PASS");
    expect(computeVerdict([f("high", "a", 1, "R", fp("1"))], score, { ...GATE, failOn: "high" })).toBe("FAIL");
    expect(computeVerdict([f("blocker", "a", 1, "R", fp("1"))], score, GATE)).toBe("FAIL");
    expect(computeVerdict([f("info", "a", 1, "R", fp("1"))], score, { ...GATE, failOn: "high" })).toBe("PASS");
  });
  it("fails when the score increase exceeds max_increase", () => {
    expect(computeVerdict([], score, { ...GATE, maxIncrease: 10 })).toBe("PASS");
    expect(computeVerdict([], score, { ...GATE, maxIncrease: 9 })).toBe("FAIL");
  });
  it("gives the demo verdicts", () => {
    expect(reportA().verdict).toBe("PASS");
    expect(reportB().verdict).toBe("FAIL");
  });
  it("rejects non-relative finding and evidence paths", () => {
    for (const bad of ["", "/abs/a.ts", "src\\a.ts", "C:/a.ts", "c:a.ts", "../a.ts", "src/../a.ts", "./a.ts", "src//a.ts", "src/"]) {
      expect(() => assertRelative(bad, "x"), bad).toThrow(/repo-relative/);
      const p = partialB();
      p.findings[0]!.file = bad;
      expect(() => finalizeReport(p, { gate: GATE }), bad).toThrow(/repo-relative/);
      const q = partialB();
      q.findings[0]!.evidence[0]!.loc!.file = bad;
      expect(() => finalizeReport(q, { gate: GATE }), bad).toThrow(/evidence file/);
    }
    for (const ok of ["a.ts", "src/orders/policy.ts", ".github/workflows/ci.yml", "src/a..b.ts"]) expect(() => assertRelative(ok, "x")).not.toThrow();
  });
  it("rejects absolute paths and missing fingerprints", () => {
    const p = partialB();
    p.findings[0]!.file = "/abs/src/api.ts";
    expect(() => finalizeReport(p, { gate: GATE })).toThrow(/repo-relative/);
    const q = partialB();
    q.findings[0]!.fingerprint = "";
    expect(() => finalizeReport(q, { gate: GATE })).toThrow(/fingerprint/);
  });
});

describe("decision hash", () => {
  it("ignores lines, evidence, snippets, tree hash and finding order", () => {
    const ref = reportB().decisionHash;
    const p = partialB();
    for (const x of p.findings) {
      x.line += 7;
      x.evidence = [{ kind: "note", message: "reformatted", snippet: "!o.ready ||\n  o.hold" }];
    }
    p.findings.reverse();
    p.input.treeHash = "f".repeat(40);
    p.probes[0]!.canonicalSite = "src/orders/policy.ts:9";
    expect(finalizeReport(p, { gate: GATE }).decisionHash).toBe(ref);
  });
  it("changes with verdict, score, severity or fingerprint", () => {
    const r = reportB();
    expect(decisionHash({ ...r, verdict: "PASS" })).not.toBe(r.decisionHash);
    expect(decisionHash({ ...r, score: { ...r.score, head: 37 } })).not.toBe(r.decisionHash);
    expect(decisionHash({ ...r, findings: [chg002("src/api.ts", "apiDispatch", fp("9")), r.findings[1]!] })).not.toBe(r.decisionHash);
    expect(decisionHash({ ...r, findings: r.findings.map((x) => ({ ...x, severity: "high" as const })) })).not.toBe(r.decisionHash);
    expect(reportA().decisionHash).not.toBe(r.decisionHash);
  });
  it("is the recomputed hash of the finished report", () => {
    const r = reportB();
    expect(decisionHash(r)).toBe(r.decisionHash);
  });
});

describe("exit codes", () => {
  it("maps PASS/FAIL/error to 0/1/2", () => {
    expect(exitCodeFor(reportA())).toBe(0);
    expect(exitCodeFor(reportB())).toBe(1);
    expect(exitCodeFor(new ConfigError("bad"))).toBe(2);
    expect(exitCodeFor(new Error("x"))).toBe(2);
    expect(exitCodeFor(undefined)).toBe(2);
  });
});

describe("decisionHash and score terms", () => {
  it("ignores the breakdown (terms are explanation, not decision)", () => {
    const r = reportB();
    expect(r.score.terms.length).toBe(2);
    expect(decisionHash({ ...r, score: { base: r.score.base, head: r.score.head, delta: r.score.delta, formula: r.score.formula } })).toBe(r.decisionHash);
  });
});
