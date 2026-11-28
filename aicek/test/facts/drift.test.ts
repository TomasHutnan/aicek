import { describe, expect, it } from "vitest";
import { analyseDrift, type DriftOptions, assignRow, inputOf, parseAtom, receiverOf, renderValue, type PathType, type TypeOf } from "../../src/facts/drift.js";
import type { CondNode } from "../../src/types.js";

const Q = "src/orders/types.ts#Order";
const atom = (field: string, rest = ""): CondNode => ({ op: "atom", atom: `${Q}.${field}${rest}` });
const raw = (a: string): CondNode => ({ op: "atom", atom: a });
const not = (arg: CondNode): CondNode => ({ op: "not", arg });
const and = (...args: CondNode[]): CondNode => ({ op: "and", args });
const or = (...args: CondNode[]): CondNode => ({ op: "or", args });

const ready = atom("ready");
const hold = atom("hold");
const policy = and(ready, not(hold));

const TYPES: Record<string, PathType> = {
  ready: { base: "boolean", nullable: false, optional: false },
  hold: { base: "boolean", nullable: false, optional: false },
  shippingLabel: { base: "string", nullable: true, optional: true },
  status: { base: "string", nullable: false, optional: false, members: ["A", "B"] },
  qty: { base: "number", nullable: false, optional: false },
  note: { base: "string", nullable: false, optional: false },
};
const typeOf: TypeOf = (path) => TYPES[path.join(".")] ?? null;
const opts = { receiver: Q, typeOf };

const drift = (copy: CondNode, p = policy, o: DriftOptions = opts) => analyseDrift(copy, p, o);
const values = (r: ReturnType<typeof drift>) => (r.status === "drift" && r.assignment ? renderValue(inputOf(r.assignment)) : null);

describe("analyseDrift", () => {
  it("copy missing an atom: `!ready` (reject form) forgot hold", () => {
    const r = drift(not(ready));
    expect(r).toMatchObject({ status: "drift", direction: "negated", copyValue: false, policyValue: false });
    expect(values(r)).toBe("{ hold: true, ready: true }");
  });

  it("copy with an extra atom", () => {
    const r = drift(and(ready, not(hold), not(raw(`${Q}.shippingLabel == null`))));
    expect(r).toMatchObject({ status: "drift", direction: "same", copyValue: false, policyValue: true });
    expect(values(r)).toBe("{ hold: false, ready: true, shippingLabel: null }");
  });

  it("swapped operator", () => {
    const r = drift(or(ready, not(hold)));
    expect(r).toMatchObject({ status: "drift", direction: "same" });
    expect(values(r)).toBe("{ hold: false, ready: false }");
  });

  it("equivalent copy and negated equivalent copy are not drift", () => {
    expect(drift(and(not(hold), ready))).toEqual({ status: "none" });
    expect(drift(or(not(ready), hold))).toEqual({ status: "none" });
  });

  it("skips infeasible rows: two exclusive literals true at once", () => {
    const A = atom("status", ' === "A"');
    const B = atom("status", ' === "B"');
    const p = or(A, B);
    const copy = or(and(A, not(B)), and(B, not(A)));
    // They differ only on A && B, which no status satisfies.
    expect(drift(copy, p)).toEqual({ status: "none" });
    // Without types the same atoms are still exclusive (one path, two literals).
    expect(drift(copy, p, { receiver: Q })).toEqual({ status: "none" });
  });

  it("declares more than 12 atoms", () => {
    const many = and(...Array.from({ length: 13 }, (_, i) => atom(`f${i}`)));
    expect(drift(many)).toEqual({ status: "too-many-atoms" });
  });

  it("picks the first row: fewest true atoms, then sorted true-atom names", () => {
    const r = drift(and(ready, hold));
    // Rows where `ready && hold` differs from `ready && !hold`: (ready, !hold) and (ready, hold). Fewest true: ready only.
    expect(r.status === "drift" && r.row).toEqual([[`${Q}.hold`, false], [`${Q}.ready`, true]]);
  });

  it("an atom that can't be realised gives a counterexample but no witness", () => {
    const r = drift(and(ready, not(raw("src/x.ts#isOpen(Order)"))));
    expect(r).toMatchObject({ status: "drift", assignment: null });
    expect(r.status === "drift" && r.unrealisable).toContain("isOpen");
  });

  it("another receiver is unrealisable", () => {
    const r = drift(not(raw("src/orders/types.ts#Order#2.ready")));
    expect(r.status === "drift" && r.assignment).toBeNull();
    expect(r.status === "drift" && r.unrealisable).toContain("another receiver");
  });

  it("unknown declared types: the disagreement is not established", () => {
    expect(drift(not(ready), policy, { receiver: Q })).toEqual({ status: "unestablished", reason: "the declared types of the fields are unknown" });
    // A field whose type can't be enumerated (an enum, a mixed union) is the same.
    const r = drift(not(ready), policy, { receiver: Q, typeOf: (p) => (p[0] === "hold" ? null : typeOf(p)) });
    expect(r).toMatchObject({ status: "unestablished" });
    expect(r.status === "unestablished" && r.reason).toContain("`hold`");
  });

  it("a field and a path under it constrain each other", () => {
    const customer = atom("customer", " == null");
    const active = atom("customer.active");
    const types: TypeOf = (p) => (p[0] === "customer" && p.length === 1 ? { base: "object", nullable: true, optional: false } : p.join(".") === "customer.active" ? TYPES.ready! : typeOf(p));
    // They differ only where `customer == null` holds while `customer.active` is read: impossible.
    expect(analyseDrift(or(and(active, not(customer)), and(customer, not(active))), and(active, not(customer)), { receiver: Q, typeOf: types })).toEqual({ status: "none" });
    // The container is implied by the nested value.
    expect(values(analyseDrift(and(active, hold), active, { receiver: Q, typeOf: types }))).toBe("{ customer: { active: true }, hold: false }");
  });

  it("reserved property names are not realisable", () => {
    for (const name of ["__proto__", "constructor", "prototype"]) {
      const r = drift(and(ready, not(raw(`${Q}.${name}.polluted`))));
      expect(r).toMatchObject({ status: "drift", assignment: null });
      expect(r.status === "drift" && r.unrealisable).toContain("reserved property name");
    }
  });

  it("is deterministic", () => {
    expect(JSON.stringify(drift(not(ready)))).toBe(JSON.stringify(drift(not(ready))));
  });
});

describe("atoms and values", () => {
  it("parses the supported atom shapes", () => {
    expect(parseAtom(`${Q}.ready`, Q)).toEqual({ kind: "bool", path: ["ready"] });
    expect(parseAtom(`${Q}?.customer.active`, Q)).toEqual({ kind: "bool", path: ["customer", "active"] });
    expect(parseAtom(`${Q}.label == null`, Q)).toEqual({ kind: "nullish", path: ["label"], mode: "loose" });
    expect(parseAtom(`${Q}.status === "A"`, Q)).toEqual({ kind: "eq", path: ["status"], lit: "A" });
    expect(parseAtom(`${Q}.qty < 5`, Q)).toEqual({ kind: "lt", path: ["qty"], lit: 5, pathFirst: true });
    expect(parseAtom(`5 < ${Q}.qty`, Q)).toEqual({ kind: "lt", path: ["qty"], lit: 5, pathFirst: false });
    expect(parseAtom(`${Q}.a < ${Q}.b`, Q).kind).toBe("opaque");
    expect(receiverOf(`5 < ${Q}.qty`)).toBe(Q);
    expect(receiverOf("src/x.ts#f(Order)")).toBeNull();
  });

  it("maps atoms to values by declared type", () => {
    const row = (entries: [string, boolean][]) => assignRow(new Map(entries.map(([a, v]) => [`${Q}.${a}`, v])), new Map(entries.map(([a]) => [`${Q}.${a}`, parseAtom(`${Q}.${a}`, Q)])), typeOf);
    // p == null: null vs the placeholder "witness".
    const nul = (v: boolean) => assignRow(new Map([[`${Q}.shippingLabel == null`, v]]), new Map([[`${Q}.shippingLabel == null`, parseAtom(`${Q}.shippingLabel == null`, Q)]]), typeOf);
    expect(nul(true)).toEqual([{ path: ["shippingLabel"], value: null }]);
    expect(nul(false)).toEqual([{ path: ["shippingLabel"], value: "witness" }]);
    expect(row([["ready", false]])).toEqual([{ path: ["ready"], value: false }]);
    // p < 5: 4 when true, 5 when false.
    const lt = (v: boolean) => assignRow(new Map([[`${Q}.qty < 5`, v]]), new Map([[`${Q}.qty < 5`, parseAtom(`${Q}.qty < 5`, Q)]]), typeOf);
    expect(lt(true)).toEqual([{ path: ["qty"], value: 4 }]);
    expect(lt(false)).toEqual([{ path: ["qty"], value: 5 }]);
    // p === lit: the literal vs a different member of the union.
    const eq = (v: boolean) => assignRow(new Map([[`${Q}.status === "A"`, v]]), new Map([[`${Q}.status === "A"`, parseAtom(`${Q}.status === "A"`, Q)]]), typeOf);
    expect(eq(true)).toEqual([{ path: ["status"], value: "A" }]);
    expect(eq(false)).toEqual([{ path: ["status"], value: "B" }]);
  });

  it("builds nested objects and renders them with sorted keys", () => {
    const input = inputOf([
      { path: ["customer", "active"], value: true },
      { path: ["ready"], value: true },
      { path: ["label"], value: undefined },
    ]);
    expect(renderValue(input)).toBe("{ customer: { active: true }, ready: true }");
    expect(renderValue({ s: 'a"b', n: null })).toBe('{ n: null, s: "a\\"b" }');
    // Keys that aren't plain identifiers are quoted, and the built object has no prototype.
    expect(renderValue({ "a-b": 1, "x y": 2, ok: 3 })).toBe('{ "a-b": 1, ok: 3, "x y": 2 }');
    expect(Object.getPrototypeOf(input)).toBeNull();
  });
});
