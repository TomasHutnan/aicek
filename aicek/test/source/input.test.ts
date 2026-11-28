import { existsSync } from "node:fs";
import { afterAll, describe, expect, it } from "vitest";
import { readSnapshotFile, reportInput, resolveInput } from "../../src/source/index.js";
import { cleanupTemps, commit, gitc, initRepo, tempDir, write } from "./helpers.js";

afterAll(cleanupTemps);

function setup() {
  const repo = initRepo();
  write(repo, { "aicek.yml": "version: 1\n", "src/policy.ts": "p\n", "src/portal.ts": "a\n" });
  const base = commit(repo, "base");
  gitc(repo, "checkout", "-q", "-b", "patch");
  write(repo, { "src/api.ts": "api\n", "aicek.yml": "version: 1 # edited\n" });
  const head = commit(repo, "patch");
  return { repo, base, head };
}

describe("resolveInput", () => {
  it("diff mode: base at the merge base, head at head, sorted diff", async () => {
    const { repo, base, head } = setup();
    const r = await resolveInput(repo, { mode: "diff", base: "main", head: "patch" }, { cacheRoot: tempDir() });
    expect(r.mode).toBe("diff");
    expect(r.base?.commit).toBe(base);
    expect(r.head.commit).toBe(head);
    expect(r.diff).toEqual([
      { path: "aicek.yml", status: "modified", addedLines: [[1, 1]] },
      { path: "src/api.ts", status: "added", addedLines: expect.any(Array) },
    ]);
    expect(r.baseFiles).toEqual(["aicek.yml", "src/policy.ts", "src/portal.ts"]);
    expect(r.headFiles).toEqual(["aicek.yml", "src/api.ts", "src/policy.ts", "src/portal.ts"]);
    expect(existsSync(`${r.head.dir}/src/api.ts`)).toBe(true);
    expect(existsSync(`${r.base!.dir}/src/api.ts`)).toBe(false);
    expect(await readSnapshotFile(r.base!, "aicek.yml")).toBe("version: 1\n");
    expect(await readSnapshotFile(r.head, "aicek.yml")).toBe("version: 1 # edited\n");
    expect(await readSnapshotFile(r.head, "nope.yml")).toBeNull();

    const ri = reportInput(r);
    expect(ri).toEqual({ mode: "diff", base, head, treeHash: r.head.treeHash });
    expect(JSON.stringify(ri)).not.toContain(r.head.dir);
  });

  it("at mode: full scan, every file added, no base", async () => {
    const { repo, base } = setup();
    const r = await resolveInput(repo, { mode: "at", commit: "main" }, { cacheRoot: tempDir() });
    expect(r.base).toBeUndefined();
    expect(r.head.commit).toBe(base);
    expect(r.diff).toEqual([
      { path: "aicek.yml", status: "added" },
      { path: "src/policy.ts", status: "added" },
      { path: "src/portal.ts", status: "added" },
    ]);
    expect(reportInput(r)).toEqual({ mode: "at", head: base, treeHash: r.head.treeHash });
  });

  it("tree mode: the working tree, including untracked files", async () => {
    const { repo } = setup();
    write(repo, { "src/wip.ts": "wip\n" });
    const r = await resolveInput(repo, { mode: "tree" }, { cacheRoot: tempDir() });
    expect(r.head.ref).toBe("WORKTREE");
    expect(r.head.commit).toBeNull();
    expect(r.diff.map((f) => f.path)).toEqual(["aicek.yml", "src/api.ts", "src/policy.ts", "src/portal.ts", "src/wip.ts"]);
    expect(r.skipped).toEqual([]);
    expect(reportInput(r)).toEqual({ mode: "tree", head: "WORKTREE", treeHash: r.head.treeHash });
  });

  it("reports the same input for different spellings of the same range", async () => {
    const { repo, base } = setup();
    gitc(repo, "branch", "-q", "-f", "origin-main", "main");
    gitc(repo, "checkout", "-q", "main");
    write(repo, { "later.ts": "base moved on\n" });
    commit(repo, "main moves on");
    gitc(repo, "checkout", "-q", "patch");
    const cache = tempDir();
    const a = await resolveInput(repo, { mode: "diff", base: "main", head: "patch" }, { cacheRoot: cache });
    const b = await resolveInput(repo, { mode: "diff", base: "origin-main", head: "HEAD" }, { cacheRoot: cache });
    expect(reportInput(a)).toEqual(reportInput(b));
    expect(reportInput(a).base).toBe(base);
  });

  it("is deterministic: same input, same result", async () => {
    const { repo } = setup();
    const cache = tempDir();
    const a = await resolveInput(repo, { mode: "diff", base: "main", head: "patch" }, { cacheRoot: cache });
    const b = await resolveInput(repo, { mode: "diff", base: "main", head: "patch" }, { cacheRoot: cache });
    expect(b).toEqual(a);
  });
});
