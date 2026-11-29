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
    expect(c("bothObjects", 1).atoms).toEqual(["src/types.ts#Order#1", "src/types.ts#Order#2"]);
    expect(equivalent(n("bothObjects", 1), { op: "atom", atom: "src/types.ts#Order" })).toBe(false);
    expect(c("bothReady").atoms).toEqual(["src/types.ts#Order#1.ready", "src/types.ts#Order#2.ready"]);
    expect(equivalent(n("bothReady"), n("oneReady"))).toBe(false);
    expect(equivalent(n("bothObjects"), n("oneObject"))).toBe(false);
  });

  it("1. still erases a single receiver, also through an alias of it", () => {
    expect(c("viaAliasedReceiver").atoms).toEqual(["src/types.ts#Order.hold", "src/types.ts#Order.ready"]);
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
    expect(c("stableAlias").atoms).toEqual(["src/types.ts#Order.ready"]);
  });

  it("3. keeps optional chaining distinct from a plain read", () => {
    expect(c("optional").atoms).toEqual(["src/types.ts#Order?.ready === true"]);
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
    expect(c("defaults").atoms).toEqual(["src/defA.ts#default(src/types.ts#Order)", "src/defB.ts#default(src/types.ts#Order)"]);
  });

  it("r2.1 treats passing a binding to a call as a possible mutation", () => {
    expect(c("passedToCall").atoms[0]).toMatch(/^\$\d+$/);
  });

  it("r2.1b unfolds an alias when the binding is passed to a call only after the alias is used", () => {
    expect(c("passedAfterUse").atoms).toEqual(["src/types.ts#Order.hold", "src/types.ts#Order.ready"]);
    expect(equivalent(n("passedAfterUse"), n("destructuredPassedAfterUse"))).toBe(true);
    expect(c("destructuredPassedAfterUse").atoms).toEqual(["src/types.ts#Order.hold", "src/types.ts#Order.ready"]);
  });

  it("r2.1c still refuses the alias when a loop runs the call before a later use", () => {
    expect(c("passedInLoop", 1).atoms[0]).toMatch(/^\$\d+$/);
  });

  it("r2.1d refuses an alias used in a closure, a for initializer or through a chain when a call may mutate first", () => {
    const opaque = /^\$\d+$/;
    expect(c("closureUse.fn", 0).atoms[0]).toMatch(opaque);
    expect(c("forInitializer", 1).atoms[0]).toMatch(opaque);
    expect(c("chainedAlias", 0).atoms[0]).toMatch(opaque);
  });

  it("r2.2 treats `this` as a binding root", () => {
    expect(c("Holder.viaThis").atoms[0]).toMatch(/^\$\d+$/);
    expect(c("Holder.viaThisCall").atoms[0]).toMatch(/^\$\d+$/);
    expect(c("Holder.thisStable").atoms).toEqual(["src/types.ts#Order.ready"]);
  });

  it("r2.3 qualifies type names by their file", () => {
    const other = condIn(factsOf("regress"), "src/other/types.ts#otherReady");
    expect(other.atoms).toEqual(["src/other/types.ts#Order.ready"]);
    expect(other.fieldReads).toEqual(["Order.ready"]);
    expect(equivalent(other.normalized!, n("oneReady"))).toBe(false);
  });

  it("r2.4 makes every computed receiver occurrence its own receiver", () => {
    expect(c("twoCalls").atoms).toEqual(["src/types.ts#Order#1.ready", "src/types.ts#Order#2.hold"]);
    expect(c("oneCall").atoms).toEqual(["src/types.ts#Order.hold", "src/types.ts#Order.ready"]);
  });

  it("scans past nested functions (traversal skip does not stop the walk)", () => {
    expect(c("nestedThenEffect").atoms[0]).toMatch(/^\$\d+$/);
    const f = factsOf("regress").functions;
    expect(f.find((x) => x.id === `${S}nestedComplexity`)?.complexity).toBe(3);
    expect(f.find((x) => x.id === `${S}nestedComplexity.inner`)?.complexity).toBe(2);
  });
});
