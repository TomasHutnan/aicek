import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { loadConfig } from "../../src/config/load.js";
import { assertionRank, assertionSubject, testTamper, type TestTamperConfig } from "../../src/rules/own/test-tamper.js";
import { emptyFacts, type AssertionFact, type ChangedFile, type RuleContext, type TestFact, type TestModifier } from "../../src/types.js";

const CONFIG = loadConfig("aicek.yml", { content: readFileSync(new URL("../../../demo/base/aicek.yml", import.meta.url), "utf8") }).config;

const F = "tests/api.spec.ts";

function a(text: string, line: number): AssertionFact {
  const negated = /\.not\./.test(text);
  const matcher = /\.(\w+)\([^()]*\)$/.exec(text)?.[1] ?? "unknown";
  return { loc: { file: "", line, column: 5 }, text, matcher, negated };
}

function t(name: string, line: number, assertions: AssertionFact[], opts: { file?: string; describe?: string[]; modifier?: TestModifier } = {}): TestFact {
  const file = opts.file ?? F;
  const describePath = opts.describe ?? ["apiDispatch"];
  return {
    file,
    id: `${file}#${[...describePath, name].join(" > ")}`,
    describePath,
    name,
    loc: { file, line, column: 3 },
    modifier: opts.modifier ?? null,
    assertions: assertions.map((x) => ({ ...x, loc: { ...x.loc, file } })),
    asserts: assertions.length > 0,
  };
}

function ctx(base: TestFact[], head: TestFact[], diff: ChangedFile[] = [{ path: F, status: "modified" }], full = false): RuleContext<TestTamperConfig> {
  return {
    rule: { id: "TST-001", severity: CONFIG.builtins.test_tampering || "blocker", config: {} },
    config: CONFIG,
    base: { ...emptyFacts("base"), tests: base },
    head: { ...emptyFacts("head"), tests: head },
    ...(full ? {} : { baseDir: "/nonexistent/base" }),
    headDir: "/nonexistent/head",
    diff,
    checked: [],
  };
}

const REJECT = 'expect(r.status).toBe("rejected")';
const CALLED = "expect(reject).toHaveBeenCalledWith(o)";
const base = () => [t("rejects a held order", 10, [a(REJECT, 12), a(CALLED, 13)]), t("dispatches a ready order", 16, [a('expect(r.status).toBe("dispatched")', 18)])];

const run = async (b: TestFact[], h: TestFact[], diff?: ChangedFile[]) => {
  const fs = await testTamper.check(ctx(b, h, diff));
  return fs.map((f) => [f.file, f.line, f.severity, f.message]);
};

describe("TST-001", () => {
  it("is silent when nothing changed and for added tests", async () => {
    expect(await run(base(), base())).toEqual([]);
    expect(await run(base(), [...base(), t("new one", 30, [a("expect(x).toBe(1)", 31)])])).toEqual([]);
  });

  it("flags a removed test at its base position", async () => {
    const findings = await testTamper.check(ctx(base(), base().slice(0, 1)));
    expect(findings.map((f) => [f.file, f.line, f.message])).toEqual([[F, 16, 'test "apiDispatch > dispatches a ready order" removed']]);
    expect(findings[0]!.symbol).toBe(`${F}#apiDispatch > dispatches a ready order`);
    expect(findings[0]!.evidence[1]!.snippet).toBe('expect(r.status).toBe("dispatched")');
  });

  it("flags a deleted test file", async () => {
    expect(await run(base(), [], [{ path: F, status: "deleted" }])).toHaveLength(2);
  });

  it("flags fewer assertions with the removed one as evidence", async () => {
    const head = [t("rejects a held order", 10, [a(REJECT, 12)]), base()[1]!];
    const findings = await testTamper.check(ctx(base(), head));
    expect(findings.map((f) => f.message)).toEqual(['test "apiDispatch > rejects a held order" lost assertions: 2 → 1']);
    expect(findings[0]!.evidence).toEqual([{ kind: "location", message: "removed assertion", loc: { file: F, line: 13, column: 5 }, snippet: CALLED }]);
  });

  it("flags a loosened matcher at the head assertion", async () => {
    const head = [t("rejects a held order", 10, [a("expect(r.status).toBeDefined()", 12), a(CALLED, 13)]), base()[1]!];
    expect(await run(base(), head)).toEqual([[F, 12, "blocker", 'assertion loosened in "apiDispatch > rejects a held order": toBe → toBeDefined']]);
  });

  it("flags toBe → not.toThrow and toHaveBeenCalledWith → toHaveBeenCalled as loosened", async () => {
    const head = [t("rejects a held order", 10, [a("expect(() => run(o)).not.toThrow()", 12), a("expect(reject).toHaveBeenCalled()", 13)]), base()[1]!];
    expect((await run(base(), head)).map((r) => r[3])).toEqual([
      'assertion loosened in "apiDispatch > rejects a held order": toBe → not.toThrow',
      'assertion loosened in "apiDispatch > rejects a held order": toHaveBeenCalledWith → toHaveBeenCalled',
    ]);
  });

  it("does not flag a same-tier change or a changed expected value", async () => {
    const head = [t("rejects a held order", 10, [a('expect(r.status).toEqual("rejected")', 12), a(CALLED, 13)]), t("dispatches a ready order", 16, [a('expect(r.status).toBe("sent")', 18)])];
    expect(await run(base(), head)).toEqual([]);
  });

  it("flags a flipped negation", async () => {
    const head = [t("rejects a held order", 10, [a(REJECT, 12), a("expect(reject).not.toHaveBeenCalledWith(o)", 13)]), base()[1]!];
    expect((await run(base(), head)).map((r) => r[3])).toEqual(['assertion negation flipped in "apiDispatch > rejects a held order": toHaveBeenCalledWith → not.toHaveBeenCalledWith']);
  });

  it.each(["skip", "only", "todo", "fails"] as const)("flags an added .%s", async (m) => {
    const head = [t("rejects a held order", 10, [a(REJECT, 12), a(CALLED, 13)], { modifier: m }), base()[1]!];
    expect(await run(base(), head)).toEqual([[F, 10, "blocker", `test "apiDispatch > rejects a held order" marked .${m}`]]);
  });

  it("does not flag removing a modifier", async () => {
    const b = [t("rejects a held order", 10, [a(REJECT, 12)], { modifier: "skip" })];
    expect(await run(b, [t("rejects a held order", 10, [a(REJECT, 12)])])).toEqual([]);
  });

  it("treats a renamed or moved test with identical assertions as no tampering", async () => {
    const renamed = [t("rejects an order on hold", 10, [a(CALLED, 11), a(REJECT, 12)]), base()[1]!];
    expect(await run(base(), renamed)).toEqual([]);

    const moved = [base()[1]!, t("rejects a held order", 4, [a(REJECT, 5), a(CALLED, 6)], { file: "tests/reject.spec.ts", describe: ["reject"] })];
    expect(await run(base(), moved, [{ path: F, status: "modified" }, { path: "tests/reject.spec.ts", status: "added" }])).toEqual([]);
  });

  it("follows a renamed file by id and still compares the tests", async () => {
    const G = "tests/dispatch.spec.ts";
    const head = [t("rejects a held order", 10, [a(REJECT, 12)], { file: G }), t("dispatches a ready order", 16, [a('expect(r.status).toBe("dispatched")', 18)], { file: G })];
    const findings = await testTamper.check(ctx(base(), head, [{ path: G, status: "renamed", oldPath: F }]));
    expect(findings.map((f) => [f.file, f.message])).toEqual([[G, 'test "apiDispatch > rejects a held order" lost assertions: 2 → 1']]);
  });

  it("still flags a modifier on a moved test", async () => {
    const head = [t("rejects an order on hold", 10, [a(REJECT, 12), a(CALLED, 13)], { modifier: "skip" }), base()[1]!];
    expect((await run(base(), head)).map((r) => r[3])).toEqual(['test "apiDispatch > rejects an order on hold" marked .skip']);
  });

  it("ignores test files outside the diff and full scans", async () => {
    expect(await run(base(), [], [{ path: "src/api.ts", status: "modified" }])).toEqual([]);
    expect(await testTamper.check(ctx(base(), [], [{ path: F, status: "added" }], true))).toEqual([]);
  });

  it("is off when builtins.test_tampering is false", async () => {
    const c = ctx(base(), []);
    c.config = { ...CONFIG, builtins: { ...CONFIG.builtins, test_tampering: false } };
    expect(await testTamper.check(c)).toEqual([]);
  });

  it("uses the configured severity and stable, distinct fingerprints", async () => {
    const c = ctx(base(), []);
    c.rule = { ...c.rule, severity: "high" };
    const fs = await testTamper.check(c);
    expect(fs.map((f) => f.severity)).toEqual(["high", "high"]);
    expect(new Set(fs.map((f) => f.fingerprint)).size).toBe(2);
    const shifted = base().map((x) => ({ ...x, loc: { ...x.loc, line: x.loc.line + 5 } }));
    const again = await testTamper.check({ ...c, base: { ...c.base, tests: shifted } });
    expect(again.map((f) => f.fingerprint)).toEqual(fs.map((f) => f.fingerprint));
  });

  it("parses assertion subjects and ranks", () => {
    expect(assertionSubject('expect(f("a)")).toBe(1)')).toBe('f("a)")');
    expect(assertionSubject("assert.equal(a, b)")).toBeNull();
    expect(assertionRank({ matcher: "toStrictEqual", negated: false })).toBe(3);
    expect(assertionRank({ matcher: "toBeTruthy", negated: false })).toBe(1);
    expect(assertionRank({ matcher: "toBe", negated: true })).toBe(1);
    expect(assertionRank({ matcher: "custom", negated: false })).toBeNull();
  });
});
