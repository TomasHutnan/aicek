/** Regressions for false equivalences found in review: two different conditions must never compare equal. */
import { describe, expect, it } from "vitest";
import { equivalent } from "../../src/facts/conditions.js";
import type { CondNode } from "../../src/types.js";
import { condIn, condsIn, factsOf } from "./helpers.js";

const S = "src/sites.ts#";
const c = (fn: string, i = 0) => condIn(factsOf("regress"), `${S}${fn}`, i);
const n = (fn: string, i = 0): CondNode => {
  const x = c(fn, i).normalized;
  if (!x) throw new Error(`not normalised: ${fn}`);
  return x;
};

describe("false-equivalence regressions", () => {
  it("1. keeps receivers of one type apart (a && b is not a)", () => {
    expect(c("bothObjects", 1).atoms).toEqual(["Order#1", "Order#2"]);
    expect(equivalent(n("bothObjects", 1), { op: "atom", atom: "Order" })).toBe(false);
    expect(c("bothReady").atoms).toEqual(["Order#1.ready", "Order#2.ready"]);
    expect(equivalent(n("bothReady"), n("oneReady"))).toBe(false);
    expect(equivalent(n("bothObjects"), n("oneObject"))).toBe(false);
  });

  it("1. still erases a single receiver, also through an alias of it", () => {
    expect(c("viaAliasedReceiver").atoms).toEqual(["Order.hold", "Order.ready"]);
    expect(c("viaAliasedReceiver").subject).toBe("job.order");
    const demo = factsOf("conds");
    const policy = condIn(demo, "src/policy.ts#canDispatch").normalized!;
    expect(equivalent(n("viaAliasedReceiver"), policy)).toBe(true);
  });

  it("2. does not unfold aliases over reassigned or mutated bindings", () => {
    for (const fn of ["reassignedParam", "mutatedField", "reassignedDestructure"]) {
      expect(c(fn).atoms, fn).not.toContain("Order.ready");
      expect(c(fn).atoms[0], fn).toMatch(/^\$\d+$/);
    }
    expect(c("stableAlias").atoms).toEqual(["Order.ready"]);
  });

  it("3. keeps optional chaining distinct from a plain read", () => {
    expect(c("optional").atoms).toEqual(["Order?.ready === true"]);
    expect(equivalent(n("optional"), n("plain"))).toBe(false);
  });

  it("4. never gives two declarations of nested functions the same positional name", () => {
    expect(c("nestedLocals").atoms).toHaveLength(2);
    expect(c("nestedLocals").normalized?.op).toBe("and");
  });

  it("5. flags side effects at the root of the condition", () => {
    expect(condsIn(factsOf("regress"), `${S}rootEffects`).map((x) => [x.text, x.normalized, x.unsupported])).toEqual([
      ["(a = b)", null, "assignment in condition"],
      ["++i", null, "increment in condition"],
      ["await f()", null, "await/yield in condition"],
    ]);
  });

  it("6. qualifies default imports by their module", () => {
    expect(c("defaults").atoms).toEqual(["src/defA.ts#default(Order)", "src/defB.ts#default(Order)"]);
  });
});
