import { describe, expect, it } from "vitest";
import { ATOM_CAP, canonicalize, condText, displayText, equivalent, negate } from "../../src/facts/conditions.js";
import type { CondNode } from "../../src/types.js";
import { condIn, condsIn, factsOf } from "./helpers.js";

const a = (atom: string): CondNode => ({ op: "atom", atom });
const not = (arg: CondNode): CondNode => ({ op: "not", arg });
const and = (...args: CondNode[]): CondNode => ({ op: "and", args });
const or = (...args: CondNode[]): CondNode => ({ op: "or", args });
const T: CondNode = { op: "const", value: true };
const F: CondNode = { op: "const", value: false };

const norm = (fnId: string, i = 0): CondNode => {
  const n = condIn(factsOf("conds"), fnId, i).normalized;
  if (!n) throw new Error(`not normalised: ${fnId}#${i}`);
  return n;
};
const S = "src/sites.ts#";
const P = "src/policy.ts#";

describe("CondNode algebra", () => {
  it("pushes negations inward (De Morgan, double negation)", () => {
    expect(canonicalize(not(and(a("x"), not(a("y")))))).toEqual(or(not(a("x")), a("y")));
    expect(canonicalize(not(not(a("x"))))).toEqual(a("x"));
    expect(canonicalize(not(or(a("x"), a("y"))))).toEqual(and(not(a("x")), not(a("y"))));
  });

  it("flattens, deduplicates and sorts and/or arguments byte-wise", () => {
    expect(canonicalize(and(a("b"), and(a("a"), a("b"))))).toEqual(and(a("a"), a("b")));
    expect(canonicalize(or(a("b"), a("B"), a("a")))).toEqual(or(a("B"), a("a"), a("b")));
  });

  it("folds constants", () => {
    expect(canonicalize(and(a("x"), T))).toEqual(a("x"));
    expect(canonicalize(and(a("x"), F))).toEqual(F);
    expect(canonicalize(or(a("x"), T))).toEqual(T);
    expect(canonicalize(or(a("x"), F))).toEqual(a("x"));
    expect(canonicalize(not(T))).toEqual(F);
  });

  it("negate gives the canonical negation", () => {
    expect(negate(and(a("src/types.ts#Order.ready"), not(a("src/types.ts#Order.hold"))))).toEqual(or(not(a("src/types.ts#Order.ready")), a("src/types.ts#Order.hold")));
  });

  it("renders readable text", () => {
    const reject = canonicalize(or(not(a("src/types.ts#Order.ready")), a("src/types.ts#Order.hold")));
    expect(condText(reject)).toBe("!src/types.ts#Order.ready || src/types.ts#Order.hold");
    expect(displayText(reject)).toBe("!Order.ready || Order.hold");
    expect(displayText(not(a('src/types.ts#Order.status === "READY"')))).toBe('!(Order.status === "READY")');
    expect(condText(and(or(a("x"), a("y")), a("z")))).toBe("(x || y) && z");
  });

  it("decides equivalence by truth table", () => {
    expect(equivalent(not(and(a("x"), a("y"))), or(not(a("x")), not(a("y"))))).toBe(true);
    expect(equivalent(and(a("x"), a("y")), or(a("x"), a("y")))).toBe(false);
    expect(equivalent(or(a("x"), and(a("x"), a("y"))), a("x"))).toBe(true);
    expect(equivalent(T, or(a("x"), not(a("x"))))).toBe(true);
  });

  it("caps truth tables at 12 atoms", () => {
    const atoms = (n: number) => Array.from({ length: n }, (_, i) => a(`v${i}`));
    expect(ATOM_CAP).toBe(12);
    expect(equivalent(and(...atoms(12)), and(...atoms(12).reverse()))).toBe(true);
    expect(equivalent(and(...atoms(13)), and(...atoms(13)))).toBe("too-many-atoms");
    // the cap is over the union of both sides
    expect(equivalent(and(...atoms(7)), and(...atoms(13).slice(6)))).toBe("too-many-atoms");
  });
});

describe("normalising source conditions", () => {
  const canDispatch = () => norm(`${P}canDispatch`);

  it("types attribute paths through the checker", () => {
    expect(canDispatch()).toEqual(and(not(a("src/types.ts#Order.hold")), a("src/types.ts#Order.ready")));
    const c = condIn(factsOf("conds"), `${P}canDispatch`);
    expect(c.fieldReads).toEqual(["Order.hold", "Order.ready"]);
    expect(c.atoms).toEqual(["src/types.ts#Order.hold", "src/types.ts#Order.ready"]);
    expect(c.subject).toBe("o");
    expect(c.context).toBe("return");
  });

  it("recognises the reject form `!o.ready || o.hold` as ¬canDispatch", () => {
    const reject = norm(`${S}rejectForm`);
    expect(reject).toEqual(negate(canDispatch()));
    expect(equivalent(reject, negate(canDispatch()))).toBe(true);
    expect(equivalent(reject, canDispatch())).toBe(false);
  });

  it("canonicalises !== into the negation of ===, and puts literals on the right", () => {
    const ne = norm(`${S}statusNotReady`);
    const eq = norm(`${S}statusReadyFlipped`);
    expect(eq).toEqual(a('src/types.ts#Order.status === "READY"'));
    expect(ne).toEqual(not(a('src/types.ts#Order.status === "READY"')));
    expect(equivalent(ne, negate(eq))).toBe(true);
    expect(equivalent(eq, norm(`${P}isReadyStatus`))).toBe(true);
  });

  it("unfolds single-assignment const aliases", () => {
    expect(norm(`${S}aliased`)).toEqual(norm(`${S}rejectForm`));
    expect(norm(`${S}nested`)).toEqual(canDispatch());
    expect(norm(`${S}destructuredConst`)).toEqual(canDispatch());
    expect(condIn(factsOf("conds"), `${S}nested`).subject).toBe("ord");
    expect(condIn(factsOf("conds"), `${S}destructuredConst`).subject).toBe("o");
  });

  it("types destructured parameters but gives them no subject", () => {
    const c = condIn(factsOf("conds"), `${P}canDispatchDestructured`);
    expect(c.normalized).toEqual(canDispatch());
    expect(c.subject).toBeNull();
  });

  it("canonicalises comparisons and null checks", () => {
    const fn = `${S}comparisons`;
    expect(norm(fn, 0)).toEqual(not(a("src/types.ts#Order.qty < 10")));
    expect(norm(fn, 1)).toEqual(norm(fn, 0));
    expect(norm(fn, 2)).toEqual(a("10 < src/types.ts#Order.qty"));
    expect(norm(fn, 3)).toEqual(norm(fn, 2));
    expect(norm(fn, 4)).toEqual(negate(norm(fn, 2)));
    expect(norm(fn, 5)).toEqual(not(a("src/types.ts#Order.shippingLabel == null")));
    expect(norm(fn, 6)).toEqual(norm(fn, 5));
  });

  it("folds constants, including const-bound flags", () => {
    const fn = `${S}folding`;
    expect(norm(fn, 0)).toEqual(a("src/types.ts#Order.ready"));
    expect(norm(fn, 1)).toEqual(a("src/types.ts#Order.ready"));
    expect(norm(fn, 2)).toEqual(F);
    expect(norm(fn, 3)).toEqual(a("src/types.ts#Order.ready"));
  });

  it("detects contexts", () => {
    const cs = condsIn(factsOf("conds"), `${S}contexts`);
    expect(cs.map((c) => [c.text, c.context])).toEqual([
      ["x.ready && !x.hold", "callback"],
      ["x.hold", "callback"],
      ["i < ok.length && !any", "while"],
      ["o.ready", "ternary"],
      ["o.ready && o.hold", "other"],
      ["flags.both", "ternary"],
    ]);
    expect(cs[0]?.normalized).toEqual(canDispatch());
    expect(cs[0]?.subject).toBe("x");
  });

  it("keeps different receivers of one type apart, with no subject", () => {
    const c = condIn(factsOf("conds"), `${S}mixedSubjects`);
    expect(c.subject).toBeNull();
    expect(c.normalized).toEqual(and(not(a("src/types.ts#Order#2.hold")), a("src/types.ts#Order#1.ready")));
    expect(equivalent(c.normalized!, canDispatch())).toBe(false);
    expect(c.fieldReads).toEqual(["Order.hold", "Order.ready"]);
  });

  it("falls back to subject-erased paths for anonymous types", () => {
    const c = condIn(factsOf("conds"), `${S}untyped`);
    expect(c.normalized).toEqual(and(not(a("$.hold")), a("$.ready")));
    expect(c.fieldReads).toEqual([]);
    expect(c.subject).toBe("o");
  });

  it("keeps 13 atoms normalised but refuses the truth table", () => {
    const wide = condIn(factsOf("conds"), `${S}wide`);
    expect(wide.atoms).toHaveLength(13);
    expect(wide.unsupported).toBeUndefined();
    expect(equivalent(wide.normalized!, wide.normalized!)).toBe("too-many-atoms");
    const twelve = norm(`${S}twelve`);
    expect(equivalent(twelve, twelve)).toBe(true);
  });

  it("refuses conditions with side effects", () => {
    const c = condIn(factsOf("conds"), `${S}sideEffect`);
    expect(c.normalized).toBeNull();
    expect(c.atoms).toEqual([]);
    expect(c.unsupported).toBe("assignment in condition");
  });

  it("matches the demo: Patch B copies are ¬canDispatch, Patch A has none", () => {
    const b = factsOf("demo-b");
    const policy = condIn(b, "src/orders/policy.ts#canDispatch").normalized!;
    for (const h of ["src/api.ts#apiDispatch", "src/batch.ts#batchDispatch"]) {
      const c = condIn(b, h);
      expect(c.text).toBe("!o.ready || o.hold");
      expect(c.context).toBe("if");
      expect(equivalent(c.normalized!, negate(policy))).toBe(true);
    }
    const aFacts = factsOf("demo-a");
    const inline = aFacts.conditions.filter((c) => c.fieldReads.length > 0).map((c) => c.inFunction);
    expect(inline).toEqual(["src/orders/policy.ts#canDispatch"]);
  });
});
