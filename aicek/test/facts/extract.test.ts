import { describe, expect, it } from "vitest";
import { extractFacts } from "../../src/facts/extract.js";
import type { Facts, Loc } from "../../src/types.js";
import { byteCompare } from "../../src/util/sort.js";
import { factsOf, fixtureDir, listFiles } from "./helpers.js";

const fn = (f: Facts, id: string) => {
  const x = f.functions.find((g) => g.id === id);
  if (!x) throw new Error(`no function ${id}`);
  return x;
};

describe("complexity (McCabe)", () => {
  it("matches the demo numbers", () => {
    expect(fn(factsOf("demo-a"), "src/api.ts#apiDispatch").complexity).toBe(2);
    expect(fn(factsOf("demo-a"), "src/batch.ts#batchDispatch").complexity).toBe(2);
    expect(fn(factsOf("demo-b"), "src/api.ts#apiDispatch").complexity).toBe(3);
    expect(fn(factsOf("demo-b"), "src/batch.ts#batchDispatch").complexity).toBe(3);
    expect(fn(factsOf("demo-b"), "src/orders/policy.ts#canDispatch").complexity).toBe(2);
  });

  it("counts loops, cases (not default), catch and ??", () => {
    expect(fn(factsOf("conds"), "src/sites.ts#branches").complexity).toBe(6);
  });

  it("counts anonymous callbacks towards the enclosing function", () => {
    // 1 + && in the filter callback + while + && + ternary + && in the object + ternary
    expect(fn(factsOf("conds"), "src/sites.ts#contexts").complexity).toBe(7);
  });
});

describe("functions", () => {
  it("names, locates and flags exports", () => {
    const f = fn(factsOf("demo-b"), "src/orders/policy.ts#canDispatch");
    expect(f).toMatchObject({
      name: "canDispatch",
      file: "src/orders/policy.ts",
      loc: { file: "src/orders/policy.ts", line: 3, column: 17 },
      span: { file: "src/orders/policy.ts", startLine: 3, endLine: 3 },
      exported: true,
      params: ["o"],
    });
    expect(f.bodyHash).toMatch(/^[0-9a-f]{64}$/);
    expect(fn(factsOf("conds"), "src/policy.ts#isReadyStatus").params).toEqual(["order"]);
    expect(fn(factsOf("conds"), "src/policy.ts#canDispatchDestructured").params).toEqual(["{…}"]);
  });

  it("gives identical bodies the same hash and different bodies different hashes", () => {
    const b = factsOf("demo-b");
    expect(fn(b, "src/api.ts#apiDispatch").bodyHash).toBe(fn(b, "src/batch.ts#batchDispatch").bodyHash);
    expect(fn(b, "src/api.ts#apiDispatch").bodyHash).not.toBe(fn(b, "src/portal.ts#portalDispatch").bodyHash);
    expect(fn(b, "src/orders/dispatch.ts#dispatch").bodyHash).not.toBe(fn(b, "src/orders/dispatch.ts#reject").bodyHash);
  });

  it("keeps bodyHash and normalised conditions stable under reformat and local renames", () => {
    const [x, y] = [factsOf("hash-a"), factsOf("hash-b")];
    expect(x.functions.map((f) => [f.id, f.bodyHash, f.complexity])).toEqual(
      y.functions.map((f) => [f.id, f.bodyHash, f.complexity]),
    );
    expect(x.conditions.map((c) => [c.context, c.normalized])).toEqual(y.conditions.map((c) => [c.context, c.normalized]));
    expect(new Set(x.functions.map((f) => f.bodyHash)).size).toBe(3);
  });
});

describe("calls and imports", () => {
  it("resolves callees to FunctionFact ids across files", () => {
    const calls = factsOf("demo-a").calls.filter((c) => c.from === "src/api.ts#apiDispatch");
    expect(calls.map((c) => [c.callee, c.resolved, c.loc.line])).toEqual([
      ["src/orders/policy.ts#canDispatch", true, 6],
      ["src/orders/dispatch.ts#reject", true, 6],
      ["src/orders/dispatch.ts#dispatch", true, 7],
    ]);
  });

  it("keeps unresolved callees as written, top-level calls from <module>", () => {
    const c = factsOf("demo-b").calls.find((x) => x.callee === "describe");
    expect(c).toMatchObject({ from: "tests/api.spec.ts#<module>", resolved: false });
  });

  it("records imports with resolution and type-only flags", () => {
    const imports = factsOf("demo-a").imports.filter((i) => i.file === "src/api.ts");
    expect(imports).toEqual([
      { file: "src/api.ts", specifier: "./orders/dispatch.js", resolved: "src/orders/dispatch.ts", typeOnly: false, names: ["dispatch", "reject"] },
      { file: "src/api.ts", specifier: "./orders/policy.js", resolved: "src/orders/policy.ts", typeOnly: false, names: ["canDispatch"] },
      { file: "src/api.ts", specifier: "./orders/types.js", resolved: "src/orders/types.ts", typeOnly: true, names: ["Order", "Result"] },
    ]);
    const pkg = factsOf("demo-a").imports.find((i) => i.specifier === "vitest");
    expect(pkg?.resolved).toBeNull();
  });
});

describe("tests and assertions", () => {
  const tests = () => factsOf("conds").tests;

  it("builds ids from the describe path", () => {
    expect(tests().map((t) => [t.id, t.modifier])).toEqual([
      ["tests/sites.spec.ts#canDispatch > allows", null],
      ["tests/sites.spec.ts#canDispatch > edge > skipped", "skip"],
      ["tests/sites.spec.ts#canDispatch > edge > later", "todo"],
      ["tests/sites.spec.ts#focused > inherits only", "only"],
    ]);
    expect(tests()[1]?.describePath).toEqual(["canDispatch", "edge"]);
  });

  it("extracts assertions with matcher and negation", () => {
    const [allows, , later, focused] = tests();
    expect(allows?.assertions.map((a) => [a.text, a.matcher, a.negated, a.loc.line])).toEqual([
      ["expect(canDispatch(o)).toBe(true)", "toBe", false, 9],
      ["expect(canDispatch({...o,hold:true})).not.toBe(true)", "toBe", true, 10],
    ]);
    expect(later?.assertions).toEqual([]);
    expect(focused?.assertions[0]?.matcher).toBe("toBe");
  });
});

describe("output order and determinism", () => {
  const sortedBy = <T>(xs: T[], loc: (x: T) => Loc, id: (x: T) => string) =>
    xs.every((x, i) => {
      if (i === 0) return true;
      const p = xs[i - 1]!;
      const [a, b] = [loc(p), loc(x)];
      return (byteCompare(a.file, b.file) || a.line - b.line || a.column - b.column || byteCompare(id(p), id(x))) <= 0;
    });

  for (const name of ["demo-b", "conds"]) {
    it(`${name}: arrays are sorted by (file, line, column, id)`, () => {
      const f = factsOf(name);
      expect(f.files).toEqual([...f.files].sort(byteCompare));
      expect(sortedBy(f.functions, (x) => x.loc, (x) => x.id)).toBe(true);
      expect(sortedBy(f.conditions, (x) => x.loc, (x) => x.id)).toBe(true);
      expect(sortedBy(f.calls, (x) => x.loc, (x) => x.callee)).toBe(true);
      expect(sortedBy(f.tests, (x) => x.loc, (x) => x.id)).toBe(true);
      expect(f.imports.map((i) => i.file)).toEqual(f.imports.map((i) => i.file).sort(byteCompare));
    });
  }

  it("is byte-identical across runs and input file order", () => {
    const dir = fixtureDir("demo-b");
    const files = listFiles(dir);
    const one = JSON.stringify(extractFacts(dir, files, { ref: "r", treeHash: "t" }));
    const two = JSON.stringify(extractFacts(dir, [...files].reverse(), { ref: "r", treeHash: "t" }));
    expect(two).toBe(one);
    expect(one).not.toContain(dir);
  });

  it("skips missing and non-source files", () => {
    const dir = fixtureDir("demo-a");
    const f = extractFacts(dir, ["src/portal.ts", "tsconfig.json", "src/gone.ts"], { ref: "r", treeHash: "t" });
    expect(f.files).toEqual(["src/portal.ts"]);
    expect(f.snapshot).toEqual({ ref: "r", treeHash: "t" });
    expect(f.functions.map((x) => x.id)).toEqual(["src/portal.ts#portalDispatch"]);
  });
});
