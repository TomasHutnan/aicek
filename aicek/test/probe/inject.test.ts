import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { extractFacts } from "../../src/facts/index.js";
import { bindRequirement, injectedText, Injector, type ProbeSite } from "../../src/probe/inject.js";
import type { ConditionFact } from "../../src/types.js";

const DIR = fileURLToPath(new URL("../fixtures/probe/shapes/", import.meta.url));
const FILE = "src/shapes.ts";
const REQ = "$subject.shippingLabel != null";
const facts = extractFacts(DIR, [FILE, "src/types.ts"], { ref: "x", treeHash: "t" });

const siteOf = (c: ConditionFact): ProbeSite => ({ file: c.loc.file, line: c.loc.line, column: c.loc.column, conditionId: c.id });
const condIn = (fn: string, i = 0): ConditionFact => {
  const c = facts.conditions.filter((x) => x.inFunction === `${FILE}#${fn}`)[i];
  if (!c) throw new Error(`no condition in ${fn}`);
  return c;
};

describe("text helpers", () => {
  it("parenthesises the subject", () => {
    expect(bindRequirement(REQ, "o")).toBe("(o).shippingLabel != null");
    expect(bindRequirement(REQ, "a ?? b")).toBe("(a ?? b).shippingLabel != null");
    expect(bindRequirement("$subject.a && $subject.b", "job.order")).toBe("(job.order).a && (job.order).b");
  });
  it("rewrites by direction (golden strings)", () => {
    expect(injectedText("o.ready && !o.hold", "allow", "(o).shippingLabel != null")).toBe("(o.ready && !o.hold) && ((o).shippingLabel != null)");
    expect(injectedText("!o.ready || o.hold", "reject", "(o).shippingLabel != null")).toBe("(!o.ready || o.hold) || !((o).shippingLabel != null)");
  });
});

describe("Injector.analyse", () => {
  const inj = new Injector(DIR);
  const analyse = (fn: string, policy: string | null = "canDispatch", i = 0) => inj.analyse(siteOf(condIn(fn, i)), REQ, policy);

  it.each([
    ["canDispatch", "allow", "o", "(o.ready && !o.hold) && ((o).shippingLabel != null)"],
    ["viaReturnFalse", "reject", "o", "(!o.ready || o.hold) || !((o).shippingLabel != null)"],
    ["viaThrow", "reject", "job.order", "(!job.order.ready || job.order.hold) || !((job.order).shippingLabel != null)"],
    ["viaContinue", "reject", "o", "(!o.ready || o.hold) || !((o).shippingLabel != null)"],
    ["viaStatus", "reject", "o", "(!o.ready || o.hold) || !((o).shippingLabel != null)"],
    ["viaAllowIf", "allow", "o", "(o.ready && !o.hold) && ((o).shippingLabel != null)"],
    ["viaElse", "allow", "o", "(o.ready && !o.hold) && ((o).shippingLabel != null)"],
    ["viaFilter", "allow", "o", "(o.ready && !o.hold) && ((o).shippingLabel != null)"],
    ["viaSome", "allow", "o", "(o.ready && !o.hold) && ((o).shippingLabel != null)"],
    ["viaNullish", "reject", "a ?? b", "(!(a ?? b).ready) || !((a ?? b).shippingLabel != null)"],
    ["viaTernary", "reject", "o", "(!o.ready || o.hold) || !((o).shippingLabel != null)"],
  ])("%s → %s", (fn, direction, subject, injected) => {
    // viaSome's first condition is the boolean `return os.some(…)` itself.
    const a = analyse(fn, "canDispatch", fn === "viaSome" ? 1 : 0);
    expect(a).toMatchObject({ ok: true, direction, subject, injected });
  });

  it("a boolean return outside the policy has unknown direction", () => {
    expect(analyse("helper")).toMatchObject({ ok: false, reason: "unknown direction" });
    expect(analyse("canDispatch", null)).toMatchObject({ ok: false, reason: "unknown direction" });
  });
  it("an if whose paths don't reject has unknown direction", () => {
    expect(analyse("unknownIf")).toMatchObject({ ok: false, reason: "unknown direction" });
  });
  it("a destructured parameter has no subject", () => {
    expect(analyse("destructured", "destructured")).toMatchObject({ ok: false, reason: "no subject: destructured parameter" });
  });
  it("a position without a condition is an unsupported shape", () => {
    const a = inj.analyse({ file: FILE, line: 1, column: 1, conditionId: `${FILE}:1:1` }, REQ, null);
    expect(a).toMatchObject({ ok: false, key: `${FILE}:1`, reason: expect.stringMatching(/^unsupported site shape/) });
  });
});

describe("Injector.render", () => {
  const original = readFileSync(join(DIR, FILE), "utf8");

  it("returns the edited text and leaves the file on disk and in memory unchanged", () => {
    const inj = new Injector(DIR);
    const a = inj.analyse(siteOf(condIn("viaReturnFalse")), REQ, null);
    if (!a.ok) throw new Error(a.reason);
    const r = inj.render([a]);
    if (!r.ok) throw new Error(r.reason);
    expect(r.files.get(FILE)).toBe(original.replace("if (!o.ready || o.hold) return false;", "if ((!o.ready || o.hold) || !((o).shippingLabel != null)) return false;"));
    expect(readFileSync(join(DIR, FILE), "utf8")).toBe(original);
    expect(inj.project.getSourceFileOrThrow(join(DIR, FILE)).getFullText()).toBe(original);
  });

  it("applies several sites in one file together", () => {
    const inj = new Injector(DIR);
    const a = inj.analyse(siteOf(condIn("canDispatch")), REQ, "canDispatch");
    const b = inj.analyse(siteOf(condIn("viaReturnFalse")), REQ, null);
    if (!a.ok || !b.ok) throw new Error("not ok");
    const r = inj.render([a, b]);
    if (!r.ok) throw new Error(r.reason);
    const text = r.files.get(FILE)!;
    expect(text).toContain("{ return (o.ready && !o.hold) && ((o).shippingLabel != null); }");
    expect(text).toContain("if ((!o.ready || o.hold) || !((o).shippingLabel != null)) return false;");
  });

  it("refuses nested sites instead of dropping the inner edit", () => {
    const inj = new Injector(DIR);
    const outer = inj.analyse(siteOf(condIn("nestedSites", 0)), REQ, null);
    if (!outer.ok) throw new Error(outer.reason);
    // The inner ternary has no direction of its own; build its prepared edit by hand: render only uses site, original and injected.
    const inner = { ...outer, site: siteOf(condIn("nestedSites", 1)), original: "o.ready && !o.hold", injected: "(o.ready && !o.hold) && ((o).shippingLabel != null)" };
    expect(inj.render([outer, inner])).toEqual({ ok: false, reason: "nested sites can't be injected together" });
    expect(inj.render([inner]).ok).toBe(true);
  });

  it("marks an edit that doesn't type-check as not injectable", () => {
    const inj = new Injector(DIR);
    const a = inj.analyse(siteOf(condIn("viaReturnFalse")), "$subject.nope != null", null);
    if (!a.ok) throw new Error(a.reason);
    const r = inj.render([a]);
    expect(r).toMatchObject({ ok: false, reason: expect.stringMatching(/^not injectable: 2339:Property 'nope' does not exist/) });
    expect(inj.project.getSourceFileOrThrow(join(DIR, FILE)).getFullText()).toBe(original);
  });
});
