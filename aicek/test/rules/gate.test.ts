import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { configHash } from "../../src/config/hash.js";
import { loadConfig } from "../../src/config/load.js";
import { canonicalRepoPath, protectedFiles, protectedPatterns, unionPatterns } from "../../src/config/protected.js";
import { ConfigError } from "../../src/errors.js";
import { approvedHash, gateIntegrity, gateSeverity, type GateRuleConfig } from "../../src/rules/own/gate.js";
import { diffConfigs, parseSide } from "../../src/rules/own/config-diff.js";
import { emptyFacts, type ChangedFile, type Finding, type RuleContext } from "../../src/types.js";

/** demo/base/aicek.yml, the config on main of the demo repo. */
const BASE = readFileSync(new URL("../../../demo/base/aicek.yml", import.meta.url), "utf8");
/** demo/patches/edit-config.diff applied: the `batch` used_by entry removed. */
const EDIT_CONFIG = BASE.replace("      batch:  src/batch.ts#batchDispatch\n", "");
const GOLDEN = JSON.parse(readFileSync(new URL("../golden/edit-config.report.json", import.meta.url), "utf8")) as { findings: Finding[] };

/** headText null: no aicek.yml at head (headDir doesn't exist, so the rule reads nothing). */
function ctx(baseText: string | null, headText: string | null, diff: ChangedFile[], extra: Partial<GateRuleConfig> = {}): RuleContext<GateRuleConfig> {
  const config = loadConfig("aicek.yml", { content: headText ?? BASE }).config;
  const texts = { baseConfigText: baseText, ...(headText !== null ? { headConfigText: headText } : {}) };
  return {
    rule: { id: "GATE-001", severity: "blocker", config: { configPath: "aicek.yml", ...texts, ...extra } },
    config,
    base: emptyFacts("base"),
    head: emptyFacts("head"),
    baseDir: "/nonexistent/base",
    headDir: "/nonexistent/head",
    diff,
    checked: [],
  };
}

const modified = (path: string): ChangedFile => ({ path, status: "modified" });
const withoutFingerprint = (f: Finding) => {
  const { fingerprint: _, ...rest } = f;
  return rest;
};

describe("GATE-001 config diff", () => {
  it("matches the golden edit-config finding exactly", async () => {
    const findings = await gateIntegrity.check(ctx(BASE, EDIT_CONFIG, [modified("aicek.yml")]));
    expect(findings.map(withoutFingerprint)).toEqual(GOLDEN.findings.map(withoutFingerprint));
    expect(findings[0]!.fingerprint).toMatch(/^[0-9a-f]{64}$/);
  });

  it("places a removal at the nearest surviving head key and quotes the base text", () => {
    const [c, ...rest] = diffConfigs(parseSide(BASE), parseSide(EDIT_CONFIG));
    expect(rest).toEqual([]);
    expect(c).toMatchObject({ op: "removed", path: ["policies", "canDispatch", "used_by", "batch"], line: 11, column: 5, snippet: "batch:  src/batch.ts#batchDispatch" });
  });

  it("describes severity, convention, builtins and gate changes before vs. after", async () => {
    const head = BASE.replace("severity: low", "severity: info")
      .replace("test_tampering: blocker", "test_tampering: false")
      .replace("fail_on: blocker", "fail_on: high")
      .replace("    experiment:", "    severity: { CHG-002: low }\n    experiment:")
      .replace('protected: [".github/workflows/**"]', "protected: []");
    const [f] = await gateIntegrity.check(ctx(BASE, head, [modified("aicek.yml")]));
    const msgs = f!.evidence.map((e) => e.message);
    expect(msgs).toEqual([
      "added policies.canDispatch.severity",
      "changed conventions.no-console.severity: low → info",
      "changed builtins.test_tampering: blocker → false",
      'removed builtins.protected item ".github/workflows/**"',
      "changed gate.fail_on: blocker → high",
      "canDispatch CHG-002: before blocker; after low",
      "convention no-console: before low (ast-grep rules/no-console.yml); after info (ast-grep rules/no-console.yml)",
      "TST-001: before blocker; after off",
      "gate fails on: before blocker; after high",
    ]);
    expect(f!.line).toBe(15); // the added severity key, the first change at head
    const prot = f!.evidence.find((e) => e.message.startsWith("removed builtins.protected"));
    expect(prot?.loc).toEqual({ file: "aicek.yml", line: 47, column: 3 });
    expect(prot?.snippet).toBe('".github/workflows/**"');
  });

  it("reports a removed policy and its handlers", async () => {
    const head = BASE.replace(/  canDispatch:\n(    .*\n|\n)*?(?=conventions:)/, "  {}\n\n");
    const findings = await gateIntegrity.check(ctx(BASE, head.replace("policies:\n  {}", "policies: {}"), [modified("aicek.yml")]));
    const msgs = findings[0]!.evidence.map((e) => e.message);
    expect(msgs).toContain("removed policies.canDispatch");
    expect(msgs).toContain("canDispatch handlers checked: before portal, api, batch; after none (policy removed)");
  });

  it("notes a comment-only edit", async () => {
    const [f] = await gateIntegrity.check(ctx(BASE, BASE + "# reviewed\n", [modified("aicek.yml")]));
    expect(f!.severity).toBe("blocker");
    expect(f!.line).toBe(1);
    expect(f!.evidence.map((e) => e.message)).toEqual(["no value changed (comments or formatting only)"]);
  });
});

describe("GATE-001 protected set", () => {
  it("derives the golden protected set", () => {
    const pats = protectedPatterns(parseSide(BASE).raw);
    expect(pats.map((p) => p.pattern)).toEqual(["aicek.yml", "tests/requirements/label.req.ts", ".dependency-cruiser.cjs", "rules/no-console.yml", "rules/service-naming.yml", ".github/workflows/**"]);
    expect(protectedFiles(pats, ["src/api.ts", ".github/workflows/ci.yml", "tests/portal.spec.ts"])).toEqual([
      ".dependency-cruiser.cjs",
      ".github/workflows/ci.yml",
      "aicek.yml",
      "rules/no-console.yml",
      "rules/service-naming.yml",
      "tests/requirements/label.req.ts",
    ]);
  });

  it("does not protect policy or handler files", async () => {
    const findings = await gateIntegrity.check(ctx(BASE, BASE, [modified("src/api.ts"), modified("src/orders/policy.ts"), { path: "src/batch.ts", status: "added" }]));
    expect(findings).toEqual([]);
  });

  it("still flags a rule file whose reference the same PR removes (union of base and head)", async () => {
    const head = BASE.replace(/  no-console:\n    uses: ast-grep\n    rule: rules\/no-console.yml\n    severity: low\n/, "");
    const findings = await gateIntegrity.check(ctx(BASE, head, [modified("aicek.yml"), modified("rules/no-console.yml")]));
    expect(findings.map((f) => [f.file, f.line, f.severity])).toEqual([
      ["aicek.yml", 19, "blocker"],
      ["rules/no-console.yml", 1, "blocker"],
    ]);
    expect(findings[1]!.message).toBe("PR changes a gate-protected file; held until approved");
    expect(findings[1]!.evidence[0]!.message).toBe("rules/no-console.yml modified; protected: referenced by conventions.no-console.rule");
    expect(findings[0]!.evidence.map((e) => e.message)).toContain(
      "convention no-console: before low (ast-grep rules/no-console.yml); after not checked",
    );
  });

  it("flags builtins.protected globs, deletions and renames out of the set", async () => {
    const findings = await gateIntegrity.check(
      ctx(BASE, BASE, [
        { path: ".github/workflows/ci.yml", status: "deleted" },
        { path: "tests/requirements/other.req.ts", status: "renamed", oldPath: "tests/requirements/label.req.ts" },
      ]),
    );
    expect(findings.map((f) => f.evidence[0]!.message)).toEqual([
      '.github/workflows/ci.yml deleted; protected: matches builtins.protected ".github/workflows/**"',
      "tests/requirements/other.req.ts renamed from tests/requirements/label.req.ts; protected: referenced by policies.canDispatch.experiment.tests",
    ]);
  });

  it("returns nothing in a full scan", async () => {
    const c = ctx(BASE, BASE, [{ path: "aicek.yml", status: "added" }]);
    delete c.baseDir;
    expect(await gateIntegrity.check(c)).toEqual([]);
  });

  it("canonicalises patterns before matching", async () => {
    expect(canonicalRepoPath("./rules//./x/../no-console.yml", "k")).toBe("rules/no-console.yml");
    expect(canonicalRepoPath(".//.github/workflows//**/", "k")).toBe(".github/workflows/**");
    const base = BASE.replace("rule: rules/no-console.yml", "rule: ./rules//sub/../no-console.yml").replace('[".github/workflows/**"]', '["./.github/./workflows/**"]');
    const findings = await gateIntegrity.check(ctx(base, base, [modified("rules/no-console.yml"), modified(".github/workflows/ci.yml")]));
    expect(findings.map((f) => f.evidence[0]!.message)).toEqual([
      '.github/workflows/ci.yml modified; protected: matches builtins.protected ".github/workflows/**"',
      "rules/no-console.yml modified; protected: referenced by conventions.no-console.rule",
    ]);
  });

  it.each(["../outside.yml", "rules/../../x", "/etc/passwd", "./"])("rejects %j as a ConfigError", (p) => {
    expect(() => canonicalRepoPath(p, "conventions.x.rule")).toThrow(ConfigError);
    expect(() => protectedPatterns({ builtins: { protected: [p] } })).toThrow(ConfigError);
  });

  it("unions patterns without duplicates", () => {
    const a = protectedPatterns(parseSide(BASE).raw);
    expect(unionPatterns(a, a)).toEqual(a);
  });
});

describe("GATE-001 approval", () => {
  const headHash = configHash(parseSide(EDIT_CONFIG).raw);

  it("uses the same hash as the config loader", () => {
    expect(headHash).toBe(loadConfig("aicek.yml", { content: EDIT_CONFIG }).hash);
  });

  it("downgrades to info when the approved hash matches the head config", async () => {
    const [f] = await gateIntegrity.check(ctx(BASE, EDIT_CONFIG, [modified("aicek.yml"), modified("rules/no-console.yml")], { approve: headHash }));
    expect(f!.severity).toBe("info");
    expect(f!.message).toBe("approved");
    expect(f!.fix).toBeUndefined();
    expect(f!.evidence.at(-1)!.message).toBe(`approved with head config hash ${headHash}`);
    expect(approvedHash(headHash, headHash)).toBe(headHash);
    // the fingerprint does not depend on the approval
    const [plain] = await gateIntegrity.check(ctx(BASE, EDIT_CONFIG, [modified("aicek.yml")]));
    expect(f!.fingerprint).toBe(plain!.fingerprint);
  });

  it("keeps the blocker and adds a note on a mismatching hash", async () => {
    const wrong = configHash(parseSide(BASE).raw);
    const findings = await gateIntegrity.check(ctx(BASE, EDIT_CONFIG, [modified("aicek.yml")], { approve: wrong }));
    expect(findings[0]!.severity).toBe("blocker");
    expect(findings[0]!.evidence.at(-1)!.message).toBe(`--approve ${wrong} does not match the head config hash ${headHash}; not approved`);
    expect(approvedHash(wrong, headHash)).toBeUndefined();
    expect(approvedHash(undefined, headHash)).toBeUndefined();
  });

  it("can't be switched off by the PR it gates", async () => {
    const head = BASE.replace("gate_integrity: blocker", "gate_integrity: false");
    const base = loadConfig("aicek.yml", { content: BASE }).config;
    const headCfg = loadConfig("aicek.yml", { content: head }).config;
    expect(gateSeverity({ exists: true, config: base }, headCfg)).toBe("blocker");
    expect(gateSeverity({ exists: true, config: headCfg }, headCfg)).toBeNull();
    expect(gateSeverity({ exists: true, config: headCfg }, base)).toBe("blocker"); // head may switch it on
    expect(gateSeverity({ exists: false, config: null }, headCfg)).toBeNull();
    const [f] = await gateIntegrity.check(ctx(BASE, head, [modified("aicek.yml")]));
    expect(f!.severity).toBe("blocker");
    expect(f!.evidence.map((e) => e.message)).toContain("GATE-001: before blocker; after off");
  });

  it("stays on at blocker when the base config doesn't validate, even if head switches it off", async () => {
    const badBase = BASE.replace("gate_integrity: blocker", "gate_integrity: low\n  bogus: 1");
    const head = BASE.replace("gate_integrity: blocker", "gate_integrity: false");
    expect(gateSeverity({ exists: true, config: null }, loadConfig("aicek.yml", { content: head }).config)).toBe("blocker");
    const [f] = await gateIntegrity.check(ctx(badBase, head, [modified("aicek.yml")]));
    expect(f!.severity).toBe("blocker");
    expect(f!.evidence.map((e) => e.message).some((m) => m.startsWith("base config does not validate"))).toBe(true);
  });

  it("blocks deleting aicek.yml", async () => {
    const findings = await gateIntegrity.check(ctx(BASE, null, [{ path: "aicek.yml", status: "deleted" }], { approve: "0".repeat(64) }));
    expect(findings.map((f) => [f.file, f.line, f.severity, f.message])).toEqual([["aicek.yml", 1, "blocker", "PR changes the gate's config; held until approved"]]);
    expect(findings[0]!.evidence.map((e) => e.message)).toEqual([
      "aicek.yml deleted; protected: the gate config",
      `--approve ${"0".repeat(64)} there is no head config (aicek.yml deleted or moved); not approved`,
    ]);
  });

  it("blocks moving aicek.yml, and its referenced files stay protected", async () => {
    const findings = await gateIntegrity.check(
      ctx(BASE, null, [{ path: "config/aicek.yml", status: "renamed", oldPath: "aicek.yml" }, modified("rules/no-console.yml")]),
    );
    expect(findings.map((f) => [f.file, f.severity, f.evidence[0]!.message])).toEqual([
      ["config/aicek.yml", "blocker", "config/aicek.yml renamed from aicek.yml; protected: the gate config"],
      ["rules/no-console.yml", "blocker", "rules/no-console.yml modified; protected: referenced by conventions.no-console.rule"],
    ]);
  });

  it("handles a config added by the PR", async () => {
    const [f] = await gateIntegrity.check(ctx(null, BASE, [{ path: "aicek.yml", status: "added" }]));
    expect(f).toMatchObject({ file: "aicek.yml", line: 1, severity: "blocker" });
    expect(f!.evidence[0]!.message).toBe("aicek.yml added: no gate config at base");
  });
});
