import { readFileSync } from "node:fs";
import { afterAll, describe, expect, it } from "vitest";
import { configSchema } from "../../src/config/schema.js";
import { loadConfig } from "../../src/config/load.js";
import { planRules } from "../../src/engine.js";
import { diffCoverage, formatLines } from "../../src/rules/own/diff-coverage.js";
import { emptyTest } from "../../src/rules/own/empty-test.js";
import { parseLcov } from "../../src/score/lcov.js";
import { parseHunks, unquoteC } from "../../src/source/git.js";
import { emptyFacts, type ChangedFile, type Facts, type FunctionFact, type RuleContext } from "../../src/types.js";
import { cleanupTemps, factsFor } from "./helpers.js";

afterAll(cleanupTemps);

const CONFIG = loadConfig("aicek.yml", { content: readFileSync(new URL("../../../demo/base/aicek.yml", import.meta.url), "utf8") }).config;

const T = "tests/a.spec.ts";
const spec = (body: string): Record<string, string> => ({ [T]: `import { it, test, describe, expect } from "vitest";\n${body}\n` });

function ctx<C>(rule: { id: string; severity: "medium" | "low" }, over: Partial<RuleContext<C>> & { base: Facts; head: Facts }): RuleContext<C> {
  return {
    rule: { ...rule, config: {} as C },
    config: CONFIG,
    baseDir: "/nonexistent/base",
    headDir: "/nonexistent/head",
    diff: [{ path: T, status: "modified" }],
    checked: [],
    ...over,
  };
}

async function empty(base: Record<string, string>, head: Record<string, string>, config = CONFIG, diff?: ChangedFile[]) {
  const b = factsFor(base).facts;
  const h = factsFor(head).facts;
  const c = ctx<object>({ id: "TST-006", severity: "medium" }, { base: b, head: h, config, ...(diff ? { diff } : {}) });
  return emptyTest.check(c as never);
}

describe("TST-006 empty tests", () => {
  const withExpect = spec(`it("works", () => { expect(1).toBe(1); });`);

  it("flags an added test without assertions, with title and AST line", async () => {
    const head = spec(`it("works", () => { expect(1).toBe(1); });\ndescribe("api", () => {\n  it("does nothing", () => { const x = 1; });\n});`);
    const f = await empty(withExpect, head);
    expect(f.map((x) => [x.rule, x.severity, x.line, x.message])).toEqual([["TST-006", "medium", 4, 'test "api > does nothing" makes no assertion']]);
  });

  it("finds a helper at its shallowest depth", async () => {
    const head = spec(`
const h3 = () => { expect(1).toBe(1); };
const h2 = () => h3();
const h1 = () => h2();
it("t", () => { h1(); h2(); });`);
    expect(await empty(withExpect, head)).toEqual([]);
  });

  it("flags .each tests", async () => {
    const f = await empty(withExpect, spec(`it("works", () => { expect(1).toBe(1); });\nit.each([1, 2])("n %i", (n) => { void n; });`));
    expect(f.map((x) => x.message)).toEqual(['test "n %i" makes no assertion']);
  });

  it("accepts assertions through local helpers, <= 2 hops, but not 3", async () => {
    const head = spec(`
const check = (n: number) => { expect(n).toBe(1); };
function wrap(n: number) { check(n); }
const wrap2 = (n: number) => wrap(n);
const wrap3 = (n: number) => wrap2(n);
it("direct helper", () => { check(1); });
it("two hops", () => { wrap(1); });
it("three hops", () => { wrap3(1); });
it("recursion", () => { rec(); });
function rec(): void { rec(); }`);
    const f = await empty(withExpect, head);
    expect(f.map((x) => x.message)).toEqual(['test "three hops" makes no assertion', 'test "recursion" makes no assertion']);
  });

  it("accepts snapshots, assert*, should, supertest and t.is style, expect.assertions", async () => {
    const head = spec(`
declare const assert: any, assertOk: any, req: any, t: any, x: any;
it("snap", () => { expect({}).toMatchSnapshot(); });
it("assert", () => { assert.equal(1, 1); });
it("assertOk", () => { assertOk(true); });
it("should", () => { x.should.equal(1); });
it("supertest", async () => { await req.get("/").expect(200); });
it("ava", () => { t.is(1, 1); });
it("assertions", () => { expect.assertions(1); });`);
    expect(await empty(withExpect, head)).toEqual([]);
  });

  it("leaves skip and todo to TST-001", async () => {
    const f = await empty(withExpect, spec(`it("works", () => { expect(1).toBe(1); });\nit.todo("later");\nit.skip("s", () => {});`));
    expect(f).toEqual([]);
  });

  it("flags a changed test whose helper lost its assertion, not one already empty or TST-001's", async () => {
    const base = spec(`const chk = () => { expect(1).toBe(1); };\nit("viaHelper", () => { chk(); });\nit("already", () => {});\nit("direct", () => { expect(1).toBe(1); });`);
    const head = spec(`const chk = () => {};\nit("viaHelper", () => { chk(); });\nit("already", () => {});\nit("direct", () => {});`);
    const f = await empty(base, head);
    expect(f.map((x) => x.message)).toEqual(['test "viaHelper" makes no assertion']);
  });

  it("ignores tests in files outside the diff, and is switched off by builtins.empty_tests: false", async () => {
    const head = spec(`it("empty", () => {});`);
    expect(await empty(withExpect, head, CONFIG, [])).toEqual([]);
    const off = configSchema.parse({ ...configRaw(), builtins: { empty_tests: false } });
    expect(await empty(withExpect, head, off)).toEqual([]);
    expect(planRules(off, { mode: "diff", gateSev: null, gate: {} as never }).map((p) => p.source)).not.toContain("builtins.empty_tests");
    expect(planRules(CONFIG, { mode: "diff", gateSev: null, gate: {} as never }).map((p) => p.source)).toEqual(
      expect.arrayContaining(["builtins.empty_tests", "builtins.diff_coverage"]),
    );
  });

  it("is deterministic and diff-only", async () => {
    const head = spec(`it("a", () => {});\nit("b", () => {});`);
    const a = await empty(withExpect, head);
    expect(JSON.stringify(await empty(withExpect, head))).toBe(JSON.stringify(a));
    const full = ctx<object>({ id: "TST-006", severity: "medium" }, { base: emptyFacts(), head: factsFor(head).facts });
    delete (full as { baseDir?: string }).baseDir;
    expect(await emptyTest.check(full as never)).toEqual([]);
  });
});

function configRaw(): Record<string, unknown> {
  return { version: 1, requires: "aicek 0.2.0", language: "typescript", source: ["src/**/*.ts"], tests: ["tests/**/*.ts"] };
}

describe("TST-005 diff coverage", () => {
  const S = "src/api.ts";
  const fn = (name: string, start: number, end: number): FunctionFact => ({
    id: `${S}#${name}`, name, file: S, loc: { file: S, line: start, column: 1 }, span: { file: S, startLine: start, endLine: end },
    exported: true, params: [], complexity: 1, bodyHash: name,
  });
  const facts: Facts = { ...emptyFacts(), functions: [fn("apiDispatch", 3, 12), fn("other", 14, 20)] };
  const lcov = (da: string, file = S) => parseLcov(`SF:${file}\n${da}\nend_of_record\n`, ["/r"]).data;
  const DA = [1, 2, 3, 4, 5, 6, 7, 9, 10, 15, 16, 17].map((l) => `DA:${l},${[5, 6, 7, 16].includes(l) ? 0 : 1}`).join("\n");

  const run = (over: { coverage?: ReturnType<typeof lcov> | null; diff?: ChangedFile[]; config?: typeof CONFIG }) =>
    diffCoverage.check(
      ctx<object>({ id: "TST-005", severity: "low" }, {
        base: emptyFacts(),
        head: facts,
        diff: over.diff ?? [{ path: S, status: "modified", addedLines: [[4, 7], [15, 16]] }],
        ...(over.coverage !== null ? { coverage: over.coverage ?? lcov(DA) } : {}),
        ...(over.config ? { config: over.config } : {}),
      }) as never,
    );

  it("groups uncovered changed lines by function, first line, merged ranges", async () => {
    const f = await run({});
    expect(f.map((x) => [x.rule, x.severity, x.file, x.line, x.symbol, x.message])).toEqual([
      [ "TST-005", "low", S, 5, `${S}#apiDispatch`, "3 changed lines in apiDispatch never run by a test (lines 5–7)"],
      [ "TST-005", "low", S, 16, `${S}#other`, "1 changed line in other never run by a test (line 16)"],
    ]);
  });

  it("ignores covered, non-instrumented and unchanged lines", async () => {
    const f = await run({ diff: [{ path: S, status: "modified", addedLines: [[8, 8], [9, 10], [4, 4], [1, 2]] }] });
    expect(f).toEqual([]);
  });

  it("groups top-level code per file", async () => {
    const f = await run({ coverage: lcov("DA:1,0\nDA:2,0\nDA:30,0"), diff: [{ path: S, status: "added", addedLines: [[1, 2], [30, 30]] }] });
    expect(f.map((x) => x.message)).toEqual(["3 changed lines in the top level never run by a test (lines 1–2, 30)"]);
  });

  it("does nothing without coverage, for files missing from LCOV, tests, or when switched off", async () => {
    expect(await run({ coverage: null })).toEqual([]);
    expect(await run({ coverage: lcov(DA, "src/other.ts") })).toEqual([]);
    expect(await run({ diff: [{ path: T, status: "modified", addedLines: [[1, 9]] }], coverage: lcov("DA:1,0", T) })).toEqual([]);
    const off = configSchema.parse({ ...configRaw(), builtins: { diff_coverage: false } });
    expect(await run({ config: off })).toEqual([]);
  });

  it("is deterministic", async () => {
    expect(JSON.stringify(await run({}))).toBe(JSON.stringify(await run({})));
  });

  it("formats ranges", () => {
    expect(formatLines([1, 2, 3, 5, 7, 8])).toBe("1–3, 5, 7–8");
  });
});

describe("git hunks", () => {
  it("does not take an added `++ x` line for a file header, handles CRLF and quoted names", () => {
    const out = [
      "diff --git a/a.ts b/a.ts", "--- a/a.ts", "+++ b/a.ts",
      "@@ -1,2 +1,2 @@", " keep", "+++ counter", "-old", "@@ -9 +10 @@", "-w", "+z",
      'diff --git "a/a\\"b.ts" "b/a\\"b.ts"', '--- "a/a\\"b.ts"', '+++ "b/a\\"b.ts"', "@@ -0,0 +1 @@", "+x",
      "+++ b/c.ts\r", "@@ -0,0 +1 @@", "+y",
    ].join("\n");
    expect([...parseHunks(out)]).toEqual([["a.ts", [[1, 2], [10, 10]]], ['a"b.ts', [[1, 1]]], ["c.ts", [[1, 1]]]]);
  });

  it("parses head-side ranges from -U0 output", () => {
    const out = [
      "diff --git a/src/a.ts b/src/a.ts", "--- a/src/a.ts", "+++ b/src/a.ts",
      "@@ -3,0 +4,2 @@ fn", "+a", "+b", "@@ -10 +12 @@", "-c", "+d", "@@ -20,2 +21,0 @@", "-e", "-f",
      "diff --git a/old b/old", "--- a/old", "+++ /dev/null", "@@ -1,3 +0,0 @@", "-1", "-2", "-3",
      "diff --git a/n.ts b/n.ts", "--- /dev/null", "+++ b/n.ts\t", "@@ -0,0 +1,5 @@", "+1", "+2", "+3", "+4", "+5",
    ].join("\n");
    expect([...parseHunks(out)]).toEqual([["src/a.ts", [[4, 5], [12, 12]]], ["n.ts", [[1, 5]]]]);
  });
});

describe("unquoteC", () => {
  it("keeps non-BMP characters next to escapes", () => {
    expect(unquoteC('"b/a\\tb😀.ts"')).toBe("b/a\tb😀.ts");
    expect(unquoteC('"b/\\303\\251.ts"')).toBe("b/é.ts");
    expect(unquoteC('"b/a\\"b.ts"')).toBe('b/a"b.ts');
  });
});
