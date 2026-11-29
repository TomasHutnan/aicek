import { afterAll, describe, expect, it } from "vitest";
import { conditionCloneFindings, conditionCloneRule } from "../../src/rules/own/condition-clone.js";
import { attachProbeEvidence, delegationFindings, delegationRule } from "../../src/rules/own/delegation.js";
import { driftOutcomes } from "../../src/rules/own/drift.js";
import { dupSitesByFunction, policyNotChecked, policySitesIn } from "../../src/rules/own/policy.js";
import type { ProbeResult } from "../../src/types.js";
import { cleanupTemps, ctxFor, DISPATCH, factsFor, makeConfig, ORDER_TYPES, POLICY } from "./helpers.js";

afterAll(cleanupTemps);

const BASE = {
  "src/orders/types.ts": ORDER_TYPES,
  "src/orders/dispatch.ts": DISPATCH,
  "src/orders/policy.ts": POLICY,
};
const IMPORTS = `import { canDispatch } from "./orders/policy.js";
import { dispatch, reject } from "./orders/dispatch.js";
import type { Order, Result } from "./orders/types.js";
`;
const delegating = (name: string) => `${IMPORTS}
export function ${name}(o: Order): Result {
  if (!canDispatch(o)) return reject(o);
  return dispatch(o);
}
`;
const inline = (name: string, cond = "!o.ready || o.hold") => `${IMPORTS}
export function ${name}(o: Order): Result {
  if (${cond}) return reject(o);
  return dispatch(o);
}
`;

const POLICIES = {
  canDispatch: {
    file: "src/orders/policy.ts",
    used_by: { portal: "src/portal.ts#portalDispatch", api: "src/api.ts#apiDispatch", batch: "src/batch.ts#batchDispatch" },
  },
};
const config = makeConfig(POLICIES);

function run(files: Record<string, string>, cfg = config) {
  const { facts, dir } = factsFor({ ...BASE, ...files });
  const p = policySitesIn(cfg, facts, "canDispatch");
  return { facts, p, chg: delegationFindings(p, dir), dup: conditionCloneFindings(p, dir), notChecked: policyNotChecked(cfg, facts) };
}

describe("CHG-002 and DUP-001 on small repos", () => {
  it("passes handlers that delegate (Patch A shape)", () => {
    const r = run({ "src/portal.ts": delegating("portalDispatch"), "src/api.ts": delegating("apiDispatch"), "src/batch.ts": delegating("batchDispatch") });
    expect(r.chg).toEqual([]);
    expect(r.dup).toEqual([]);
    expect(r.notChecked).toEqual([]);
    expect(r.p.sites.map((s) => [s.site, s.role, s.polarity])).toEqual([["src/orders/policy.ts:3", "policy", "same"]]);
    expect(r.p.canonicalSite?.site).toBe("src/orders/policy.ts:3");
    expect(r.p.editSites).toBe(1);
    expect(r.p.handlers.map((h) => h.delegation)).toEqual([
      ["src/portal.ts#portalDispatch", "src/orders/policy.ts#canDispatch"],
      ["src/api.ts#apiDispatch", "src/orders/policy.ts#canDispatch"],
      ["src/batch.ts#batchDispatch", "src/orders/policy.ts#canDispatch"],
    ]);
    expect(dupSitesByFunction(config, r.facts).size).toBe(0);
  });

  it("flags inline copies at the condition line (Patch B shape)", () => {
    const r = run({ "src/portal.ts": delegating("portalDispatch"), "src/api.ts": inline("apiDispatch"), "src/batch.ts": inline("batchDispatch") });
    expect(r.dup).toEqual([]);
    expect(r.chg.map((f) => [f.file, f.line, f.symbol, f.severity, f.cost?.sites])).toEqual([
      ["src/api.ts", 6, "src/api.ts#apiDispatch", "blocker", 3],
      ["src/batch.ts", 6, "src/batch.ts#batchDispatch", "blocker", 3],
    ]);
    expect(r.chg[0]!.evidence).toEqual([
      {
        kind: "equivalence",
        loc: { file: "src/orders/policy.ts", line: 3, column: 57 },
        message: "inline `!o.ready || o.hold` ≡ ¬canDispatch",
        snippet: "o.ready && !o.hold",
      },
    ]);
    expect(r.chg[0]!.fix).toBe("if (!canDispatch(o)) return reject(o);");
    expect(r.chg[0]!.fingerprint).not.toBe(r.chg[1]!.fingerprint);
    expect([...dupSitesByFunction(config, r.facts)]).toEqual([
      ["src/api.ts#apiDispatch", 3],
      ["src/batch.ts#batchDispatch", 3],
    ]);
  });

  it("flags a fourth entry point that copies the condition as DUP-001", () => {
    const r = run({
      "src/portal.ts": delegating("portalDispatch"),
      "src/api.ts": delegating("apiDispatch"),
      "src/batch.ts": delegating("batchDispatch"),
      "src/kiosk.ts": inline("kioskDispatch", "o.hold || !o.ready"),
    });
    expect(r.chg).toEqual([]);
    expect(r.dup).toHaveLength(1);
    const f = r.dup[0]!;
    expect([f.rule, f.subject, f.file, f.line, f.symbol, f.severity, f.cost, f.message]).toEqual([
      "DUP-001", "canDispatch", "src/kiosk.ts", 6, "src/kiosk.ts#kioskDispatch", "high", { sites: 2 }, "condition copies the shared canDispatch",
    ]);
    expect(f.evidence[0]!.message).toBe("copy `o.hold || !o.ready` ≡ ¬canDispatch");
    expect(f.evidence[1]!.message).toBe("outside every used_by handler (portal, api, batch)");
    expect(dupSitesByFunction(config, r.facts).get("src/kiosk.ts#kioskDispatch")).toBe(2);
  });

  it("finds allow-form copies in helpers, other parameter names and filter callbacks", () => {
    const r = run({
      "src/portal.ts": delegating("portalDispatch"),
      "src/api.ts": delegating("apiDispatch"),
      "src/batch.ts": delegating("batchDispatch"),
      "src/helpers.ts": `import type { Order } from "./orders/types.js";
export function ok(order: Order): boolean { return !order.hold && order.ready; }
export function ready(xs: Order[]): Order[] { return xs.filter((x) => x.ready && !x.hold); }
`,
      "tests/copy.spec.ts": `import type { Order } from "../src/orders/types.js";
export const t = (o: Order) => o.ready && !o.hold;
`,
    });
    expect(r.dup.map((f) => [f.line, f.evidence[0]!.message])).toEqual([
      [2, "copy `!order.hold && order.ready` ≡ canDispatch"],
      [3, "copy `x.ready && !x.hold` ≡ canDispatch"],
    ]);
    expect(r.dup.every((f) => f.cost?.sites === 3)).toBe(true);
  });

  it("does not flag a different condition over the same fields", () => {
    const r = run({
      "src/portal.ts": delegating("portalDispatch"),
      "src/api.ts": inline("apiDispatch", "!o.ready"),
      "src/batch.ts": inline("batchDispatch", "o.ready || !o.hold"),
    });
    expect(r.dup).toEqual([]);
    expect(r.chg.map((f) => [f.file, f.line, f.message, f.evidence[0]!.kind])).toEqual([
      ["src/api.ts", 5, "handler does not use the shared canDispatch", "note"],
      ["src/batch.ts", 5, "handler does not use the shared canDispatch", "note"],
    ]);
  });

  it("flags the handler start when there is no inline condition and no call", () => {
    const r = run({
      "src/portal.ts": delegating("portalDispatch"),
      "src/api.ts": delegating("apiDispatch"),
      "src/batch.ts": `${IMPORTS}
export function batchDispatch(o: Order): Result {
  return dispatch(o);
}
`,
    });
    expect(r.chg).toHaveLength(1);
    expect(r.chg[0]).toMatchObject({
      file: "src/batch.ts",
      line: 5,
      symbol: "src/batch.ts#batchDispatch",
      evidence: [{ kind: "note", message: "no call path to src/orders/policy.ts#canDispatch within 3 calls", loc: { file: "src/orders/policy.ts", line: 3 } }],
      cost: { sites: 1 },
    });
  });

  it("accepts delegation through helpers up to 3 calls, not 4", () => {
    const chain = (n: number) => {
      const fns = Array.from({ length: n }, (_, i) =>
        i === n - 1 ? `function h${i}(o: Order): boolean { return canDispatch(o); }` : `function h${i}(o: Order): boolean { return h${i + 1}(o); }`,
      );
      return `${IMPORTS}
${fns.join("\n")}
export function apiDispatch(o: Order): Result {
  if (!h0(o)) return reject(o);
  return dispatch(o);
}
`;
    };
    const ok = run({ "src/portal.ts": delegating("portalDispatch"), "src/batch.ts": delegating("batchDispatch"), "src/api.ts": chain(2) });
    expect(ok.chg).toEqual([]);
    expect(ok.p.handlers[1]!.delegation).toEqual(["src/api.ts#apiDispatch", "src/api.ts#h0", "src/api.ts#h1", "src/orders/policy.ts#canDispatch"]);
    const far = run({ "src/portal.ts": delegating("portalDispatch"), "src/batch.ts": delegating("batchDispatch"), "src/api.ts": chain(3) });
    expect(far.chg.map((f) => [f.file, f.symbol])).toEqual([["src/api.ts", "src/api.ts#apiDispatch"]]);
  });

  it("flags an inline copy even when the handler also delegates, with the call path", () => {
    const r = run({
      "src/portal.ts": delegating("portalDispatch"),
      "src/batch.ts": delegating("batchDispatch"),
      "src/api.ts": `${IMPORTS}
export function apiDispatch(o: Order): Result {
  if (!canDispatch(o)) return reject(o);
  if (!o.ready || o.hold) return reject(o);
  return dispatch(o);
}
`,
    });
    expect(r.chg).toHaveLength(1);
    expect(r.chg[0]!.message).toBe("handler repeats the shared canDispatch inline");
    expect(r.chg[0]!.evidence.map((e) => e.kind)).toEqual(["equivalence", "path"]);
  });

  it("reports a missing handler in notChecked instead of crashing", () => {
    const r = run({ "src/portal.ts": delegating("portalDispatch"), "src/api.ts": inline("apiDispatch") });
    expect(r.notChecked).toEqual([{ site: "src/batch.ts#batchDispatch", reason: "canDispatch: used_by handler not found" }]);
    expect(r.chg.map((f) => f.file)).toEqual(["src/api.ts"]);
  });

  it("reports a missing policy and an unsupported policy body", () => {
    const missing = run({ "src/orders/policy.ts": "export const x = 1;\n", "src/portal.ts": "export function portalDispatch() {}\n" });
    expect(missing.notChecked).toContainEqual({ site: "src/orders/policy.ts#canDispatch", reason: "canDispatch: policy not found" });
    expect(missing.chg).toEqual([]);
    const spread = run({
      "src/orders/policy.ts": `import type { Order } from "./types.js";
export function canDispatch(o: Order): boolean { if (!o.ready) return false; return !o.hold; }
`,
    });
    expect(spread.notChecked).toContainEqual({ site: "src/orders/policy.ts#canDispatch", reason: "canDispatch: policy body is not a single boolean return" });
  });

  it("sends conditions over more than 12 atoms to notChecked", () => {
    const extra = Array.from({ length: 11 }, (_, i) => `(o as any).f${i}`).join(" && ");
    const r = run({
      "src/portal.ts": delegating("portalDispatch"),
      "src/api.ts": delegating("apiDispatch"),
      "src/batch.ts": delegating("batchDispatch"),
      "src/wide.ts": `import type { Order } from "./orders/types.js";
export function wide(o: Order): boolean { return o.ready && !o.hold && ${extra}; }
`,
    });
    expect(r.notChecked).toEqual([{ site: "src/wide.ts:2", reason: "canDispatch: more than 12 atoms" }]);
    expect(r.dup).toEqual([]);
  });

  it("resolves glob used_by refs, labels them by symbol, and applies severity overrides", () => {
    const cfg = makeConfig({
      canDispatch: { file: "src/orders/policy.ts", used_by: ["src/*.ts#*Dispatch"], severity: { "CHG-002": "high", "DUP-001": "blocker" } },
    });
    const r = run(
      {
        "src/api.ts": inline("apiDispatch"),
        "src/batch.ts": delegating("batchDispatch"),
        "src/jobs/nightly.ts": `import type { Order } from "../orders/types.js";
export const nightly = (o: Order) => (o.ready && !o.hold ? 1 : 0);
`,
      },
      cfg,
    );
    expect(r.p.handlers.map((h) => [h.label, h.fn.id])).toEqual([
      ["apiDispatch", "src/api.ts#apiDispatch"],
      ["batchDispatch", "src/batch.ts#batchDispatch"],
    ]);
    expect(r.chg.map((f) => [f.file, f.severity])).toEqual([["src/api.ts", "high"]]);
    expect(r.dup.map((f) => [f.file, f.severity, f.symbol])).toEqual([["src/jobs/nightly.ts", "blocker", "src/jobs/nightly.ts#nightly"]]);
    const none = makeConfig({ canDispatch: { file: "src/orders/policy.ts", used_by: ["src/nope/*.ts#*"], severity: "low" } });
    expect(run({ "src/api.ts": inline("apiDispatch") }, none).notChecked).toEqual([
      { site: "src/nope/*.ts#*", reason: "canDispatch: used_by pattern matched no handler" },
    ]);
  });

  it("attributes inline copies to the matched handler when two handlers share a label", () => {
    const cfg = makeConfig({ canDispatch: { file: "src/orders/policy.ts", used_by: ["src/*.ts#handle"] } });
    const r = run({ "src/api.ts": delegating("handle"), "src/batch.ts": inline("handle") }, cfg);
    expect(r.p.handlers.map((h) => [h.fn.id, h.sites.map((s) => s.site)])).toEqual([
      ["src/api.ts#handle", []],
      ["src/batch.ts#handle", ["src/batch.ts:6"]],
    ]);
    expect(r.chg.map((f) => [f.file, f.line, f.symbol])).toEqual([["src/batch.ts", 6, "src/batch.ts#handle"]]);
  });

  it("keeps fingerprints free of lines and distinct per occurrence", () => {
    const body = (pad: string) => ({
      "src/portal.ts": delegating("portalDispatch"),
      "src/api.ts": delegating("apiDispatch"),
      "src/batch.ts": delegating("batchDispatch"),
      "src/kiosk.ts": `${pad}import type { Order } from "./orders/types.js";
export function kiosk(o: Order): number {
  if (!o.ready || o.hold) return 1;
  if (!o.ready || o.hold) return 2;
  return 0;
}
`,
    });
    const a = run(body(""));
    const b = run(body("\n\n\n"));
    expect(a.dup).toHaveLength(2);
    expect(new Set(a.dup.map((f) => f.fingerprint)).size).toBe(2);
    expect(b.dup.map((f) => f.fingerprint)).toEqual(a.dup.map((f) => f.fingerprint));
    expect(b.dup.map((f) => f.line)).toEqual(a.dup.map((f) => f.line + 3));
  });

  it("RuleKinds run every policy or the configured one, and the probe hook appends the row", async () => {
    const { dir, facts } = factsFor({ ...BASE, "src/portal.ts": delegating("portalDispatch"), "src/api.ts": inline("apiDispatch"), "src/batch.ts": delegating("batchDispatch") });
    const all = await delegationRule.check(ctxFor(config, facts, dir));
    expect(all).toHaveLength(1);
    expect(await delegationRule.check(ctxFor(config, facts, dir, "other"))).toEqual([]);
    expect(await conditionCloneRule.check(ctxFor(config, facts, dir, "canDispatch"))).toEqual([]);
    expect(delegationRule.configSchema.safeParse({ policy: "canDispatch" }).success).toBe(true);
    const probe: ProbeResult = {
      policy: "canDispatch", canonicalSite: "src/orders/policy.ts:3", columns: ["portal", "api", "batch"],
      oneEdit: { portal: "PASS", api: "FAIL", batch: "PASS" }, matrix: [], sitesNeeded: 2, approximate: false, failures: [],
    };
    const [f] = attachProbeEvidence(all, [probe]);
    expect(f!.evidence.at(-1)).toEqual({ kind: "probe", message: "after 1 edit at src/orders/policy.ts:3: portal PASS, api FAIL, batch PASS" });
    expect(f!.fingerprint).toBe(all[0]!.fingerprint);
  });
});

describe("re-tests of one decision (chains)", () => {
  const fn = (body: string) => `${IMPORTS}
export function helper(o: Order): string {
${body}
}
`;
  const dup = (body: string) => run({ "src/helper.ts": fn(body) });

  it("if / else-if re-test is one site, at the first test, with the re-test line in evidence", () => {
    const r = dup(`  if (o.ready && !o.hold) return "go";
  else if (!(o.ready && !o.hold)) return "stop";
  return "x";`);
    expect(r.dup).toHaveLength(1);
    expect(r.dup[0]).toMatchObject({ line: 6, cost: { sites: 2 } });
    expect(r.dup[0]!.evidence.map((e) => e.message)).toContain("the same decision is re-tested at line 7 of the same chain");
  });

  it("separate if statements stay separate sites", () => {
    const r = dup(`  if (o.ready && !o.hold) return "go";
  if (!(o.ready && !o.hold)) return "stop";
  return "x";`);
    expect(r.dup.map((f) => f.line)).toEqual([6, 7]);
    expect(r.dup[0]!.cost).toEqual({ sites: 3 });
  });

  it("ternary arms of one chain are one site", () => {
    const r = dup(`  return o.ready && !o.hold ? "go" : !(o.ready && !o.hold) ? "stop" : "x";`);
    expect(r.dup).toHaveLength(1);
    expect(r.dup[0]!.evidence.map((e) => e.message).join("\n")).toContain("re-tested at line 6");
  });

  it("only the else spine of a ternary is a chain: C in both arms of another test is two sites", () => {
    const r = dup(`  return o.id === "x" ? (o.ready && !o.hold ? "a" : "b") : (o.ready && !o.hold ? "c" : "d");`);
    expect(r.dup).toHaveLength(2);
    expect(r.dup.every((f) => !f.evidence.some((e) => e.message.includes("re-tested")))).toBe(true);
  });

  it("a const alias of the condition is already unfolded", () => {
    const r = dup(`  const allowed = o.ready && !o.hold;
  if (allowed) return "go";
  return "x";`);
    expect(r.dup.map((f) => f.line)).toEqual([7]);
  });

  it("DUP-002 groups re-tests of a drifted decision the same way", () => {
    const chained = fn(`  if (!o.ready) return "stop";
  else if (o.ready) return "go";
  return "x";`);
    const { facts, dir } = factsFor({ ...BASE, "src/helper.ts": chained });
    const out = driftOutcomes(policySitesIn(config, facts, "canDispatch"), config, facts, dir);
    expect(out).toHaveLength(1);
    expect(out[0]!.finding.line).toBe(6);
    expect(out[0]!.finding.evidence.map((e) => e.message)).toContain("the same decision is re-tested at line 7 of the same chain");
    const split = factsFor({ ...BASE, "src/helper.ts": fn(`  if (!o.ready) return "stop";
  if (o.ready) return "go";
  return "x";`) });
    expect(driftOutcomes(policySitesIn(config, split.facts, "canDispatch"), config, split.facts, split.dir)).toHaveLength(2);
  });
});
