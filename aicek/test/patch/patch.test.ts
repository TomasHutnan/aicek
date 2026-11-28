/**
 * `aicek patch` on the generated demo repo. No test calls a real LLM: agents are injected fakes.
 */
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { verify } from "../../src/engine.js";
import { runPatch, type PatchOptions } from "../../src/patch/index.js";
import type { AgentRunner } from "../../src/patch/types.js";
import type { Report } from "../../src/types.js";
import { makeDemo, type DemoRepo } from "../engine/demo.js";

const TIMEOUT = 240_000;
let demo: DemoRepo;
const cache = (): string => join(demo.tmp, "aicek");
const git = (...args: string[]): string => execFileSync("git", args, { cwd: demo.repo, encoding: "utf8" }).trim();
const noAgent: AgentRunner = async () => {
  throw new Error("an agent must not run");
};

async function verifyPatchB(): Promise<Report> {
  const r = await verify({ repoRoot: demo.repo, target: { mode: "diff", base: "main", head: "patch-b" }, cacheRoot: cache() });
  return r.report;
}
const opts = (o: Partial<PatchOptions> = {}): PatchOptions => ({
  repoRoot: demo.repo, threshold: "blocker", numbers: [], maxIter: 1, dryRun: false, runner: noAgent, cacheRoot: cache(), out: () => {}, ...o,
});

beforeAll(() => {
  demo = makeDemo();
  git("config", "user.name", "t");
  git("config", "user.email", "t@example.invalid");
  appendFileSync(join(demo.repo, ".git", "info", "exclude"), "node_modules\n");
}, TIMEOUT);
afterAll(() => demo?.cleanup());
beforeEach(() => {
  git("switch", "-q", "-C", "work", "patch-b");
  git("reset", "-q", "--hard", "patch-b");
});

describe("patch deterministic path", () => {
  it("fixes Patch B without an LLM: PASS, score 4, owner's table PASS", async () => {
    const before = await verifyPatchB();
    expect(before.verdict).toBe("FAIL");
    expect(before.score.head).toBe(36);
    const res = await runPatch(opts());
    expect(res.exit).toBe(0);
    expect(res.log.agent).toBe("none");
    const commits = git("log", "--format=%s", "main..HEAD").split("\n");
    expect(commits.length).toBe(3);   // patch-b's own commit + one fix per handler file
    expect(commits.filter((c) => /^aicek patch: fix #\d CHG-002 src\/(api|batch)\.ts:5 \(fp [0-9a-f]{8}\)$/.test(c))).toHaveLength(2);
    expect(git("status", "--porcelain")).toBe("");
    expect(readFileSync(join(demo.repo, "src/api.ts"), "utf8")).toContain("if (!canDispatch(o)) return reject(o);");

    const after = (await verify({ repoRoot: demo.repo, target: { mode: "diff", base: "main", head: "HEAD" }, cacheRoot: cache() })).report;
    expect(after.verdict).toBe("PASS");
    expect(after.score.head).toBe(4);
    expect(after.probes[0]?.oneEdit).toEqual({ portal: "PASS", api: "PASS", batch: "PASS" });

    expect(res.log.result).toMatchObject({ verdict: "PASS", scoreBefore: 36, scoreAfter: 4, remaining: [] });
    const logText = readFileSync(join(demo.repo, ".aicek", "patch-log.json"), "utf8");
    const log = JSON.parse(logText);
    expect(log.iterations[0].findings.map((f: { method: string; status: string }) => [f.method, f.status])).toEqual([["edits", "committed"], ["edits", "committed"]]);
    expect(log.iterations[0].after).toMatchObject({ verdict: "PASS", score: 4, remaining: [] });
    expect(logText).not.toMatch(/20\d\d-\d\d-\d\dT/);
  }, TIMEOUT);

  it("--dry-run prints edits and changes nothing", async () => {
    await verifyPatchB();
    rmSync(join(demo.repo, ".aicek", "patch-log.json"), { force: true });
    const head = git("rev-parse", "HEAD");
    let text = "";
    const res = await runPatch(opts({ dryRun: true, out: (s) => (text += s) }));
    expect(res.exit).toBe(0);
    expect(text).toContain("edits   #1 CHG-002 src/api.ts:5");
    expect(text).toContain("!canDispatch(o)");
    expect(git("rev-parse", "HEAD")).toBe(head);
    expect(git("status", "--porcelain")).toBe("");
    expect(existsSync(join(demo.repo, ".aicek", "patch-log.json"))).toBe(false);
  }, TIMEOUT);
});

describe("patch refusals", () => {
  it("refuses -nX when the tree changed since verify", async () => {
    await verifyPatchB();
    writeFileSync(join(demo.repo, "NOTES.md"), "x\n");
    git("add", "-A");
    git("commit", "-qm", "unrelated");
    await expect(runPatch(opts({ threshold: null, numbers: [1] }))).rejects.toThrow(/changed since the last verify/);
  }, TIMEOUT);

  it("refuses a dirty working tree", async () => {
    await verifyPatchB();
    appendFileSync(join(demo.repo, "src/api.ts"), "// dirty\n");
    await expect(runPatch(opts())).rejects.toThrow(/not clean/);
  }, TIMEOUT);
});

describe("patch agent path (fake agent)", () => {
  /** report.json without `edits`, as if the rule had no machine-applicable fix. */
  async function reportWithoutEdits(): Promise<void> {
    const p = join(demo.repo, ".aicek", "report.json");
    await verifyPatchB();
    const r = JSON.parse(readFileSync(p, "utf8")) as Report;
    for (const f of r.findings) delete f.edits;
    writeFileSync(p, JSON.stringify(r));
  }

  it("rejects and reverts an agent that touches a protected file", async () => {
    await reportWithoutEdits();
    const head = git("rev-parse", "HEAD");
    const prompts: string[] = [];
    const bad: AgentRunner = async (agent, task, repoRoot) => {
      prompts.push(`${agent}: ${task.prompt}`);
      appendFileSync(join(repoRoot, "tests/requirements/label.req.ts"), "// weakened\n");
      appendFileSync(join(repoRoot, "src/api.ts"), "// changed\n");
      writeFileSync(join(repoRoot, "aicek.yml.new"), "x");
      writeFileSync(join(repoRoot, "tests/requirements/new.req.ts"), "x");
      return { ok: true };
    };
    const res = await runPatch(opts({ agent: "claude", runner: bad, threshold: null, numbers: [1] }));
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain("claude: ");
    expect(prompts[0]).toContain("Suggested fix:");
    expect(prompts[0]).toContain("tests/requirements/label.req.ts");
    expect(prompts[0]).toContain("aicek.yml");
    expect(res.log.iterations[0]?.findings[0]).toMatchObject({ method: "claude", status: "rejected" });
    expect(res.log.iterations[0]?.findings[0]?.reason).toMatch(/protected/);
    expect(git("rev-parse", "HEAD")).toBe(head);
    expect(git("status", "--porcelain")).toBe("");
    expect(res.exit).toBe(1);
  }, TIMEOUT);

  it("commits an agent fix that stays inside the allowed files", async () => {
    await reportWithoutEdits();
    const good: AgentRunner = async (_a, task, repoRoot) => {
      const f = join(repoRoot, task.finding.file);
      const t = readFileSync(f, "utf8")
        .replace("if (!o.ready || o.hold)", "if (!canDispatch(o))")
        .replace('import { dispatch', 'import { canDispatch } from "./orders/policy.js";\nimport { dispatch');
      writeFileSync(f, t);
      return { ok: true };
    };
    const res = await runPatch(opts({ agent: "opencode", runner: good }));
    expect(res.log.iterations[0]?.findings.map((f) => [f.method, f.status])).toEqual([["opencode", "committed"], ["opencode", "committed"]]);
    expect(res.exit).toBe(0);
    expect(res.log.result?.remaining).toEqual([]);
  }, TIMEOUT);

  it("--agent none skips findings without edits", async () => {
    await reportWithoutEdits();
    const res = await runPatch(opts({ agent: "none" }));
    expect(res.log.iterations[0]?.findings.map((f) => f.status)).toEqual(["skipped", "skipped"]);
    expect(res.exit).toBe(1);
  }, TIMEOUT);

  it("catches a moved or deleted protected file (renames count as touching the source)", async () => {
    for (const how of ["move", "delete", "git-mv"] as const) {
      await reportWithoutEdits();
      const head = git("rev-parse", "HEAD");
      const bad: AgentRunner = async (_a, _t, repoRoot) => {
        const src = join(repoRoot, "tests/requirements/label.req.ts");
        if (how === "delete") rmSync(src);
        else if (how === "move") {
          mkdirSync(join(repoRoot, "moved"), { recursive: true });
          renameSync(src, join(repoRoot, "moved/label.req.ts"));
        } else execFileSync("git", ["mv", "tests/requirements/label.req.ts", "label2.ts"], { cwd: repoRoot });
        return { ok: true };
      };
      const res = await runPatch(opts({ agent: "claude", runner: bad, threshold: null, numbers: [1] }));
      expect(res.log.iterations[0]?.findings[0], how).toMatchObject({ status: "rejected" });
      expect(res.log.iterations[0]?.findings[0]?.reason, how).toMatch(/label\.req\.ts/);
      expect(git("rev-parse", "HEAD")).toBe(head);
      expect(git("status", "--porcelain"), how).toBe("");
    }
  }, TIMEOUT);

  it("skips an edit fix whose file an earlier agent fix changed", async () => {
    await reportWithoutEdits();
    const p = join(demo.repo, ".aicek", "report.json");
    const r = JSON.parse(readFileSync(p, "utf8")) as Report;
    const second = { ...(r.findings[1] as Report["findings"][number]), fingerprint: "f".repeat(64), file: "src/api.ts" };
    second.edits = [{ file: "src/api.ts", line: 5, column: 7, endLine: 5, endColumn: 25, replacement: "!canDispatch(o)" }];
    r.findings = [r.findings[0] as Report["findings"][number], second];
    writeFileSync(p, JSON.stringify(r));
    const agent: AgentRunner = async (_a, task, repoRoot) => {
      appendFileSync(join(repoRoot, task.finding.file), "\n// touched by agent\n");
      return { ok: true };
    };
    const res = await runPatch(opts({ agent: "claude", runner: agent, threshold: "low" }));
    expect(res.log.iterations[0]?.findings.map((f) => [f.method, f.status, f.reason])).toEqual([
      ["claude", "committed", undefined],
      ["edits", "skipped", "stale after earlier fix"],
    ]);
    expect(readFileSync(join(demo.repo, "src/api.ts"), "utf8")).toContain("touched by agent");
  }, TIMEOUT);

  it("treats ./a.ts and a.ts as one file, so neither edit is dropped", async () => {
    await verifyPatchB();
    const p = join(demo.repo, ".aicek", "report.json");
    const r = JSON.parse(readFileSync(p, "utf8")) as Report;
    const f = r.findings.find((x) => x.file === "src/api.ts")!;
    expect(f.edits?.length).toBe(2);
    f.edits![0] = { ...f.edits![0]!, file: "./src/api.ts" };   // same file, other spelling
    r.findings = [f];
    writeFileSync(p, JSON.stringify(r));
    const res = await runPatch(opts({ agent: "none" }));
    expect(res.log.iterations[0]?.findings.map((x) => x.status)).toEqual(["committed"]);
    const text = readFileSync(join(demo.repo, "src/api.ts"), "utf8");
    expect(text).toContain('import { canDispatch } from "./orders/policy.js";');
    expect(text).toContain("if (!canDispatch(o)) return reject(o);");
  }, TIMEOUT);

  it("rejects edit paths that escape the repo or reach a protected file via ..", async () => {
    await reportWithoutEdits();
    const p = join(demo.repo, ".aicek", "report.json");
    const r = JSON.parse(readFileSync(p, "utf8")) as Report;
    const mk = (file: string) => [{ file, line: 1, column: 1, endLine: 1, endColumn: 1, replacement: "x" }];
    r.findings[0]!.edits = mk("../outside.ts");
    r.findings[1]!.edits = mk("src/../aicek.yml");
    writeFileSync(p, JSON.stringify(r));
    const head = git("rev-parse", "HEAD");
    const res = await runPatch(opts({ agent: "none" }));
    expect(res.log.iterations[0]?.findings.map((f) => f.status)).toEqual(["rejected", "rejected"]);
    expect(res.log.iterations[0]?.findings[0]?.reason).toMatch(/outside the repo/);
    expect(res.log.iterations[0]?.findings[1]?.reason).toMatch(/protected/);
    expect(git("rev-parse", "HEAD")).toBe(head);
    expect(existsSync(join(demo.repo, "..", "outside.ts"))).toBe(false);
  }, TIMEOUT);
});

describe("patch after a working-tree verify", () => {
  it("is not stale after a plain `verify` (tree mode), but is after a new commit", async () => {
    const r = await verify({ repoRoot: demo.repo, target: { mode: "tree" }, cacheRoot: cache() });
    expect(r.report.input.mode).toBe("tree");
    expect(r.report.findings.length).toBeGreaterThan(0);
    const res = await runPatch(opts({ threshold: null, numbers: [1], dryRun: true }));
    expect(res.exit).toBe(0);
    writeFileSync(join(demo.repo, "NOTES2.md"), "x\n");
    git("add", "-A");
    git("commit", "-qm", "unrelated");
    await expect(runPatch(opts({ threshold: null, numbers: [1], dryRun: true }))).rejects.toThrow(/changed since the last verify/);
  }, TIMEOUT);
});
