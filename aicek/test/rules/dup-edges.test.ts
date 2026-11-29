import { afterAll, describe, expect, it } from "vitest";
import { conditionCloneFindings } from "../../src/rules/own/condition-clone.js";
import { delegationFindings } from "../../src/rules/own/delegation.js";
import { driftAnalysis } from "../../src/rules/own/drift.js";
import { policyNotChecked, policySitesIn } from "../../src/rules/own/policy.js";
import { cleanupTemps, DISPATCH, factsFor, makeConfig } from "./helpers.js";

afterAll(cleanupTemps);

const TYPES = `export interface Order { id: string; status: "ready" | "cancelled" | "new"; hold: boolean; priority: number }
export interface Result { status: "dispatched" | "rejected"; orderId: string }
`;
const IMPORTS = `import { canDispatch } from "./orders/policy.js";
import { dispatch, reject } from "./orders/dispatch.js";
import type { Order, Result } from "./orders/types.js";
`;
const IF_POLICY = `import type { Order } from "./types.js";
export function canDispatch(o: Order): boolean { return o.status === "ready" && !o.hold; }
`;
const SWITCH_POLICY = `import type { Order } from "./types.js";
export function canDispatch(o: Order): boolean {
  switch (o.status) {
    case "ready": return !o.hold;
    default: return false;
  }
}
`;
const config = makeConfig({ canDispatch: { file: "src/orders/policy.ts", used_by: { api: "src/api.ts#apiDispatch" } } });

function run(files: Record<string, string>, policy = IF_POLICY, cfg = config) {
  const { facts, dir } = factsFor({ "src/orders/types.ts": TYPES, "src/orders/dispatch.ts": DISPATCH.replace(/Order, Result/, "Order, Result"), "src/orders/policy.ts": policy, ...files });
  const p = policySitesIn(cfg, facts, "canDispatch");
  const da = driftAnalysis(p, cfg, facts, dir);
  return {
    chg: delegationFindings(p, dir).map((f) => `${f.rule} ${f.file}:${f.line} ${f.message}`),
    dup: conditionCloneFindings(p, dir).map((f) => `${f.rule} ${f.file}:${f.line} ${f.message}`),
    drift: da.outcomes.map((o) => `${o.finding.rule} ${o.finding.file}:${o.finding.line} ${o.finding.message}`),
    nc: [...policyNotChecked(cfg, facts, dir), ...da.notChecked].map((n) => `${n.site} ${n.reason}`),
  };
}

const loop = (cond: string, pre = "") => `${IMPORTS}
const audit = (o: Order): void => { void o; };
export function apiDispatch(orders: Order[]): Result[] {
  const out: Result[] = [];
  for (const o of orders) {
${pre}    if (${cond}) continue;
    out.push(dispatch(o));
  }
  return out;
}
`;

describe("1: `continue` as the reject guard in a loop", () => {
  it("inline reject-form copy is a CHG-002 finding with the equivalence as evidence", () => {
    const { facts, dir } = factsFor({ "src/orders/types.ts": TYPES, "src/orders/dispatch.ts": DISPATCH, "src/orders/policy.ts": IF_POLICY, "src/api.ts": loop(`!(o.status === "ready" && !o.hold)`) });
    const f = delegationFindings(policySitesIn(config, facts, "canDispatch"), dir);
    expect(f.map((x) => [x.rule, x.line])).toEqual([["CHG-002", 9]]);
    expect(f[0]!.evidence.map((e) => e.message).join("\n")).toContain("≡ ¬canDispatch");
  });
  it("delegating variant passes, with nothing left unchecked", () => {
    const r = run({ "src/api.ts": loop(`!canDispatch(o)`) });
    expect(r).toMatchObject({ chg: [], dup: [], drift: [], nc: [] });
  });
  it("work on the subject before the guard is still found", () => {
    const r = run({ "src/api.ts": loop(`!canDispatch(o)`, "    audit(o);\n") });
    expect(r.chg).toEqual(["CHG-002 src/api.ts:10 audit(o) at src/api.ts:9 runs before the canDispatch check"]);
  });
  it("a guard whose result changes nothing in the loop is found", () => {
    const src = loop(`!canDispatch(o)`).replace("if (!canDispatch(o)) continue;", "if (!canDispatch(o)) audit(o);");
    expect(run({ "src/api.ts": src }).chg).toEqual(["CHG-002 src/api.ts:9 dispatch(o) at src/api.ts:10 runs whichever way the canDispatch check goes"]);
  });
  it("a subject declared outside the loop stays notChecked", () => {
    const src = `${IMPORTS}export function apiDispatch(o: Order, n: number): Result | null {\n  for (let i = 0; i < n; i++) {\n    if (!canDispatch(o)) continue;\n    return dispatch(o);\n  }\n  return null;\n}\n`;
    const r = run({ "src/api.ts": src });
    expect(r.chg).toEqual([]);
    expect(r.nc).toEqual(["src/api.ts:6 CHG-002 canDispatch: guard in apiDispatch not analysed (guard in a loop whose subject is declared outside it)"]);
  });
});

describe("2: switch against if", () => {
  const flat = `${IMPORTS}\nexport function apiDispatch(o: Order): Result {\n  if (!(o.status === "ready" && !o.hold)) return reject(o);\n  return dispatch(o);\n}\n`;
  const sw = `${IMPORTS}\nexport function apiDispatch(o: Order): Result {\n  switch (o.status) {\n    case "ready": if (!o.hold) return dispatch(o); return reject(o);\n    default: return reject(o);\n  }\n}\n`;
  it("a switch policy is declared, never silently compared", () => {
    const r = run({ "src/api.ts": flat }, SWITCH_POLICY);
    expect(r.nc).toEqual(["src/orders/policy.ts#canDispatch canDispatch: policy body is not a single boolean return"]);
    expect(r.drift).toEqual([]);
  });
  it("a switch copy gives notChecked entries and no DUP-002 from half of the decision", () => {
    const r = run({ "src/api.ts": sw });
    expect(r.drift).toEqual([]);
    expect(r.nc).toEqual([
      "src/api.ts:6 DUP-001 canDispatch: switch on o.status not analysed (switch statements are not normalised)",
      "src/api.ts:7 DUP-002 canDispatch: condition not compared alone (inside a branch of a test on canDispatch's fields); the nesting splits the decision",
    ]);
  });
  it("the same holds for a nested if, both halves", () => {
    const nested = `${IMPORTS}\nexport function apiDispatch(o: Order): Result {\n  if (o.status === "ready") {\n    if (!o.hold) return dispatch(o);\n  }\n  return reject(o);\n}\n`;
    const r = run({ "src/api.ts": nested });
    expect(r.drift).toEqual([]);
    expect(r.nc).toEqual([
      "src/api.ts:6 DUP-002 canDispatch: condition not compared alone (its branch holds the rest of the decision); the nesting splits the decision",
      "src/api.ts:7 DUP-002 canDispatch: condition not compared alone (inside a branch of a test on canDispatch's fields); the nesting splits the decision",
    ]);
  });
  it("a flat drifted copy is still a DUP-002 blocker", () => {
    const drifted = flat.replace(`!(o.status === "ready" && !o.hold)`, `o.status !== "ready"`);
    expect(run({ "src/api.ts": drifted }).drift).toEqual(["DUP-002 src/api.ts:6 condition copies canDispatch but already disagrees with it"]);
  });
});

describe("3: same-named methods", () => {
  const cls = (n: string) => `import type { Order } from "./orders/types.js";\nexport class ${n} {\n  canDispatch(o: Order): boolean { return o.status === "ready" && !o.hold; }\n}\n`;
  it("a method policy symbol is a config error (exit 2), not a silent skip", () => {
    expect(() => makeConfig({ canDispatch: { file: "src/portal.ts", symbol: "PortalService.canDispatch", used_by: { api: "src/api.ts#apiDispatch" } } })).toThrow(/identifier/);
  });
  it("methods of that name on other classes are copies, not the policy", () => {
    const r = run({ "src/portal.ts": cls("PortalService"), "src/other.ts": cls("ApiService"), "src/api.ts": `${IMPORTS}export function apiDispatch(o: Order): Result { return reject(o); }\n` });
    expect(r.dup).toEqual(["DUP-001 src/other.ts:3 condition copies the shared canDispatch", "DUP-001 src/portal.ts:3 condition copies the shared canDispatch"]);
  });
});

describe("4: look-alike rules are not drifted copies", () => {
  const unrelated = (cond: string) => `${IMPORTS}\nexport function rank(orders: Order[]): Order[] {\n  return orders.filter((o) => ${cond});\n}\nexport function refund(o: Order): boolean {\n  return ${cond};\n}\n`;
  const delegatingPlus = (cond: string) => `${IMPORTS}\nconst express = (o: Order): void => { void o; };\nexport function apiDispatch(o: Order): Result {\n  if (!canDispatch(o)) return reject(o);\n  if (${cond}) express(o);\n  return dispatch(o);\n}\n`;
  for (const cond of [`o.status === "ready" && o.priority > 3`, `o.status === "cancelled" && !o.hold`]) {
    it(`outside every handler: ${cond}`, () => expect(run({ "src/api.ts": unrelated(cond) }).drift).toEqual([]));
  }
  for (const cond of [`o.status === "ready" && o.priority > 3`, `o.status === "cancelled" && !o.hold`, `o.hold`]) {
    it(`inside a handler that delegates: ${cond}`, () => expect(run({ "src/api.ts": delegatingPlus(cond) })).toEqual({ chg: [], dup: [], drift: [], nc: [] }));
  }
  it("a handler that forgot hold stays a blocker", () => {
    const src = `${IMPORTS}\nexport function apiDispatch(o: Order): Result {\n  if (o.status !== "ready") return reject(o);\n  return dispatch(o);\n}\n`;
    expect(run({ "src/api.ts": src }).drift).toEqual(["DUP-002 src/api.ts:6 condition copies canDispatch but already disagrees with it"]);
  });
  it("an extended copy outside a handler (ready && !hold && priority) is still reported", () => {
    expect(run({ "src/api.ts": unrelated(`o.status === "ready" && !o.hold && o.priority > 3`) }).drift).toEqual([
      "DUP-002 src/api.ts:6 condition copies canDispatch but already disagrees with it",
      "DUP-002 src/api.ts:9 condition copies canDispatch but already disagrees with it",
    ]);
  });
});

describe("loop frames: exits that don't target the frame iteration", () => {
  const wrap = (inner: string) => `${IMPORTS}
export function apiDispatch(orders: Order[]): Result[] {
  const out: Result[] = [];
  outer: for (const o of orders) {
    if (!canDispatch(o)) {
${inner}
    }
    out.push(dispatch(o));
  }
  return out;
}
`;
  const REASON = "src/api.ts:7 CHG-002 canDispatch: guard in apiDispatch not analysed (a return or throw inside a try, switch or loop after the guard)";
  it("a plain `continue` rejects the iteration (clean)", () => {
    expect(run({ "src/api.ts": wrap("      continue;") })).toEqual({ chg: [], dup: [], drift: [], nc: [] });
  });
  it("`break` as the reject is clean too: dispatch never runs on the no path", () => {
    expect(run({ "src/api.ts": wrap("      break;") })).toEqual({ chg: [], dup: [], drift: [], nc: [] });
  });
  for (const [name, inner] of [
    ["a switch holding continue", "      switch (o.status) { case \"new\": continue; default: break; }"],
    ["a try holding continue", "      try { continue; } finally { out.length; }"],
    ["a nested loop holding continue", "      for (const x of orders) { if (x.hold) continue; }"],
    ["a labelled continue", "      continue outer;"],
  ] as const) {
    it(`${name} is notChecked, never a definite answer`, () => {
      const r = run({ "src/api.ts": wrap(inner) });
      expect(r.chg).toEqual([]);
      expect(r.nc.some((n) => n.includes("CHG-002 canDispatch: guard in apiDispatch not analysed"))).toBe(true);
    });
  }
  it("a `var` subject outlives the iteration: notChecked", () => {
    const src = loop(`!canDispatch(o)`).replace("for (const o of orders)", "for (var o of orders)");
    const r = run({ "src/api.ts": src });
    expect(r.chg).toEqual([]);
    expect(r.nc).toEqual(["src/api.ts:9 CHG-002 canDispatch: guard in apiDispatch not analysed (guard in a loop whose subject is declared outside it)"]);
  });
  it("a top-level switch in a file without functions is declared", () => {
    const src = `import type { Order } from "./orders/types.js";\ndeclare const o: Order;\nexport let x = false;\nswitch (o.status) {\n  case "ready": x = !o.hold; break;\n  default: x = false;\n}\n`;
    const r = run({ "src/top.ts": src });
    expect(r.nc).toContain("src/top.ts:4 DUP-001 canDispatch: switch on o.status not analysed (switch statements are not normalised)");
  });
});
