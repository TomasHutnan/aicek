/** Output options on the real demo repo (patch-c has a DUP-002 witness): they never change the decision. */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AICEK, makeDemo, readReport, runCli, type DemoRepo } from "./demo.js";

let demo: DemoRepo;
const git = (...a: string[]) => execFileSync("git", ["-c", "commit.gpgsign=false", "-c", "user.name=t", "-c", "user.email=t@t", "-C", demo.repo, ...a], { encoding: "utf8" });

beforeAll(() => {
  execFileSync(process.execPath, [join(AICEK, "node_modules", "typescript", "bin", "tsc"), "-p", "tsconfig.json"], { cwd: AICEK, stdio: "ignore" });
  demo = makeDemo();
  git("switch", "-q", "patch-c");
}, 180_000);
afterAll(() => demo?.cleanup());

function setOutput(block: string): void {
  const p = join(demo.repo, "aicek.yml");
  const text = readFileSync(p, "utf8").replace(/\noutput:[\s\S]*$/, "\n") + block;
  writeFileSync(p, text);
  git("commit", "-qam", "output config");
}

describe("output options on patch-c", () => {
  it("witness false writes no files but the finding keeps its confirmation; formats and caps apply", () => {
    setOutput("output:\n  formats: [text, md]\n  witness: false\n  markdown: { max_findings: 1 }\nci: { annotations: true }\n");
    const r = runCli(demo, ["verify", "main..patch-c", "--approve-head"]);
    expect(r.code).toBe(1);
    const { report } = readReport(demo);
    expect(JSON.stringify(report.findings)).toContain("confirmed by running");
    expect(existsSync(join(demo.repo, ".aicek", "witness"))).toBe(false);
    expect(existsSync(join(demo.repo, ".aicek", "report.sarif"))).toBe(false);
    expect(existsSync(join(demo.repo, ".aicek", "report.md"))).toBe(true);
    expect(r.stdout).toMatch(/^::(error|warning) file=/m);
    if (report.findings.length > 1) expect(readFileSync(join(demo.repo, ".aicek", "report.md"), "utf8")).toContain("more in report.json");
    expect(r.stdout).not.toMatch(/\u001b\[/);
  }, 180_000);

  it("same decision with witness true; --no-annotations beats config; config prints", () => {
    const before = readReport(demo).report;
    setOutput("output:\n  formats: [text, json, sarif]\n  sarif: { min_severity: blocker }\n");
    const r = runCli(demo, ["verify", "main..patch-c", "--approve-head", "--no-annotations"]);
    const after = readReport(demo).report;
    // GATE-001 differs by design (each commit edits aicek.yml differently); every other finding must not.
    const rules = (r: typeof after) => r.findings.filter((f) => f.rule !== "GATE-001");
    expect(rules(after)).toEqual(rules(before));
    expect(after.verdict).toBe(before.verdict);
    expect(after.score).toEqual(before.score);
    expect(r.stdout).not.toMatch(/^::/m);
    expect(existsSync(join(demo.repo, ".aicek", "witness"))).toBe(true);
    const sarif = JSON.parse(readFileSync(join(demo.repo, ".aicek", "report.sarif"), "utf8")) as { runs: { results: { properties: { severity: string } }[] }[] };
    expect(sarif.runs[0]!.results.every((x) => x.properties.severity === "blocker")).toBe(true);
    const c = runCli(demo, ["config", "--json"]);
    expect(c.code).toBe(0);
    expect(JSON.parse(c.stdout).output.sarif.min_severity).toBe("blocker");
    const base = runCli(demo, ["config", "--from", "main"]);
    expect(base.stdout).toContain("min_severity: info");
  }, 180_000);
});
