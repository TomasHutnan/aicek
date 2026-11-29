/**
 * Golden-driven: builds the demo repo with scripts/make-demo-repo.sh, extracts facts for main and each
 * patch branch, runs CHG-002 and DUP-001 and compares with the golden reports' findings.
 *
 * The goldens' `probe` evidence rows are added by the engine from the probe result (attachProbeEvidence),
 * so they are filtered out of the golden before comparing; a second check feeds the golden probe back
 * through attachProbeEvidence and compares the full findings. Fingerprints are masked ("<hash>").
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadConfig } from "../../src/config/load.js";
import type { AicekConfig } from "../../src/config/schema.js";
import { extractFacts } from "../../src/facts/index.js";
import { conditionCloneRule } from "../../src/rules/own/condition-clone.js";
import { attachProbeEvidence, delegationRule } from "../../src/rules/own/delegation.js";
import { dupSitesByFunction, policyNotChecked, policySites } from "../../src/rules/own/policy.js";
import { emptyFacts, type Facts, type Finding, type Report, type RuleContext } from "../../src/types.js";
import { sortFindings } from "../../src/report/assemble.js";
import { listFiles } from "../facts/helpers.js";
import { cleanupTemps, tempDir, writeFiles } from "./helpers.js";

const here = fileURLToPath(new URL(".", import.meta.url));
const root = resolve(here, "../../..");

interface Side {
  dir: string;
  facts: Facts;
  config: AicekConfig;
}
const sides = new Map<string, Side>();
let repo = "";

function snapshot(branch: string): Side {
  const dir = join(tempDir("aicek-golden-snap-"), branch);
  mkdirSync(dir);
  const tar = execFileSync("git", ["-C", repo, "archive", branch], { maxBuffer: 1 << 26 });
  execFileSync("tar", ["xf", "-", "-C", dir], { input: tar });
  const facts = extractFacts(dir, listFiles(dir), { ref: branch, treeHash: branch });
  return { dir, facts, config: loadConfig(join(dir, "aicek.yml")).config };
}

beforeAll(() => {
  repo = join(tempDir("aicek-golden-repo-"), "demo");
  execFileSync("bash", [join(root, "scripts/make-demo-repo.sh"), "--skip-lock", repo], { stdio: "pipe" });
  for (const b of ["main", "patch-a", "patch-b"]) sides.set(b, snapshot(b));
}, 120_000);
afterAll(cleanupTemps);

function ctx(head: Side, base: Side): RuleContext<{ policy?: string }> {
  return { rule: { id: "x", severity: "blocker", config: {} }, config: head.config, base: base.facts, head: head.facts, baseDir: base.dir, headDir: head.dir, diff: [], checked: [] };
}

async function policyFindings(c: RuleContext<{ policy?: string }>): Promise<Finding[]> {
  return sortFindings([...(await delegationRule.check(c)), ...(await conditionCloneRule.check(c))]);
}

const golden = (name: string): Report => JSON.parse(readFileSync(join(here, "../golden", `${name}.report.json`), "utf8")) as Report;
const policyRules = new Set(["CHG-002", "DUP-001"]);
const goldenFindings = (r: Report) => r.findings.filter((f) => policyRules.has(f.rule));
const masked = (fs: Finding[]) => fs.map((f) => ({ ...f, fingerprint: /^[0-9a-f]{64}$/.test(f.fingerprint) ? "<hash>" : f.fingerprint }));
const withoutProbe = (fs: Finding[]) => fs.map((f) => ({ ...f, evidence: f.evidence.filter((e) => e.kind !== "probe") }));

describe.each(["patch-a", "patch-b"])("demo %s against its golden report", (branch) => {
  it("matches the golden findings (probe rows filtered)", async () => {
    const actual = await policyFindings(ctx(sides.get(branch)!, sides.get("main")!));
    expect(masked(actual)).toEqual(withoutProbe(goldenFindings(golden(branch))));
  });

  it("matches the golden findings exactly once the golden probe row is attached", async () => {
    const g = golden(branch);
    const actual = attachProbeEvidence(await policyFindings(ctx(sides.get(branch)!, sides.get("main")!)), g.probes);
    expect(masked(actual)).toEqual(goldenFindings(g));
  });

  it("has no notChecked entries and the golden's site list", () => {
    const s = sides.get(branch)!;
    expect(policyNotChecked(s.config, s.facts)).toEqual(golden(branch).notChecked);
    const p = policySites({ config: s.config, head: s.facts }, "canDispatch");
    const probe = golden(branch).probes[0]!;
    expect(p.sites.map((x) => x.site)).toEqual(probe.matrix.map((m) => m.site));
    expect(p.canonicalSite?.site).toBe(probe.canonicalSite);
    expect(p.handlers.map((h) => h.label)).toEqual(probe.columns);
  });
});

describe("demo base and score inputs", () => {
  it("main has no findings and no copies", async () => {
    const m = sides.get("main")!;
    expect(await policyFindings(ctx(m, { dir: m.dir, facts: emptyFacts(), config: m.config }))).toEqual([]);
    // main has no api/batch handlers: reported, not crashed
    expect(policyNotChecked(m.config, m.facts).map((n) => n.site)).toEqual(["src/api.ts#apiDispatch", "src/batch.ts#batchDispatch"]);
  });

  it("gives the score dup/sites per copying function (patch B: 3 sites each)", () => {
    const b = sides.get("patch-b")!;
    expect([...dupSitesByFunction(b.config, b.facts)]).toEqual([
      ["src/api.ts#apiDispatch", 3],
      ["src/batch.ts#batchDispatch", 3],
    ]);
    const a = sides.get("patch-a")!;
    expect(dupSitesByFunction(a.config, a.facts).size).toBe(0);
  });

  it("a fourth entry point copying the condition on top of patch A is DUP-001", async () => {
    const a = sides.get("patch-a")!;
    const dir = join(tempDir("aicek-golden-kiosk-"), "kiosk");
    execFileSync("cp", ["-r", a.dir, dir]);
    writeFiles(dir, {
      "src/kiosk.ts": `import { dispatch, reject } from "./orders/dispatch.js";
import type { Order, Result } from "./orders/types.js";

export function kioskDispatch(order: Order): Result {
  if (order.hold || !order.ready) return reject(order);
  return dispatch(order);
}
`,
    });
    const facts = extractFacts(dir, listFiles(dir), { ref: "kiosk", treeHash: "kiosk" });
    const found = await policyFindings(ctx({ dir, facts, config: a.config }, sides.get("main")!));
    expect(found.map((f) => [f.rule, f.severity, f.file, f.line, f.symbol, f.cost, f.evidence[0]!.message])).toEqual([
      ["DUP-001", "high", "src/kiosk.ts", 5, "src/kiosk.ts#kioskDispatch", { sites: 2 }, "copy `order.hold || !order.ready` ≡ ¬canDispatch"],
    ]);
  });
});
