import { afterAll, describe, expect, it } from "vitest";
import { ConfigError } from "../../src/errors.js";
import { changedFiles, filesAt, mergeBase, parseNameStatus, parseRange, readFileAt, resolveCommit, resolveRange } from "../../src/source/git.js";
import { cleanupTemps, commit, gitc, initRepo, remove, write } from "./helpers.js";

afterAll(cleanupTemps);

describe("parseRange", () => {
  it("splits base..head", () => {
    expect(parseRange("main..HEAD")).toEqual({ base: "main", head: "HEAD" });
    expect(parseRange("origin/main..feat/x")).toEqual({ base: "origin/main", head: "feat/x" });
  });
  it("rejects three dots, empty sides and extra ranges", () => {
    for (const s of ["main...HEAD", "..HEAD", "main..", "main", "a..b..c", ""]) {
      expect(() => parseRange(s), s).toThrow(ConfigError);
    }
  });
});

describe("refs and ranges", () => {
  it("resolves refs and rejects unknown ones", async () => {
    const repo = initRepo();
    write(repo, { "a.ts": "1\n" });
    const c1 = commit(repo, "c1");
    expect(await resolveCommit(repo, "main")).toBe(c1);
    expect(await resolveCommit(repo, "HEAD")).toBe(c1);
    expect(await resolveCommit(repo, c1.slice(0, 10))).toBe(c1);
    await expect(resolveCommit(repo, "nope")).rejects.toBeInstanceOf(ConfigError);
    await expect(resolveCommit(repo, "--all")).rejects.toBeInstanceOf(ConfigError);
  });

  it("diffs against the merge base, so later base-branch commits are not the PR's changes", async () => {
    const repo = initRepo();
    write(repo, { "shared.ts": "1\n" });
    const root = commit(repo, "root");
    gitc(repo, "checkout", "-q", "-b", "feat");
    write(repo, { "feat.ts": "f\n" });
    const feat = commit(repo, "feat");
    gitc(repo, "checkout", "-q", "main");
    write(repo, { "main-only.ts": "m\n" });
    const mainTip = commit(repo, "main moves on");

    expect(await mergeBase(repo, mainTip, feat)).toBe(root);
    const r = await resolveRange(repo, "main", "feat");
    expect(r).toEqual({ base: { ref: "main", commit: root }, head: { ref: "feat", commit: feat }, baseTip: mainTip });
    expect(await changedFiles(repo, r.base.commit, r.head.commit)).toEqual([{ path: "feat.ts", status: "added" }]);
  });

  it("reports unrelated histories as a config error", async () => {
    const repo = initRepo();
    write(repo, { "a.ts": "1\n" });
    commit(repo, "a");
    gitc(repo, "checkout", "-q", "--orphan", "other");
    gitc(repo, "rm", "-q", "-rf", ".");
    write(repo, { "b.ts": "2\n" });
    commit(repo, "b");
    await expect(resolveRange(repo, "main", "other")).rejects.toBeInstanceOf(ConfigError);
  });
});

describe("changedFiles", () => {
  it("detects added, modified, deleted and renamed files, sorted byte-wise", async () => {
    const repo = initRepo();
    const body = Array.from({ length: 20 }, (_, i) => `export const v${i} = ${i};`).join("\n") + "\n";
    write(repo, { "src/old-name.ts": body, "src/keep.ts": "1\n", "src/gone.ts": "x\n", "a b/ü.ts": "u\n" });
    const c1 = commit(repo, "c1");
    gitc(repo, "mv", "src/old-name.ts", "src/new-name.ts");
    write(repo, { "src/keep.ts": "2\n", "Z.ts": "z\n", "src/new-name.ts": body + "export const extra = 1;\n", "a b/ü.ts": "v\n" });
    remove(repo, "src/gone.ts");
    const c2 = commit(repo, "c2");

    expect(await changedFiles(repo, c1, c2)).toEqual([
      { path: "Z.ts", status: "added" },
      { path: "a b/ü.ts", status: "modified" },
      { path: "src/gone.ts", status: "deleted" },
      { path: "src/keep.ts", status: "modified" },
      { path: "src/new-name.ts", status: "renamed", oldPath: "src/old-name.ts" },
    ]);
  });

  it("ignores the user's diff.renames config", async () => {
    const repo = initRepo();
    write(repo, { "a.ts": "line one\nline two\nline three\n" });
    const c1 = commit(repo, "c1");
    gitc(repo, "config", "diff.renames", "false");
    gitc(repo, "mv", "a.ts", "b.ts");
    const c2 = commit(repo, "c2");
    expect(await changedFiles(repo, c1, c2)).toEqual([{ path: "b.ts", status: "renamed", oldPath: "a.ts" }]);
  });

  it("parses type changes and rejects unknown codes", () => {
    expect(parseNameStatus("T\0link\0")).toEqual([{ path: "link", status: "modified" }]);
    expect(() => parseNameStatus("X\0f\0")).toThrow();
    expect(() => parseNameStatus("R100\0only-old\0")).toThrow();
  });
});

describe("files at a ref", () => {
  it("lists files and reads one, or null when missing", async () => {
    const repo = initRepo();
    write(repo, { "aicek.yml": "version: 1\n", "src/b.ts": "b\n", "src/a.ts": "a\n", "[x].ts": "lit\n" });
    const c1 = commit(repo, "c1");
    write(repo, { "aicek.yml": "version: 2\n" });
    expect(await filesAt(repo, c1)).toEqual(["[x].ts", "aicek.yml", "src/a.ts", "src/b.ts"]);
    expect(await readFileAt(repo, c1, "aicek.yml")).toBe("version: 1\n");
    expect(await readFileAt(repo, null, "aicek.yml")).toBe("version: 2\n");
    expect(await readFileAt(repo, c1, "missing.yml")).toBeNull();
    expect(await readFileAt(repo, c1, "src")).toBeNull();
    expect(await readFileAt(repo, c1, "[x].ts")).toBe("lit\n");
    expect(await readFileAt(repo, null, "missing.yml")).toBeNull();
  });

  it("never lets a ref or path be parsed as an option", async () => {
    const repo = initRepo();
    write(repo, { "-p.yml": "dash\n" });
    const c1 = commit(repo, "c1");
    expect(await readFileAt(repo, c1, "-p.yml")).toBe("dash\n");
    await expect(readFileAt(repo, "--output=/dev/null", "-p.yml")).rejects.toThrow();
    await expect(readFileAt(repo, "-p", "x")).rejects.toThrow();
  });
});
