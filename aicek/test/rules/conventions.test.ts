/** The convention adapters (ast-grep, dependency-cruiser) on small on-disk repos, plus the engine's notChecked path. */
import { mkdirSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { afterAll, describe, expect, it } from "vitest";
import { configSchema } from "../../src/config/schema.js";
import { buildReport, DEFAULT_REGISTRY, KIND, type Registry } from "../../src/engine.js";
import { NotCheckedError, ToolError } from "../../src/errors.js";
import { extractFacts } from "../../src/facts/index.js";
import { installedVersion, runAnalyser, ruleFilePath } from "../../src/rules/conventions/common.js";
import { astGrep } from "../../src/rules/conventions/ast-grep.js";
import { depCruise } from "../../src/rules/conventions/dependency-cruiser.js";
import { emptyFacts, type RuleContext } from "../../src/types.js";
import type { ConventionRuleConfig } from "../../src/rules/conventions/common.js";
import { listFiles } from "../facts/helpers.js";
import { makeDemo } from "../engine/demo.js";
import { cleanupTemps, TSCONFIG, tempDir, writeFiles } from "./helpers.js";

afterAll(cleanupTemps);

const NO_CONSOLE = `id: no-console
language: typescript
severity: warning
message: "Use the project logger"
fix: "logger.info($A)"
rule:
  pattern: console.log($A)
`;

const LAYERS = `module.exports = {
  forbidden: [{
    name: "domain-not-to-entry",
    comment: "domain must not import entry points",
    severity: "error",
    from: { path: "^src/orders/" },
    to: { path: "^src/portal\\\\.ts$" },
  }],
  options: { tsPreCompilationDeps: true, doNotFollow: { path: "node_modules" } },
};
`;

const config = configSchema.parse({
  version: 1, requires: "aicek 0.1.0", language: "typescript",
  source: ["src/**/*.ts"], tests: ["tests/**/*.spec.ts"], exclude: ["src/legacy/**"],
});

function ctxOf(files: Record<string, string>, uses: "ast-grep" | "dependency-cruiser", rule: string, severity: "low" | "blocker" = "low"): RuleContext<ConventionRuleConfig> {
  const dir = tempDir("aicek-conv-");
  writeFiles(dir, { "tsconfig.json": TSCONFIG, ...files });
  const facts = extractFacts(dir, listFiles(dir).filter((f) => f.endsWith(".ts")), { ref: "t", treeHash: "t" });
  return {
    rule: { id: "k", severity, config: { name: "k", uses, rule, severity } },
    config, base: emptyFacts(), head: facts, headDir: dir, diff: [], checked: [],
  };
}

describe("ast-grep adapter", () => {
  const src = `export function f(x: number) {\n  console.log(x);\n  console.log(x);\n  return x;\n}\n`;

  it("maps matches to findings: 1-based position, config severity, rule message, snippet, fix", async () => {
    const out = await astGrep.check(ctxOf({ "rules/nc.yml": NO_CONSOLE, "src/a.ts": src }, "ast-grep", "rules/nc.yml"));
    expect(out).toHaveLength(2);
    const [a] = out;
    expect(a).toMatchObject({
      rule: "k", severity: "low", file: "src/a.ts", line: 2, symbol: "src/a.ts#f",
      message: "Use the project logger", fix: 'logger.info(x);',
    });
    expect(a!.evidence[0]).toMatchObject({ kind: "location", snippet: "console.log(x)", loc: { file: "src/a.ts", line: 2, column: 3 } });
    expect(a!.edits).toEqual([{ file: "src/a.ts", line: 2, column: 3, endLine: 2, endColumn: 17, replacement: "logger.info(x)" }]);
    // two identical matches in one function get distinct fingerprints
    expect(out[0]!.fingerprint).not.toBe(out[1]!.fingerprint);
  });

  it("fingerprints survive line shifts and ignore files outside source / in exclude", async () => {
    const files = { "rules/nc.yml": NO_CONSOLE, "src/a.ts": src, "src/legacy/old.ts": src, "other/x.ts": src };
    const a = await astGrep.check(ctxOf(files, "ast-grep", "rules/nc.yml"));
    const b = await astGrep.check(ctxOf({ ...files, "src/a.ts": `// c1\n// c2\n// c3\n${src}` }, "ast-grep", "rules/nc.yml"));
    expect(a.map((f) => f.file)).toEqual(["src/a.ts", "src/a.ts"]);
    expect(b.map((f) => f.line)).toEqual(a.map((f) => f.line + 3));
    expect(b.map((f) => f.fingerprint)).toEqual(a.map((f) => f.fingerprint));
  });

  it("declares a missing or invalid rule file as not checked", async () => {
    await expect(astGrep.check(ctxOf({ "src/a.ts": src }, "ast-grep", "rules/none.yml"))).rejects.toThrow(NotCheckedError);
    await expect(astGrep.check(ctxOf({ "rules/bad.yml": "id: x\nlanguage: nonsense\nrule: [", "src/a.ts": src }, "ast-grep", "rules/bad.yml"))).rejects.toThrow(/ast-grep failed/);
    await expect(astGrep.check(ctxOf({ "src/a.ts": src }, "ast-grep", "../escape.yml"))).rejects.toThrow(NotCheckedError);
  });
});

describe("dependency-cruiser adapter", () => {
  const files = {
    "rules/layers.cjs": LAYERS,
    "src/portal.ts": "export const portal = 1;\n",
    "src/orders/policy.ts": 'import { portal } from "../portal.js";\n\nexport const x = portal;\n',
    "src/ok.ts": 'import { x } from "./orders/policy.js";\nexport const y = x;\n',
  };

  it("maps violations: file, import line, rule name + comment, from → to evidence", async () => {
    const out = await depCruise.check(ctxOf(files, "dependency-cruiser", "rules/layers.cjs", "blocker"));
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({
      rule: "k", severity: "blocker", file: "src/orders/policy.ts", line: 1,
      message: "domain-not-to-entry: domain must not import entry points",
    });
    expect(out[0]!.evidence[0]).toMatchObject({ kind: "path", message: "src/orders/policy.ts → src/portal.ts" });
  });

  it("uses the AST line of the import and keeps the fingerprint when it moves", async () => {
    const moved = { ...files, "src/orders/policy.ts": 'export const a = 1;\nexport const b = 2;\n\nimport { portal } from "../portal.js";\nexport const x = portal;\n' };
    const a = await depCruise.check(ctxOf(files, "dependency-cruiser", "rules/layers.cjs"));
    const b = await depCruise.check(ctxOf(moved, "dependency-cruiser", "rules/layers.cjs"));
    expect(b[0]!.line).toBe(4);
    expect(b[0]!.fingerprint).toBe(a[0]!.fingerprint);
  });

  it("no violation, no finding; a broken config is not checked", async () => {
    expect(await depCruise.check(ctxOf({ ...files, "src/orders/policy.ts": "export const x = 1;\n" }, "dependency-cruiser", "rules/layers.cjs"))).toEqual([]);
    await expect(depCruise.check(ctxOf({ ...files, "rules/layers.cjs": "module.exports = {" }, "dependency-cruiser", "rules/layers.cjs"))).rejects.toThrow(NotCheckedError);
    await expect(depCruise.check(ctxOf(files, "dependency-cruiser", "rules/none.cjs"))).rejects.toThrow(/not found/);
  });
});

describe("rule file containment", () => {
  it("rejects a rule file that is a symlink leaving the snapshot, or a directory", async () => {
    const outside = tempDir("aicek-outside-");
    writeFiles(outside, { "evil.cjs": "module.exports = {};\n" });
    const ctx = ctxOf({ "src/a.ts": "export const a = 1;\n" }, "dependency-cruiser", "rules/evil.cjs");
    mkdirSync(join(ctx.headDir, "rules"));
    symlinkSync(join(outside, "evil.cjs"), join(ctx.headDir, "rules", "evil.cjs"));
    await expect(depCruise.check(ctx)).rejects.toThrow(/outside the snapshot/);
    const dirCtx = ctxOf({ "rules/d.cjs/x": "", "src/a.ts": "export const a = 1;\n" }, "ast-grep", "rules/d.cjs");
    await expect(astGrep.check(dirCtx)).rejects.toThrow(/not a regular file/);
  });

  it("allows a symlink that stays inside the snapshot", async () => {
    const ctx = ctxOf({ "rules/real.cjs": LAYERS, "src/a.ts": "export const a = 1;\n" }, "dependency-cruiser", "rules/link.cjs");
    symlinkSync(join(ctx.headDir, "rules", "real.cjs"), join(ctx.headDir, "rules", "link.cjs"));
    expect(await depCruise.check(ctx)).toEqual([]);
  });
});

describe("ast-grep output validation", () => {
  it("rejects output whose columns are not numbers", async () => {
    const mod = await import("../../src/rules/conventions/ast-grep.js");
    const bad = JSON.stringify({ text: "x", file: "src/a.ts", range: { start: { line: 0, column: null }, end: { line: 0, column: 1 } } });
    expect(() => mod.parseMatches(bad)).toThrow(NotCheckedError);
  });
});

describe("analyser process failures", () => {
  it("a timeout is not checked; a binary that can't start stays a ToolError", async () => {
    const dir = tempDir("aicek-run-");
    await expect(runAnalyser("k", "sleep", ["5"], { cwd: dir, timeoutMs: 100 })).rejects.toThrow(NotCheckedError);
    await expect(runAnalyser("k", "aicek-no-such-binary", [], { cwd: dir })).rejects.toBeInstanceOf(ToolError);
    await expect(runAnalyser("k", "aicek-no-such-binary", [], { cwd: dir })).rejects.not.toBeInstanceOf(NotCheckedError);
  });

  it("ruleFilePath returns the resolved real path", () => {
    const dir = tempDir("aicek-real-");
    writeFiles(dir, { "rules/real.yml": "x\n" });
    symlinkSync(join(dir, "rules", "real.yml"), join(dir, "rules", "link.yml"));
    const r = ruleFilePath(dir, "rules/link.yml");
    expect("path" in r && r.path.endsWith("rules/real.yml")).toBe(true);
  });
});

describe("registry versions", () => {
  it("reports the installed analyser versions", () => {
    expect(DEFAULT_REGISTRY.get(KIND.astGrep)!.deps).toEqual({ "@ast-grep/cli": installedVersion("@ast-grep/cli") });
    expect(DEFAULT_REGISTRY.get(KIND.dependencyCruiser)!.deps).toEqual({ "dependency-cruiser": installedVersion("dependency-cruiser") });
    expect(installedVersion("@ast-grep/cli")).toBe("0.51.1");
  });
});

describe("engine: a convention that can't run", () => {
  it("is one notChecked entry, no deps, verdict unaffected", async () => {
    const demo = makeDemo();
    try {
      const failing = (kind: string): { rule: typeof astGrep; scope: "state" } => ({
        rule: { kind, version: "t", configSchema: z.any(), check: async () => { throw new NotCheckedError("tool unavailable"); } },
        scope: "state",
      });
      const registry: Registry = new Map([...DEFAULT_REGISTRY, [KIND.astGrep, failing(KIND.astGrep)]]);
      const { report } = await buildReport({
        repoRoot: demo.repo, target: { mode: "diff", base: "main", head: "patch-a" }, cacheRoot: join(demo.tmp, "aicek"), stages: { registry },
      });
      expect(report.verdict).toBe("PASS");
      expect(report.notChecked).toContainEqual({ site: "conventions.no-console", reason: "tool unavailable" });
      expect(report.tool.deps).not.toHaveProperty("@ast-grep/cli");
      expect(report.tool.deps).toHaveProperty("dependency-cruiser");
    } finally {
      demo.cleanup();
    }
  }, 120_000);
});
