/**
 * The extension slots (registry entries, policy stage, probe stage) with stubs that replay golden
 * values: plugged in through `stages`, the engine must produce the full, unmasked goldens. This pins
 * what W3 (policy rules) and W4 (probe) have to deliver and how the engine merges it.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadConfig } from "../../src/config/load.js";
import {
  analysedFiles, attachProbeEvidence, buildReport, DEFAULT_REGISTRY, KIND, planRules, probeRowMessage,
  type PolicyRuleConfig, type ProbeStage, type Registry, type Stages,
} from "../../src/engine.js";
import { fingerprint } from "../../src/report/assemble.js";
import type { Finding, RuleKind } from "../../src/types.js";
import { assertMatchesGolden, loadGolden } from "../golden/compare.js";
import { ROOT, goldenPath, makeDemo, type DemoRepo } from "./demo.js";

let demo: DemoRepo;
beforeAll(() => {
  demo = makeDemo();
}, 120_000);
afterAll(() => demo?.cleanup());

/** CHG-002 stub: the golden's CHG-002 findings whose file exists in ctx.head, without the probe row (the engine adds it). */
function delegationStub(branch: string): RuleKind<PolicyRuleConfig> {
  const golden = loadGolden(goldenPath(branch)).findings.filter((f) => f.rule === "CHG-002");
  return {
    kind: KIND.delegation,
    version: "stub",
    configSchema: z.strictObject({ policy: z.string() }),
    async check(ctx) {
      return golden
        .filter((f) => f.subject === ctx.rule.config.policy && ctx.head.files.includes(f.file))
        .map((f): Finding => ({
          ...f,
          severity: ctx.rule.severity,
          evidence: f.evidence.filter((e) => e.kind !== "probe"),
          fingerprint: fingerprint("CHG-002", f.symbol ?? f.file, "stub", 0),
        }));
    },
  };
}

const noFindings: RuleKind<PolicyRuleConfig> = {
  kind: KIND.conditionClone,
  version: "stub",
  configSchema: z.strictObject({ policy: z.string() }),
  check: async () => [],
};

function stages(branch: string): Partial<Stages> {
  const golden = loadGolden(goldenPath(branch));
  const registry: Registry = new Map([
    ...DEFAULT_REGISTRY,
    [KIND.delegation, { rule: delegationStub(branch), scope: "state" as const }],
    [KIND.conditionClone, { rule: noFindings, scope: "state" as const }],
    [KIND.astGrep, { rule: { ...noFindings, kind: KIND.astGrep, configSchema: z.any() }, scope: "state" as const, deps: { "@ast-grep/cli": "0.51.1" } }],
    [KIND.dependencyCruiser, { rule: { ...noFindings, kind: KIND.dependencyCruiser, configSchema: z.any() }, scope: "state" as const, deps: { "dependency-cruiser": "18.9.0" } }],
  ]);
  const copies = new Map(golden.findings.filter((f) => f.cost && f.symbol).map((f) => [f.symbol!, f.cost!.sites]));
  const probe: ProbeStage = async (input) => {
    expect(input.findings.map((f) => f.rule)).toEqual(golden.findings.map((f) => f.rule));
    return { probes: golden.probes, findings: [], notChecked: [], deps: { vitest: "5.1.2" } };
  };
  return {
    registry,
    policy: {
      dupSites: (_cfg, facts) => new Map([...copies].filter(([id]) => facts.functions.some((fn) => fn.id === id))),
      dupPolicies: (_cfg, facts) => new Map([...copies.keys()].filter((id) => facts.functions.some((fn) => fn.id === id)).map((id) => [id, "canDispatch"])),
      notChecked: () => [],
    },
    probe,
  };
}

describe.each(["patch-a", "patch-b"])("slots on main..%s", (branch) => {
  it("stubbed policy rules and probe give the full golden", async () => {
    const { report } = await buildReport({
      repoRoot: demo.repo,
      target: { mode: "diff", base: "main", head: branch },
      cacheRoot: join(demo.tmp, "aicek"),
      stages: stages(branch),
    });
    assertMatchesGolden(report, goldenPath(branch));
  }, 120_000);
});

describe("engine helpers", () => {
  const { config } = loadConfig("aicek.yml", { content: readFileSync(join(ROOT, "demo", "base", "aicek.yml"), "utf8") });

  it("plans rules in config order; GATE-001 and the TST rules only in diff mode", () => {
    const gate = { configPath: "aicek.yml" };
    const ids = (mode: "diff" | "at") => planRules(config, { mode, gateSev: "blocker", gate }).map((p) => `${p.instance.id}@${p.source}`);
    expect(ids("diff")).toEqual([
      "CHG-002@policies.canDispatch", "DUP-001@policies.canDispatch", "DUP-002@policies.canDispatch",
      "no-console@conventions.no-console", "layers@conventions.layers", "service-naming@conventions.service-naming",
      "TST-001@builtins.test_tampering", "TST-006@builtins.empty_tests", "TST-005@builtins.diff_coverage",
      "GATE-001@builtins.gate_integrity",
    ]);
    expect(ids("at")).toEqual(ids("diff").slice(0, 6));
    expect(planRules(config, { mode: "diff", gateSev: null, gate }).map((p) => p.instance.id)).not.toContain("GATE-001");
  });

  it("selects (source − exclude) ∪ tests", () => {
    const cfg = { ...config, exclude: ["src/legacy/**"] };
    expect(analysedFiles(cfg, ["README.md", "src/a.ts", "src/legacy/x.ts", "tests/a.spec.ts", "tests/requirements/label.req.ts"])).toEqual(["src/a.ts", "tests/a.spec.ts"]);
  });

  it("attaches the one-edit probe row to CHG-002 findings of the same policy", () => {
    const g = loadGolden(goldenPath("patch-b"));
    const p = g.probes[0]!;
    expect(probeRowMessage(p)).toBe("after 1 edit at src/orders/policy.ts:3: portal PASS, api FAIL, batch FAIL");
    const bare = g.findings.map((f) => ({ ...f, evidence: f.evidence.filter((e) => e.kind !== "probe") }));
    expect(attachProbeEvidence(bare, g.probes)).toEqual(g.findings);
    expect(attachProbeEvidence([{ ...bare[0]!, rule: "DUP-001" }], g.probes)[0]!.evidence).toHaveLength(1);
  });
});
