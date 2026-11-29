/** Shared-TMPDIR hardening of the snapshot cache, probe workspaces and the coverage LCOV path. */
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { ToolError } from "../../src/errors.js";
import { Workspace } from "../../src/probe/run.js";
import { runCoverage } from "../../src/score/index.js";
import { materialize } from "../../src/source/snapshot.js";
import { cleanupTemps, commit, initRepo, tempDir, write } from "./helpers.js";

afterAll(cleanupTemps);

function repoWithCommit(): string {
  const repo = initRepo();
  write(repo, { "src/a.ts": "a\n" });
  commit(repo, "c1");
  return repo;
}

describe("snapshot cache root and entries", () => {
  it("a symlinked cache root is refused", async () => {
    const repo = repoWithCommit();
    const real = tempDir();
    const link = join(tempDir(), "aicek");
    symlinkSync(real, link, "dir");
    await expect(materialize(repo, "main", { cacheRoot: link })).rejects.toBeInstanceOf(ToolError);
    expect(readdirSync(real)).toEqual([]);
  });

  it("a group/other-writable cache root is refused", async () => {
    const repo = repoWithCommit();
    const root = tempDir();
    chmodSync(root, 0o777);
    await expect(materialize(repo, "main", { cacheRoot: root })).rejects.toBeInstanceOf(ToolError);
  });

  it("a snapshot dir others can write to is not reused; it is rebuilt", async () => {
    const repo = repoWithCommit();
    const root = tempDir();
    const s = await materialize(repo, "main", { cacheRoot: root });
    writeFileSync(join(s.dir, "src", "a.ts"), "tampered\n");
    chmodSync(s.dir, 0o777);
    const again = await materialize(repo, "main", { cacheRoot: root });
    expect(readFileSync(join(again.dir, "src", "a.ts"), "utf8")).toBe("a\n");
  });

  it("a symlinked marker is not trusted", async () => {
    const repo = repoWithCommit();
    const root = tempDir();
    const s = await materialize(repo, "main", { cacheRoot: root });
    const decoy = join(tempDir(), "marker");
    writeFileSync(decoy, `${s.treeHash}\n`);
    const marker = `${s.dir}.ok`;
    writeFileSync(join(s.dir, "src", "a.ts"), "tampered\n");
    unlinkSync(marker);
    symlinkSync(decoy, marker);
    const again = await materialize(repo, "main", { cacheRoot: root });
    expect(readFileSync(join(again.dir, "src", "a.ts"), "utf8")).toBe("a\n");
  });
});


describe("probe workspace", () => {
  it("close() removes only its own probe-* dir, never the shared <treeHash> dir", async () => {
    const root = tempDir();
    const treeHash = "2".repeat(40);
    const snap = { ref: "HEAD", commit: treeHash, treeHash, dir: tempDir() };
    const ws = await Workspace.open(snap, root);
    writeFileSync(join(root, treeHash, "facts-x.json"), "keep");
    await ws.close();
    expect(existsSync(ws.root)).toBe(false);
    expect(readFileSync(join(root, treeHash, "facts-x.json"), "utf8")).toBe("keep");
  });
});

describe("coverage LCOV path", () => {
  const metrics = {
    metrics: { coverage: { command: "node gen.mjs", lcov: "coverage/lcov.info" }, crap: { max: 30, severity: "medium" as const }, score: { formula: "crap_dup_sites" as const, max_increase: null, w_entropy: 0 } },
  };
  const WRITES = `
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
mkdirSync("coverage", { recursive: true });
writeFileSync("coverage/lcov.info", "SF:" + join(process.cwd(), "src/a.ts") + "\\nDA:1,2\\nend_of_record\\n");
`;
  function snapshotWithLinkedCoverage(script: string, outside: string) {
    const dir = tempDir("aicek-cov-link-");
    writeFileSync(join(dir, "gen.mjs"), script);
    mkdirSync(join(dir, "src"));
    writeFileSync(join(dir, "src", "a.ts"), "export const a = 1;\n");
    symlinkSync(outside, join(dir, "coverage"), "dir");
    const treeHash = "3".repeat(40);
    return { ref: "HEAD", commit: treeHash, treeHash, dir };
  }

  it("an LCOV reached through a symlinked directory is treated as missing", async () => {
    const outside = tempDir("aicek-cov-out-");
    const r = await runCoverage(snapshotWithLinkedCoverage(WRITES, outside), metrics, { cacheRoot: tempDir() });
    expect(r.lcov).toBeNull();
    expect(r.notes).toEqual(["coverage command wrote no LCOV at coverage/lcov.info: coverage counts as 0 %"]);
  });

  it("a file outside the copy behind the link is not deleted", async () => {
    const outside = tempDir("aicek-cov-out-");
    writeFileSync(join(outside, "lcov.info"), "precious");
    const r = await runCoverage(snapshotWithLinkedCoverage("", outside), metrics, { cacheRoot: tempDir() });
    expect(r.lcov).toBeNull();
    expect(readFileSync(join(outside, "lcov.info"), "utf8")).toBe("precious");
  });
});
