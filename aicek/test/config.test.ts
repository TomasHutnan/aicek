import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config/load.js";
import { policySeverity, usedByEntries } from "../src/config/schema.js";
import { ConfigError } from "../src/errors.js";

const DEMO = readFileSync(new URL("./fixtures/demo-aicek.yml", import.meta.url), "utf8");
const load = (content: string) => loadConfig("aicek.yml", { content });

const MIN = `version: 1
requires: aicek 0.2.2
language: typescript
source: ["src/**/*.ts"]
tests: ["tests/**/*.spec.ts"]
`;

describe("config schema", () => {
  it("accepts the documented demo config", () => {
    const { config } = load(DEMO);
    expect(Object.keys(config.policies)).toEqual(["canDispatch", "canRefund"]);
    expect(config.gate).toEqual({ fail_on: "blocker", only_new: true });
    expect(config.metrics.crap).toEqual({ max: 30, severity: "medium" });
    expect(config.conventions["no-raw-sql"]?.uses).toBe("ast-grep");
  });

  it("applies defaults to a minimal config", () => {
    const { config } = load(MIN);
    expect(config.policies).toEqual({});
    expect(config.exclude).toEqual([]);
    expect(config.metrics.score).toEqual({ formula: "crap_dup_sites", max_increase: null, w_entropy: 0 });
    expect(config.metrics.coverage).toBeUndefined();
    expect(config.builtins).toEqual({ test_tampering: "blocker", gate_integrity: "blocker", empty_tests: "medium", diff_coverage: "low", protected: [] });
    expect(config.output).toEqual({
      formats: ["text", "json", "sarif"], dir: ".aicek/",
      terminal: { color: "auto", evidence: true, fix: true, not_checked: true },
      markdown: { max_findings: 50, max_evidence_blocks: 10, owner_table: true, not_checked: true },
      sarif: { min_severity: "info" }, witness: true,
    });
    expect(config.ci).toEqual({ pr_comment: "always", sarif_upload: true, annotations: false });
  });

  it("rejects unknown keys with a line number", () => {
    const bad = MIN + "gate:\n  fail_on: blocker\n  baseline: main\n";
    try {
      load(bad);
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(ConfigError);
      expect((e as ConfigError).line).toBe(7);
      expect((e as ConfigError).message).toMatch(/baseline/);
    }
  });

  it("rejects an unknown top-level key", () => {
    expect(() => load(MIN + "reproducibility: {}\n")).toThrow(ConfigError);
  });

  it("supports used_by map and list forms in order", () => {
    const { config } = load(DEMO);
    const dispatch = config.policies.canDispatch!;
    expect(usedByEntries(dispatch).map((e) => [e.label, e.file, e.symbol])).toEqual([
      ["portal", "src/portal.ts", "portalDispatch"],
      ["api", "src/api.ts", "apiDispatch"],
      ["batch", "src/batch.ts", "batchDispatch"],
    ]);
    const refund = config.policies.canRefund!;
    expect(usedByEntries(refund)).toEqual([
      { label: null, file: "src/payments/**/*.ts", symbol: "*Refund", ref: "src/payments/**/*.ts#*Refund" },
    ]);
    const list = load(MIN + "policies:\n  p:\n    file: a.ts\n    used_by: [b.ts#h1, c.ts#h2]\n").config.policies.p!;
    expect(usedByEntries(list).map((e) => e.label)).toEqual(["h1", "h2"]);
  });

  it("resolves policy severities: defaults, scalar, per-check map", () => {
    const { config } = load(DEMO);
    expect(policySeverity(config.policies.canDispatch!, "CHG-002")).toBe("blocker");
    expect(policySeverity(config.policies.canDispatch!, "DUP-001")).toBe("high");
    expect(policySeverity(config.policies.canRefund!, "DUP-001")).toBe("blocker");
    expect(policySeverity(config.policies.canRefund!, "CHG-003")).toBe("blocker");
    const scalar = load(MIN + "policies:\n  p:\n    file: a.ts\n    used_by: [b.ts#h]\n    severity: low\n").config.policies.p!;
    expect(policySeverity(scalar, "DUP-001")).toBe("low");
  });

  it("rejects a severity map with an unknown check code", () => {
    expect(() => load(MIN + "policies:\n  p:\n    file: a.ts\n    used_by: [b.ts#h]\n    severity: { CHG-999: low }\n")).toThrow(ConfigError);
  });

  it("rejects the old policies.<name>.experiment key with a rename message and its line", () => {
    const bad = MIN + "policies:\n  p:\n    file: a.ts\n    used_by: [b.ts#h]\n    experiment: { requirement: $subject != null, tests: t.ts }\n";
    try {
      load(bad);
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(ConfigError);
      expect((e as ConfigError).message).toMatch(/policies.p.experiment was renamed to policies.p.probe$/);
      expect((e as ConfigError).line).toBe(MIN.split("\n").length + 4);
    }
  });

  it("rejects bad refs, requirements without $subject, empty used_by", () => {
    expect(() => load(MIN + "policies:\n  p:\n    file: a.ts\n    used_by: [b.ts]\n")).toThrow(/file#symbol/);
    expect(() => load(MIN + "policies:\n  p:\n    file: a.ts\n    used_by: [b.ts#h]\n    probe: { requirement: x != null, tests: t.ts }\n")).toThrow(/\$subject/);
    expect(() => load(MIN + "policies:\n  p:\n    file: a.ts\n    used_by: {}\n")).toThrow(ConfigError);
  });

  it("enforces the exact tool version in requires", () => {
    expect(() => loadConfig("aicek.yml", { content: MIN, toolVersion: "0.1.0" })).toThrow(/requires aicek 0.2.2, but this is aicek 0.1.0/);
  });

  it("rejects YAML aliases as ConfigError with the alias line", () => {
    try {
      load(MIN + "exclude: &x [a]\nbuiltins:\n  protected: *x\n");
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(ConfigError);
      expect((e as ConfigError).message).toMatch(/aliases are not allowed/);
      expect((e as ConfigError).line).toBe(8);
    }
  });

  it("reports YAML syntax errors as ConfigError with a line", () => {
    try {
      load(MIN + "policies: [\n");
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(ConfigError);
      expect((e as ConfigError).line).toBeGreaterThan(0);
    }
  });

  it("hashes the document as written: formatting-insensitive, value-sensitive", () => {
    const a = load(MIN).hash;
    const reformatted = load("# comment\nlanguage: typescript\nversion: 1\nrequires:   aicek 0.2.2\nsource:\n  - src/**/*.ts\ntests: [tests/**/*.spec.ts]\n").hash;
    expect(reformatted).toBe(a);
    expect(load(MIN.replace("src/**/*.ts", "lib/**/*.ts")).hash).not.toBe(a);
    expect(a).toMatch(/^[0-9a-f]{64}$/);
  });
});
