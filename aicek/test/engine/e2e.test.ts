/**
 * End to end: the real CLI (`node dist/cli.js verify main..<branch>`) on the generated demo repo,
 * compared with the goldens. What this build can't produce yet is masked by the switches in demo.ts.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Report } from "../../src/types.js";
import { assertMatchesGolden, checkConsistency } from "../golden/compare.js";
import { AICEK, expectedGolden, makeDemo, readReport, runCli, snapshotDigest, withoutPendingNotes, type DemoRepo } from "./demo.js";

const BRANCHES = ["patch-a", "patch-b", "patch-b-restyled", "patch-c", "edit-config", "tests-weakened", "guard-bypass", "architecture-drift"] as const;
const TIMEOUT = 180_000;

let demo: DemoRepo;
const timings: string[] = [];

beforeAll(() => {
  execFileSync(process.execPath, [join(AICEK, "node_modules", "typescript", "bin", "tsc"), "-p", "tsconfig.json"], { cwd: AICEK, stdio: "ignore" });
  demo = makeDemo();
}, TIMEOUT);

afterAll(() => {
  if (timings.length > 0) process.stdout.write(`verify runtimes: ${timings.join(", ")}\n`);
  demo?.cleanup();
});

describe.each(BRANCHES)("verify main..%s", (branch) => {
  it("matches the golden, exits with its verdict, and --verify passes", () => {
    const { path, report: expected } = expectedGolden(branch, demo.work);

    const first = runCli(demo, ["verify", `main..${branch}`, "--verify"]);
    timings.push(`${branch} --verify ${Math.round(first.ms)} ms`);
    expect(first.stderr).toMatch(/--verify: 2 runs, identical report sha256 [0-9a-f]{64}/);
    expect(first.code).toBe(expected.verdict === "PASS" ? 0 : 1);

    const a = readReport(demo);
    assertMatchesGolden(withoutPendingNotes(a.report), path);
    expect(checkConsistency(a.report, { failOn: "blocker", columns: { canDispatch: ["portal", "api", "batch"] } })).toEqual([]);
    expect(first.stdout).toMatch(/^REPORT \.aicek\/report\.json sha256=[0-9a-f]{4}/m);   // plain mode (piped)

    // Byte-identical across separate processes, and the cached snapshots stay as they were.
    const before = snapshotDigest(demo);
    const second = runCli(demo, ["verify", `main..${branch}`]);
    timings.push(`${branch} ${Math.round(second.ms)} ms`);
    expect(second.code).toBe(first.code);
    expect(readReport(demo).text).toBe(a.text);
    expect(snapshotDigest(demo)).toBe(before);
  }, TIMEOUT);
});

describe("patch-b-restyled is patch-b in other clothes", () => {
  it("has the same verdict, findings (rule, severity, fingerprint), score, probe table and decision hash", () => {
    const run = (branch: string) => {
      const r = runCli(demo, ["verify", `main..${branch}`]);
      return { code: r.code, report: readReport(demo).report };
    };
    const b = run("patch-b");
    const r = run("patch-b-restyled");
    const findings = (x: Report) => x.findings.map((f) => `${f.rule} ${f.severity} ${f.fingerprint}`).sort();
    process.stdout.write(`decision hash patch-b ${b.report.decisionHash}\ndecision hash patch-b-restyled ${r.report.decisionHash}\n`);
    expect(r.code).toBe(b.code);
    expect(r.report.verdict).toBe(b.report.verdict);
    expect(findings(r.report)).toEqual(findings(b.report));
    expect(r.report.score.head).toBe(b.report.score.head);
    const terms = (x: Report) => x.score.terms.map((t) => [t.symbol, t.complexity, t.coverage, t.crap, t.dup, t.sites, t.risk]);
    expect(terms(r.report)).toEqual(terms(b.report));
    const table = (x: Report) => x.probes.map((p) => [p.columns, p.oneEdit, p.sitesNeeded, p.matrix.map((m) => [m.direction, m.results])]);
    expect(table(r.report)).toEqual(table(b.report));
    expect(r.report.findings.map((f) => f.cost?.sites)).toEqual(b.report.findings.map((f) => f.cost?.sites));
    expect(r.report.decisionHash).toBe(b.report.decisionHash);
    expect(r.report.input.treeHash).not.toBe(b.report.input.treeHash);
  }, TIMEOUT);
});

describe("verify flags", () => {
  it("--approve-head downgrades GATE-001 to info and passes edit-config", () => {
    const r = runCli(demo, ["verify", "main..edit-config", "--approve-head"]);
    expect(r.code).toBe(0);
    const { report } = readReport(demo);
    expect(report.verdict).toBe("PASS");
    expect(report.config.approved).toBe(report.config.hash);
    expect(report.findings.map((f) => [f.rule, f.severity, f.message, f.fix])).toEqual([["GATE-001", "info", "approved", undefined]]);
  }, TIMEOUT);

  it("--approve with a wrong hash approves nothing", () => {
    const r = runCli(demo, ["verify", "main..edit-config", "--approve", "0".repeat(64)]);
    expect(r.code).toBe(1);
    const { report } = readReport(demo);
    expect(report.config.approved).toBeUndefined();
    expect(report.findings[0]?.severity).toBe("blocker");
  }, TIMEOUT);

  it("--json prints exactly report.json; --no-probe is declared in notChecked", () => {
    const r = runCli(demo, ["--json", "verify", "main..patch-a", "--no-probe", "--format", "json"]);
    expect(r.code).toBe(0);
    const { text, report } = readReport(demo);
    expect(r.stdout).toBe(text);
    expect(report.notChecked).toContainEqual({ site: "policies.canDispatch.probe", reason: "CHG-003 skipped (--no-probe)" });
  }, TIMEOUT);

  it("--format text without sarif writes report.json only; --fail-on high is accepted", () => {
    const r = runCli(demo, ["--no-color", "verify", "main..patch-a", "--format", "text", "--fail-on", "high"]);
    expect(r.code).toBe(0);
    expect(r.stdout).toMatch(/^PASS score=4 .*range=[0-9a-f]{7}\.\.[0-9a-f]{7} /);
  }, TIMEOUT);

  it("errors are one line and exit 2", () => {
    for (const args of [["verify", "main..no-such-branch"], ["--config", "missing.yml", "verify", "main..patch-a"], ["--config", "../x.yml", "verify", "main..patch-a"]]) {
      const r = runCli(demo, args);
      expect(r.code, args.join(" ")).toBe(2);
      expect(r.stderr.trimEnd().split("\n"), args.join(" ")).toHaveLength(1);
      expect(r.stderr).toMatch(/^aicek: /);
    }
  }, TIMEOUT);

  it("full scans run (at <commit>)", () => {
    const r = runCli(demo, ["verify", "at", "patch-b"]);
    expect(r.code).toBe(1);   // the inline copies are CHG-002 blockers in a full scan too
    const { report } = readReport(demo);
    expect(report.input.mode).toBe("at");
    expect(report.input.base).toBeUndefined();
    expect(report.coverage.base).toBeUndefined();
  }, TIMEOUT);

  it("working-tree mode ignores its own output dir: a rerun has the same tree hash", () => {
    execFileSync("git", ["checkout", "-q", "patch-a"], { cwd: demo.repo });
    runCli(demo, ["verify"]);
    const first = readReport(demo).report.input;
    expect(first.mode).toBe("tree");
    runCli(demo, ["verify"]);
    expect(readReport(demo).report.input).toEqual(first);
  }, TIMEOUT);

  it("probe --site replays one injection: the portal copy passes only the portal", () => {
    const r = runCli(demo, ["probe", "main..patch-b", "--site", "src/orders/policy.ts:3"]);
    expect(r.code).toBe(1);
    expect(r.stdout).toContain("portal PASS, api FAIL, batch FAIL");
    const bad = runCli(demo, ["probe", "main..patch-b", "--site", "src/nope.ts:1"]);
    expect(bad.code).toBe(2);
  }, TIMEOUT);

  it("--no-tests: coverage not measured, probe skipped, static blockers still fail patch-b", () => {
    const r = runCli(demo, ["--no-color", "verify", "main..patch-b", "--no-tests"]);
    expect(r.code).toBe(1);
    expect(r.stdout).toMatch(/^FAIL score=36 base=0 delta=\+36 .*coverage=not-measured/);
    const { report } = readReport(demo);
    expect({ ...report.score, terms: undefined }).toEqual({ base: 0, head: 36, delta: 36, formula: "crap_dup_sites", coverage: "not-measured" });
    expect(report.probes).toEqual([]);
    expect(report.notChecked).toContainEqual({ site: "policies.canDispatch.probe", reason: "CHG-003 skipped (--no-tests)" });
    expect(report.findings.filter((f) => f.rule === "COV-001")).toEqual([]);
    expect(report.findings.some((f) => f.rule === "CHG-002" && f.severity === "blocker")).toBe(true);
    expect(report.coverage.head.lcovHash).toBeNull();
  }, TIMEOUT);

  it("a configured coverage command: --no-tests never runs it; a failing run keeps 0 % + COV-001; no metrics.coverage is not measured", () => {
    const git = (...a: string[]): string => execFileSync("git", a, { cwd: demo.repo, encoding: "utf8" });
    const marker = `${demo.tmp}/coverage-ran`;
    const cfg = `${demo.repo}/aicek.yml`;
    git("checkout", "-q", "-B", "nocov", "patch-b");
    const original = readFileSync(cfg, "utf8");
    const withCmd = original.replace(/command: "\.\/node_modules\/\.bin\/vitest[^"]*"/, `command: "touch ${marker}"`);
    expect(withCmd).not.toBe(original);
    writeFileSync(cfg, withCmd);
    git("-c", "commit.gpgsign=false", "commit", "-qam", "touch-only coverage command");

    const skipped = runCli(demo, ["verify", "main..nocov", "--no-tests", "--approve-head"]);
    expect(existsSync(marker)).toBe(false);
    expect(readReport(demo).report.score.coverage).toBe("not-measured");
    expect(skipped.code).toBe(1);

    runCli(demo, ["verify", "main..nocov", "--no-probe", "--approve-head"]);
    expect(existsSync(marker)).toBe(true);
    const failed = readReport(demo).report;
    expect(failed.score.coverage).toBe("measured");
    expect(failed.score.head).toBe(144);   // two handlers: comp 3 at 0 % = CRAP 12, x (1 + dup) x 3 sites = 72 each
    expect(failed.findings.filter((f) => f.rule === "COV-001").length).toBeGreaterThan(0);

    // metrics.coverage removed: not measured, CRAP = complexity, no COV-001.
    writeFileSync(cfg, original.replace(/  coverage:\n    command:[^\n]*\n    lcov:[^\n]*\n/, ""));
    expect(readFileSync(cfg, "utf8")).not.toContain("lcov:");
    git("-c", "commit.gpgsign=false", "commit", "-qam", "no coverage config");
    runCli(demo, ["verify", "main..nocov", "--no-probe", "--approve-head"]);
    const none = readReport(demo).report;
    expect({ ...none.score, terms: undefined }).toEqual({ base: 0, head: 36, delta: 36, formula: "crap_dup_sites", coverage: "not-measured" });
    expect(none.score.terms.map((t) => t.coverage)).toEqual([null, null]);   // not measured: no coverage in the breakdown
    expect(none.findings.filter((f) => f.rule === "COV-001")).toEqual([]);
    git("checkout", "-q", "main");
  }, TIMEOUT);
});
