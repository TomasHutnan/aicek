/** `aicek perturb main..patch-b --runs 3` on the generated demo repo (real CLI, fresh process per run). */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PerturbResult } from "../../src/perturb/index.js";
import { AICEK, makeDemo, runCli, type DemoRepo } from "../engine/demo.js";

const TIMEOUT = 300_000;
let demo: DemoRepo;

beforeAll(() => {
  execFileSync(process.execPath, [join(AICEK, "node_modules", "typescript", "bin", "tsc"), "-p", "tsconfig.json"], { cwd: AICEK, stdio: "ignore" });
  demo = makeDemo();
}, TIMEOUT);
afterAll(() => demo?.cleanup());

describe("perturb main..patch-b", () => {
  it("exact reruns share the report hash; every run shares the decision hash; variants have their own input SHAs", () => {
    const r = runCli(demo, ["perturb", "main..patch-b", "--runs", "3"]);
    process.stdout.write(`perturb --runs 3: ${Math.round(r.ms)} ms\n${r.stdout}`);
    expect(r.code).toBe(0);
    const res = JSON.parse(readFileSync(join(demo.repo, ".aicek", "perturb.json"), "utf8")) as PerturbResult;
    expect(res.command).toBe("aicek perturb main..patch-b --runs 3");
    expect(res.runs.map((x) => x.run)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(res.exactReportsMatch).toBe(true);
    expect(res.allDecisionsMatch).toBe(true);
    expect(res.variantsEffective).toBe(true);
    expect(new Set(res.runs.map((x) => x.decisionHash)).size).toBe(1);
    expect(res.runs.every((x) => x.verdict === "FAIL" && x.score === 36)).toBe(true);

    const exact = res.runs.slice(0, 3);
    expect(new Set(exact.map((x) => x.reportHash)).size).toBe(1);
    expect(new Set(exact.map((x) => x.inputHead)).size).toBe(1);
    const variants = res.runs.slice(3);
    expect(new Set([...exact, ...variants].map((x) => x.inputHead)).size).toBe(5);
    expect(new Set([...exact.slice(0, 1), ...variants].map((x) => x.reportHash)).size).toBe(5);
    expect(r.stdout).toContain("exact reruns share one report hash: yes");
  }, TIMEOUT);

  it("never touches the user's repo", () => {
    const status = execFileSync("git", ["status", "--porcelain", "--ignored"], { cwd: demo.repo, encoding: "utf8" });
    expect(status.split("\n").filter((l) => l && !l.includes(".aicek") && !l.includes("node_modules"))).toEqual([]);
    expect(execFileSync("git", ["branch", "--list"], { cwd: demo.repo, encoding: "utf8" })).not.toContain("pt-");
  });
});
