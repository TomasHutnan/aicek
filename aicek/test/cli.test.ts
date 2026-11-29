import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { main, parseCli, parseRange } from "../src/cli.js";

describe("verify parsing", () => {
  it("parses the three forms", () => {
    expect(parseCli(["verify"])).toMatchObject({ cmd: "verify", target: { mode: "tree" }, probe: true, tests: true, selfCheck: false });
    expect(parseCli(["verify", "--no-tests"])).toMatchObject({ tests: false, probe: true });
    expect(parseCli(["perturb", "a..b", "--no-tests"])).toMatchObject({ cmd: "perturb", tests: false });
    expect(parseCli(["verify", "main..HEAD"])).toMatchObject({ target: { mode: "diff", base: "main", head: "HEAD" } });
    expect(parseCli(["verify", "at", "abc123"])).toMatchObject({ target: { mode: "at", commit: "abc123" } });
  });
  it("parses flags and globals", () => {
    const p = parseCli(["--config", "x.yml", "--json", "--no-color", "verify", "a..b", "--verify", "--fail-on", "high", "--no-probe", "--approve", "ff00"]);
    expect(p).toMatchObject({
      cmd: "verify", global: { config: "x.yml", json: true, color: false },
      selfCheck: true, failOn: "high", probe: false, approve: "ff00", approveHead: false,
    });
    expect(parseCli(["verify"])).toMatchObject({ global: { config: "aicek.yml", json: false } });
  });
  it("parses --pretty, --plain and --max-findings", () => {
    expect(parseCli(["--pretty", "verify", "--max-findings", "3"])).toMatchObject({ global: { style: "pretty" }, maxFindings: 3 });
    expect(parseCli(["--plain", "verify"])).toMatchObject({ global: { style: "plain" } });
    expect(parseCli(["verify"])).not.toHaveProperty("global.style");
    expect(() => parseCli(["--pretty", "--plain", "verify"])).toThrow(/mutually exclusive/);
    expect(() => parseCli(["verify", "--max-findings", "0"])).toThrow();
  });
  it("rejects bad ranges and conflicting approvals", () => {
    expect(() => parseRange("a...b")).toThrow(/three-dot/);
    expect(() => parseRange("..b")).toThrow();
    expect(() => parseRange("a..")).toThrow();
    expect(() => parseCli(["verify", "a", "b"])).toThrow();
    expect(() => parseCli(["verify", "at"])).toThrow();
    expect(() => parseCli(["verify", "--approve", "x", "--approve-head"])).toThrow(/mutually exclusive/);
    expect(() => parseCli(["verify", "--fail-on", "low"])).toThrow();
  });
});

describe("patch parsing", () => {
  it("defaults to every finding, one pass", () => {
    expect(parseCli(["patch"])).toMatchObject({ threshold: "low", numbers: [], maxIter: 1, dryRun: false });
    expect(parseCli(["patch"])).not.toHaveProperty("agent");
  });
  it("lowest threshold wins", () => {
    expect(parseCli(["patch", "-B"])).toMatchObject({ threshold: "blocker" });
    expect(parseCli(["patch", "-B", "-M"])).toMatchObject({ threshold: "medium" });
    expect(parseCli(["patch", "-H", "-a"])).toMatchObject({ threshold: "low" });
  });
  it("takes -nX numbers, repeatable, attached or separate", () => {
    expect(parseCli(["patch", "-n1", "-n", "3", "-n1"])).toMatchObject({ threshold: null, numbers: [1, 3] });
    expect(parseCli(["patch", "-B", "-n2"])).toMatchObject({ threshold: "blocker", numbers: [2] });
    expect(() => parseCli(["patch", "-n0"])).toThrow();
  });
  it("parses --max-iter, --agent, --dry-run", () => {
    expect(parseCli(["patch", "--max-iter", "3", "--agent", "opencode", "--dry-run"])).toMatchObject({ maxIter: 3, agent: "opencode", dryRun: true });
    expect(parseCli(["patch", "--agent", "none"])).toMatchObject({ agent: "none" });
    expect(() => parseCli(["patch", "--agent", "gpt"])).toThrow();
  });
});

describe("other commands", () => {
  it("probe, perturb, reconfig", () => {
    expect(parseCli(["probe", "--site", "src/api.ts:12", "main..b"])).toMatchObject({ cmd: "probe", site: { file: "src/api.ts", line: 12 }, target: { mode: "diff" } });
    expect(() => parseCli(["probe"])).toThrow();
    expect(parseCli(["perturb", "main..patch-b"])).toMatchObject({ cmd: "perturb", base: "main", head: "patch-b", runs: 10 });
    expect(parseCli(["perturb", "a..b", "--runs", "3"])).toMatchObject({ runs: 3 });
    expect(parseCli(["reconfig", "--draft-probe", "canDispatch", "every order needs a label"])).toMatchObject({ cmd: "reconfig", probeDrafts: [{ policy: "canDispatch", prose: "every order needs a label" }] });
    expect(() => parseCli(["reconfig", "--draft-experiment", "canDispatch", "x"])).toThrow();
    expect(parseCli(["reconfig", "--draft", "x"])).toMatchObject({ cmd: "reconfig", drafts: ["x"], acceptAll: false, accept: [] });
  });
  it("help and version", () => {
    expect(parseCli(["--help"]).cmd).toBe("help");
    expect(parseCli(["-V"])).toEqual({ cmd: "version", output: "0.2.2\n" });
    expect(parseCli([]).cmd).toBe("help");
  });
});

describe("exit codes", () => {
  it("usage errors and unimplemented commands exit 2", async () => {
    expect(await main(["verify", "a...b"])).toBe(2);
    expect(await main(["bogus"])).toBe(2);
    // A repo without aicek.yml: independent of the checkout this test runs in (the repo root has its own config).
    const cwd = process.cwd();
    const tmp = mkdtempSync(join(tmpdir(), "aicek-cli-"));
    try {
      execFileSync("git", ["init", "-q"], { cwd: tmp });
      process.chdir(tmp);
      expect(await main(["verify"])).toBe(2);
    } finally {
      process.chdir(cwd);
      rmSync(tmp, { recursive: true, force: true });
    }
    expect(await main(["-V"])).toBe(0);
  });
});

describe("verify --format", () => {
  it("parses a comma list and rejects unknown formats", () => {
    expect(parseCli(["verify", "--format", "text,sarif"])).toMatchObject({ formats: ["text", "sarif"] });
    expect(parseCli(["verify"])).not.toHaveProperty("formats");
    expect(() => parseCli(["verify", "--format", "pdf"])).toThrow(/unknown format/);
  });
});
