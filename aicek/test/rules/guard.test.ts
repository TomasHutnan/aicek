import { afterAll, describe, expect, it } from "vitest";
import { delegationFindings } from "../../src/rules/own/delegation.js";
import { policyNotChecked, policySitesIn } from "../../src/rules/own/policy.js";
import { cleanupTemps, DISPATCH, factsFor, makeConfig, ORDER_TYPES, POLICY } from "./helpers.js";

afterAll(cleanupTemps);

const IMPORTS = `import { canDispatch } from "./orders/policy.js";
import { dispatch, reject } from "./orders/dispatch.js";
import type { Order, Result } from "./orders/types.js";
const log = (s: string): void => { void s; };
const audit = (o: Order): void => { void o; };
`;
const config = makeConfig({ canDispatch: { file: "src/orders/policy.ts", used_by: { portal: "src/portal.ts#portalDispatch" } } });

function run(body: string, extra = "") {
  const { facts, dir } = factsFor({
    "src/orders/types.ts": ORDER_TYPES,
    "src/orders/dispatch.ts": DISPATCH,
    "src/orders/policy.ts": POLICY,
    "src/portal.ts": `${IMPORTS}${extra}\nexport function portalDispatch(o: Order): Result {\n${body}\n}\n`,
  });
  const p = policySitesIn(config, facts, "canDispatch");
  return { chg: delegationFindings(p, dir), notChecked: policyNotChecked(config, facts, dir) };
}
const msgs = (r: ReturnType<typeof run>) => r.chg.map((f) => `${f.line}: ${f.message}`);

describe("CHG-002 guard check: fake fixes", () => {
  it("flags a policy result that is ignored", () => {
    const r = run(`  canDispatch(o);\n  return dispatch(o);`);
    expect(msgs(r)).toEqual(["8: handler calls canDispatch but ignores the result"]);
    expect(r.chg[0]!.symbol).toBe("src/portal.ts#portalDispatch");
    expect(r.notChecked).toEqual([]);
  });
  it("flags a const alias that is never used", () => {
    expect(msgs(run(`  const ok = canDispatch(o);\n  return dispatch(o);`))).toEqual(["8: handler calls canDispatch but ignores the result"]);
  });
  it("flags work done before the alias is checked", () => {
    const r = run(`  const ok = canDispatch(o);\n  dispatch(o);\n  if (!ok) return reject(o);\n  return reject(o);`);
    expect(msgs(r)).toEqual(["8: dispatch(o) at src/portal.ts:9 runs before the canDispatch check"]);
  });
  it("flags a check that controls nothing relevant", () => {
    const r = run(`  if (canDispatch(o)) log("ok");\n  return dispatch(o);`);
    expect(msgs(r)).toEqual(["8: dispatch(o) at src/portal.ts:9 runs whichever way the canDispatch check goes"]);
    expect(r.chg[0]!.fix).toContain("return early");
  });
  it("flags a subject call placed before an early-return guard", () => {
    const r = run(`  audit(o);\n  if (!canDispatch(o)) return reject(o);\n  return dispatch(o);`);
    expect(msgs(r)).toEqual(["9: audit(o) at src/portal.ts:8 runs before the canDispatch check"]);
  });
  it("fingerprints do not depend on line numbers", () => {
    const a = run(`  canDispatch(o);\n  return dispatch(o);`).chg[0]!.fingerprint;
    const b = run(`\n\n  canDispatch(o);\n  return dispatch(o);`).chg[0]!.fingerprint;
    expect(a).toBe(b);
  });
});

describe("CHG-002 guard check: clean shapes", () => {
  const clean: [string, string][] = [
    ["early return (demo portal)", `  if (!canDispatch(o)) return reject(o);\n  return dispatch(o);`],
    ["positive if with else", `  if (canDispatch(o)) { return dispatch(o); } else { return reject(o); }`],
    ["positive if then fallthrough reject", `  if (canDispatch(o)) return dispatch(o);\n  return reject(o);`],
    ["ternary", `  return canDispatch(o) ? dispatch(o) : reject(o);`],
    ["negated ternary", `  return !canDispatch(o) ? reject(o) : dispatch(o);`],
    ["const alias then if", `  const ok = canDispatch(o);\n  if (!ok) return reject(o);\n  return dispatch(o);`],
    ["const alias in ternary", `  const ok = canDispatch(o);\n  return ok ? dispatch(o) : reject(o);`],
    ["short-circuit", `  return canDispatch(o) && o.id ? dispatch(o) : reject(o);`],
    ["unrelated work before the guard", `  log("start");\n  if (!canDispatch(o)) return reject(o);\n  return dispatch(o);`],
    ["returned verdict", `  return (canDispatch(o) ? "y" : "n") === "y" ? dispatch(o) : reject(o);`],
  ];
  for (const [name, body] of clean) {
    it(name, () => {
      const r = run(body);
      expect(msgs(r)).toEqual([]);
      expect(r.notChecked).toEqual([]);
    });
  }
});

describe("CHG-002 guard check: helper frames", () => {
  const helper = (body: string) => `function check(o: Order): Result {\n${body}\n}\n`;
  it("clean when the helper guards", () => {
    const r = run(`  return check(o);`, helper(`  if (!canDispatch(o)) return reject(o);\n  return dispatch(o);`));
    expect(msgs(r)).toEqual([]);
    expect(r.notChecked).toEqual([]);
  });
  it("flags a fake in the helper, attributed to the handler with the path", () => {
    const r = run(`  return check(o);`, helper(`  canDispatch(o);\n  return dispatch(o);`));
    expect(r.chg).toHaveLength(1);
    const f = r.chg[0]!;
    expect(f.symbol).toBe("src/portal.ts#portalDispatch");
    expect(f.message).toBe("helper check calls canDispatch but ignores the result");
    expect(f.line).toBe(7);
    expect(f.evidence.some((e) => e.kind === "path" && e.message.includes("portalDispatch → src/portal.ts#check"))).toBe(true);
  });
});

describe("CHG-002 guard check: declared limits", () => {
  const unchecked: [string, string][] = [
    ["guard inside a loop", `  for (const _ of [1]) { if (!canDispatch(o)) return reject(o); }\n  return dispatch(o);`],
    ["guard inside try", `  try { if (!canDispatch(o)) return reject(o); } finally { log("x"); }\n  return dispatch(o);`],
    ["guard in a callback", `  const r = [o].map((x) => canDispatch(x));\n  return r[0] ? dispatch(o) : reject(o);`],
    ["guard passed on as a value", `  log(String(canDispatch(o)));\n  return dispatch(o);`],
  ];
  for (const [name, body] of unchecked) {
    it(`${name}: notChecked, no finding`, () => {
      const r = run(body);
      expect(msgs(r)).toEqual([]);
      expect(r.notChecked).toHaveLength(1);
      expect(r.notChecked[0]!.reason).toContain("CHG-002 canDispatch: guard in portalDispatch not analysed");
    });
  }
});

describe("CHG-002 guard check: verdict must change the outcome", () => {
  const indep = (body: string, text: string) => {
    const r = run(body);
    expect(r.chg.map((f) => f.message)).toEqual([`the canDispatch result can't change the outcome of \`${text}\``]);
  };
  it("flags `|| true` in an if", () => indep(`  if (canDispatch(o) || true) return dispatch(o);\n  return reject(o);`, "canDispatch(o) || true"));
  it("flags `|| true` in a return", () => indep(`  return canDispatch(o) || true ? dispatch(o) : reject(o);`, "canDispatch(o) || true"));
  it("flags `false &&`", () => indep(`  if (false && canDispatch(o)) return reject(o);\n  return dispatch(o);`, "false && canDispatch(o)"));
  it("flags a truthy literal after ||", () => indep(`  if (canDispatch(o) || "yes") return dispatch(o);\n  return reject(o);`, 'canDispatch(o) || "yes"'));
  it("flags `x || !x` style via an alias", () => indep(`  const ok = canDispatch(o) || true;\n  return ok ? dispatch(o) : reject(o);`, "canDispatch(o) || true"));
  it("flags `void canDispatch(o)` and the comma operator as ignored", () => {
    expect(msgs(run(`  void canDispatch(o);\n  return dispatch(o);`))).toEqual(["8: handler calls canDispatch but ignores the result"]);
    expect(msgs(run(`  if ((canDispatch(o), true)) return dispatch(o);\n  return reject(o);`))).toEqual(["8: handler calls canDispatch but ignores the result"]);
  });
  it("accepts conditions that depend on the verdict", () => {
    for (const body of [
      `  if (o.id && canDispatch(o)) return dispatch(o);\n  return reject(o);`,
      `  if (!canDispatch(o) || o.hold) return reject(o);\n  return dispatch(o);`,
      `  return (canDispatch(o) ?? false) ? dispatch(o) : reject(o);`,
    ]) {
      const r = run(body);
      expect(msgs(r)).toEqual([]);
      expect(r.notChecked).toEqual([]);
    }
  });
  it("never passes `x ?? canDispatch(o)` or an optional call as a plain pass", () => {
    const r = run(`  if (o.id ?? canDispatch(o)) return dispatch(o);\n  return reject(o);`);
    expect(r.notChecked).toHaveLength(1);
    expect(msgs(r)).toEqual([]);
    const q = run(`  if (canDispatch?.(o) || true) return dispatch(o);\n  return reject(o);`);
    expect(q.chg.length + q.notChecked.length).toBeGreaterThan(0);
  });
  it("flags a subject call in the test before the verdict", () => {
    expect(msgs(run(`  if (audit(o) || !canDispatch(o)) return reject(o);\n  return dispatch(o);`)).join()).toContain("audit(o)");
  });
});

describe("CHG-002 guard check: work inside the guard test", () => {
  it("flags work that runs when the verdict says no", () => {
    expect(msgs(run(`  if (canDispatch(o) || dispatch(o)) return reject(o);\n  return reject(o);`))).toEqual([
      "8: dispatch(o) at src/portal.ts:8 runs when canDispatch says no",
    ]);
    expect(msgs(run(`  if (!canDispatch(o) && dispatch(o)) return reject(o);\n  return reject(o);`))).toEqual([
      "8: dispatch(o) at src/portal.ts:8 runs when canDispatch says no",
    ]);
  });
  it("accepts work evaluated only when the verdict says yes", () => {
    const r = run(`  if (canDispatch(o) && dispatch(o).status === "dispatched") return dispatch(o);\n  return reject(o);`);
    expect(msgs(r)).toEqual([]);
    expect(r.notChecked).toEqual([]);
    expect(msgs(run(`  if (!canDispatch(o) || reject(o)) return reject(o);\n  return dispatch(o);`))).toEqual([]);
  });
  it("is notChecked for a call in an unsupported part of the test", () => {
    const r = run(`  if (canDispatch(o) && (o.id ? dispatch(o) : reject(o))) return reject(o);\n  return reject(o);`);
    expect(msgs(r)).toEqual([]);
    expect(r.notChecked).toHaveLength(1);
  });
});
