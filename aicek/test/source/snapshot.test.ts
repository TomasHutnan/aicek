import { execFileSync } from "node:child_process";
import { existsSync, readdirSync as ls, lstatSync, mkdirSync, readFileSync, readlinkSync, readdirSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { ToolError } from "../../src/errors.js";
import { materialize, materializeWithFiles, unsafeTreeEntries, WORKTREE_REF } from "../../src/source/snapshot.js";
import { cleanupTemps, commit, gitc, initRepo, makeExecutable, tempDir, write } from "./helpers.js";

afterAll(cleanupTemps);

function tree(repo: string, rev = "HEAD"): string {
  return gitc(repo, "rev-parse", `${rev}^{tree}`).trim();
}

describe("commit snapshots", () => {
  it("extracts git archive into snap-<treeHash> with a marker", async () => {
    const repo = initRepo();
    write(repo, { "src/a.ts": "a\n", "bin/run.sh": "#!/bin/sh\n" });
    makeExecutable(repo, "bin/run.sh");
    const c1 = commit(repo, "c1");
    const cache = tempDir();
    const { snapshot: s, files } = await materializeWithFiles(repo, "main", { cacheRoot: cache });

    expect(s).toEqual({ ref: "main", commit: c1, treeHash: tree(repo), dir: join(cache, `snap-${tree(repo)}`) });
    expect(isAbsolute(s.dir)).toBe(true);
    expect(files).toEqual(["bin/run.sh", "src/a.ts"]);
    expect(readFileSync(join(s.dir, "src/a.ts"), "utf8")).toBe("a\n");
    expect(statSync(join(s.dir, "bin/run.sh")).mode & 0o111).not.toBe(0);
    // The marker sits next to the snapshot, never inside it.
    expect(readFileSync(`${s.dir}.ok`, "utf8")).toBe(`${s.treeHash}\n`);
    expect(readdirSync(s.dir).sort()).toEqual(["bin", "src"]);
    // Only the snapshot dir and its marker remain: temp dirs and tarballs are gone.
    expect(readdirSync(cache)).toEqual([`snap-${s.treeHash}`, `snap-${s.treeHash}.ok`]);
  });

  it("reuses a complete snapshot, also for another commit with the same tree", async () => {
    const repo = initRepo();
    write(repo, { "a.ts": "a\n" });
    commit(repo, "c1");
    const cache = tempDir();
    const s1 = await materialize(repo, "HEAD", { cacheRoot: cache });
    writeFileSync(join(s1.dir, "sentinel"), "kept\n");
    const c2 = commit(repo, "empty commit, same tree");
    const s2 = await materialize(repo, "HEAD", { cacheRoot: cache });
    expect(s2.commit).toBe(c2);
    expect(s2.dir).toBe(s1.dir);
    expect(existsSync(join(s2.dir, "sentinel"))).toBe(true);
  });

  it("rebuilds a snapshot directory without a marker", async () => {
    const repo = initRepo();
    write(repo, { "a.ts": "a\n" });
    commit(repo, "c1");
    const cache = tempDir();
    const dir = join(cache, `snap-${tree(repo)}`);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "junk"), "half-written\n");
    const s = await materialize(repo, "HEAD", { cacheRoot: cache });
    expect(s.dir).toBe(dir);
    expect(existsSync(join(dir, "junk"))).toBe(false);
    expect(readFileSync(join(dir, "a.ts"), "utf8")).toBe("a\n");
  });

  it("handles concurrent materialisations of the same tree", async () => {
    const repo = initRepo();
    write(repo, Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`f${i}.ts`, `${i}\n`])));
    commit(repo, "c1");
    const cache = tempDir();
    const all = await Promise.all([1, 2, 3, 4].map(() => materialize(repo, "HEAD", { cacheRoot: cache })));
    expect(new Set(all.map((s) => s.dir)).size).toBe(1);
    expect(readdirSync(cache)).toEqual([`snap-${tree(repo)}`, `snap-${tree(repo)}.ok`]);
  });

  it("replaces a stale directory by moving it aside, also under concurrency", async () => {
    const repo = initRepo();
    write(repo, { "a.ts": "a\n" });
    commit(repo, "c1");
    const cache = tempDir();
    const dir = join(cache, `snap-${tree(repo)}`);
    mkdirSync(dir);
    writeFileSync(join(dir, "junk"), "stale\n");
    writeFileSync(`${dir}.ok`, "wrong-hash\n");
    const all = await Promise.all([1, 2, 3, 4].map(() => materialize(repo, "HEAD", { cacheRoot: cache })));
    expect(new Set(all.map((s) => s.dir))).toEqual(new Set([dir]));
    expect(readFileSync(join(dir, "a.ts"), "utf8")).toBe("a\n");
    expect(existsSync(join(dir, "junk"))).toBe(false);
    expect(readdirSync(cache)).toEqual([`snap-${tree(repo)}`, `snap-${tree(repo)}.ok`]);
  });

  it("never writes through a repo file that collides with marker names or a planted marker symlink", async () => {
    const repo = initRepo();
    const outside = tempDir();
    writeFileSync(join(outside, "victim"), "original\n");
    write(repo, { "a.ts": "a\n" });
    symlinkSync(join(outside, "victim"), join(repo, ".aicek-snapshot"));
    symlinkSync(join(outside, "victim"), join(repo, "snap.ok"));
    commit(repo, "c1");
    const cache = tempDir();
    symlinkSync(join(outside, "victim"), join(cache, `snap-${tree(repo)}.ok`));
    const s = await materialize(repo, "HEAD", { cacheRoot: cache });
    expect(readFileSync(join(outside, "victim"), "utf8")).toBe("original\n");
    expect(readlinkSync(join(s.dir, ".aicek-snapshot"))).toBe(join(outside, "victim"));
    expect(lstatSync(`${s.dir}.ok`).isSymbolicLink()).toBe(false);
    expect(readFileSync(`${s.dir}.ok`, "utf8")).toBe(`${s.treeHash}\n`);
  });

  it("does not trust a symlinked marker or a symlinked snapshot dir", async () => {
    const repo = initRepo();
    write(repo, { "a.ts": "a\n" });
    commit(repo, "c1");
    const h = tree(repo);
    const outside = tempDir();
    writeFileSync(join(outside, "ok"), `${h}\n`);

    // A real dir with junk and a marker symlink whose target holds the right hash: rebuilt, link replaced.
    const cache1 = tempDir();
    const dir1 = join(cache1, `snap-${h}`);
    mkdirSync(dir1);
    writeFileSync(join(dir1, "junk"), "x\n");
    symlinkSync(join(outside, "ok"), `${dir1}.ok`);
    const s1 = await materialize(repo, "HEAD", { cacheRoot: cache1 });
    expect(existsSync(join(s1.dir, "junk"))).toBe(false);
    expect(lstatSync(`${s1.dir}.ok`).isFile()).toBe(true);

    // A snapshot dir that is a symlink to elsewhere, with a valid regular marker: replaced, target untouched.
    const cache2 = tempDir();
    const target = tempDir();
    writeFileSync(join(target, "planted.ts"), "p\n");
    symlinkSync(target, join(cache2, `snap-${h}`));
    writeFileSync(join(cache2, `snap-${h}.ok`), `${h}\n`);
    const s2 = await materialize(repo, "HEAD", { cacheRoot: cache2 });
    expect(lstatSync(s2.dir).isDirectory()).toBe(true);
    expect(readFileSync(join(s2.dir, "a.ts"), "utf8")).toBe("a\n");
    expect(ls(target)).toEqual(["planted.ts"]);
    expect(readFileSync(join(outside, "ok"), "utf8")).toBe(`${h}\n`);
  });

  it("refuses a crafted tree with an entry below a symlink or a .. component", async () => {
    const repo = initRepo();
    const outside = tempDir();
    const blob = execFileSync("git", ["hash-object", "-w", "--stdin"], { cwd: repo, input: "x\n", encoding: "utf8" }).trim();
    const link = execFileSync("git", ["hash-object", "-w", "--stdin"], { cwd: repo, input: outside, encoding: "utf8" }).trim();
    const sub = execFileSync("git", ["mktree"], { cwd: repo, input: `100644 blob ${blob}\tpwned\n`, encoding: "utf8" }).trim();
    const bad = execFileSync("git", ["mktree"], { cwd: repo, input: `120000 blob ${link}\tfoo\n040000 tree ${sub}\tfoo\n`, encoding: "utf8" }).trim();
    const c = gitc(repo, "commit-tree", "-m", "crafted", bad).trim();
    await expect(materialize(repo, c, { cacheRoot: tempDir() })).rejects.toBeInstanceOf(ToolError);
    expect(ls(outside)).toEqual([]);

    expect(unsafeTreeEntries([
      { mode: "100644", type: "blob", path: "../x" },
      { mode: "100644", type: "blob", path: "a/./b" },
      { mode: "120000", type: "blob", path: "l" },
      { mode: "100644", type: "blob", path: "l/x" },
      { mode: "100644", type: "blob", path: "ok/x" },
      { mode: "100644", type: "blob", path: "ok/x" },
      { mode: "100644", type: "blob", path: "/abs" },
    ])).toEqual(["../x", "/abs", "a/./b", "l/x", "ok/x"]);
  });
});

describe("working-tree snapshots", () => {
  it("copies tracked and untracked-but-not-ignored files, not ignored or deleted ones", async () => {
    const repo = initRepo();
    write(repo, { ".gitignore": "dist/\n*.log\n", "src/a.ts": "a\n", "src/gone.ts": "g\n" });
    commit(repo, "c1");
    write(repo, { "src/new.ts": "untracked\n", "dist/out.js": "ignored\n", "debug.log": "ignored\n", "src/a.ts": "edited\n" });
    rmSync(join(repo, "src/gone.ts"));
    const cache = tempDir();
    const { snapshot: s, files } = await materializeWithFiles(repo, "worktree", { cacheRoot: cache });

    expect(s.ref).toBe(WORKTREE_REF);
    expect(s.commit).toBeNull();
    expect(files).toEqual([".gitignore", "src/a.ts", "src/new.ts"]);
    expect(readFileSync(join(s.dir, "src/a.ts"), "utf8")).toBe("edited\n");
    expect(readFileSync(join(s.dir, "src/new.ts"), "utf8")).toBe("untracked\n");
    expect(existsSync(join(s.dir, "dist"))).toBe(false);
    expect(existsSync(join(s.dir, "debug.log"))).toBe(false);
    expect(existsSync(join(s.dir, "src/gone.ts"))).toBe(false);
    // The working tree itself is untouched (no files staged).
    expect(gitc(repo, "diff", "--cached", "--name-only")).toBe("");
  });

  it("leaves excludeDirs out silently, so the output dir never feeds the next run", async () => {
    const repo = initRepo();
    write(repo, { "src/a.ts": "a\n" });
    commit(repo, "c1");
    write(repo, { ".aicek/report.json": "{}\n", "out/x.json": "x\n", ".aicek2/y": "y\n" });
    const { files, skipped } = await materializeWithFiles(repo, "worktree", { cacheRoot: tempDir(), excludeDirs: [".aicek"] });
    expect(files).toEqual([".aicek2/y", "out/x.json", "src/a.ts"]);
    expect(skipped).toEqual([]);
  });

  it("skips and reports paths that go through a symlinked directory", async () => {
    const repo = initRepo();
    const outside = tempDir();
    write(repo, { "foo/bar.ts": "tracked\n", "a.ts": "a\n" });
    commit(repo, "c1");
    rmSync(join(repo, "foo"), { recursive: true });
    writeFileSync(join(outside, "bar.ts"), "outside\n");
    symlinkSync(outside, join(repo, "foo"));
    const { snapshot: s, files, skipped } = await materializeWithFiles(repo, "worktree", { cacheRoot: tempDir() });
    expect(skipped).toEqual([{ site: "foo/bar.ts", reason: "path goes through a symlink" }]);
    expect(files).toEqual(["a.ts", "foo"]);
    expect(lstatSync(join(s.dir, "foo")).isSymbolicLink()).toBe(true);
    expect(ls(outside)).toEqual(["bar.ts"]);
    expect(readFileSync(join(outside, "bar.ts"), "utf8")).toBe("outside\n");
  });

  it("gives a clean working tree the same tree hash as HEAD, including modes and symlinks", async () => {
    const repo = initRepo();
    write(repo, { "src/a.ts": "a\n", "run.sh": "#!/bin/sh\n" });
    makeExecutable(repo, "run.sh");
    symlinkSync("src/a.ts", join(repo, "link.ts"));
    commit(repo, "c1");
    const cache = tempDir();
    const s = await materialize(repo, "worktree", { cacheRoot: cache });
    expect(s.treeHash).toBe(tree(repo));
    expect(readlinkSync(join(s.dir, "link.ts"))).toBe("src/a.ts");
  });

  it("is stable across materialisations and file creation order, and tracks content", async () => {
    const files: Record<string, string> = { "src/z.ts": "z\n", "src/a.ts": "a\n", "README.md": "r\n", "src/deep/x.ts": "x\n" };
    const repoA = initRepo();
    write(repoA, files);
    const repoB = initRepo();
    for (const k of Object.keys(files).reverse()) write(repoB, { [k]: files[k]! });
    utimesSync(join(repoB, "src/a.ts"), new Date(0), new Date(0));
    const cache = tempDir();

    const a1 = await materialize(repoA, "worktree", { cacheRoot: cache });
    const a2 = await materialize(repoA, "worktree", { cacheRoot: cache });
    const b = await materialize(repoB, "worktree", { cacheRoot: tempDir() });
    expect(a2.treeHash).toBe(a1.treeHash);
    expect(b.treeHash).toBe(a1.treeHash);

    write(repoA, { "src/a.ts": "changed\n" });
    const a3 = await materialize(repoA, "worktree", { cacheRoot: cache });
    expect(a3.treeHash).not.toBe(a1.treeHash);
    expect(readFileSync(join(a3.dir, "src/a.ts"), "utf8")).toBe("changed\n");
  });
});

describe("node_modules", () => {
  it("is symlinked into the snapshot, never copied", async () => {
    const repo = initRepo();
    write(repo, { ".gitignore": "node_modules/\n", "a.ts": "a\n", "node_modules/pkg/index.js": "x\n" });
    commit(repo, "c1");
    for (const ref of ["HEAD", "worktree"]) {
      const s = await materialize(repo, ref, { cacheRoot: tempDir() });
      const link = join(s.dir, "node_modules");
      expect(lstatSync(link).isSymbolicLink(), ref).toBe(true);
      expect(readlinkSync(link)).toBe(join(repo, "node_modules"));
      expect(readFileSync(join(link, "pkg/index.js"), "utf8")).toBe("x\n");
    }
  });

  it("re-points a shared snapshot's link to the current repo, and drops it when the repo has none", async () => {
    const write2 = { ".gitignore": "node_modules/\n", "a.ts": "a\n" };
    const repoA = initRepo();
    write(repoA, { ...write2, "node_modules/x": "A\n" });
    commit(repoA, "c1");
    const repoB = initRepo();
    write(repoB, { ...write2, "node_modules/x": "B\n" });
    commit(repoB, "c1");
    const repoC = initRepo();
    write(repoC, write2);
    commit(repoC, "c1");
    const cache = tempDir();
    const sa = await materialize(repoA, "HEAD", { cacheRoot: cache });
    const sb = await materialize(repoB, "HEAD", { cacheRoot: cache });
    expect(sb.dir).toBe(sa.dir);
    expect(readFileSync(join(sb.dir, "node_modules/x"), "utf8")).toBe("B\n");
    const sc = await materialize(repoC, "HEAD", { cacheRoot: cache });
    expect(existsSync(join(sc.dir, "node_modules"))).toBe(false);
  });
});
