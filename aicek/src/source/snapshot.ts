/**
 * Snapshot directories (architecture.md "What verify does" step 2). Every later step reads files
 * from a snapshot, never from the working tree, so diff, `at` and working-tree modes share one path.
 *
 * Layout: `<cacheRoot>/snap-<treeHash>/`, where cacheRoot defaults to `$TMPDIR/aicek`. A snapshot is
 * built in a temp directory next to it and renamed into place, and it is complete only when its
 * marker file (`.aicek-snapshot`, containing the tree hash) is present. A complete snapshot is reused.
 *
 * Tree hash:
 * - a commit: git's own tree hash (`<commit>^{tree}`);
 * - the working tree: also a real git tree hash, computed in a throwaway index from
 *   `git ls-files -co --exclude-standard` (blob ids from `git hash-object`, file modes from lstat,
 *   `git write-tree --missing-ok`). It depends only on paths, contents and modes, never on mtimes or
 *   creation order, and a clean working tree gets the same hash as `HEAD^{tree}`.
 *   Side effect: write-tree stores the small tree objects in the repo's object database (unreferenced,
 *   removed by `git gc`); blobs are not written.
 *
 * The repo's `node_modules` (if any) is symlinked into the snapshot as `node_modules`, so tools run
 * from the snapshot resolve the same pinned binaries. Snapshot.dir is absolute and must never reach
 * a report.
 */
import { randomBytes } from "node:crypto";
import { lstat, mkdir, readFile, readlink, rename, rm, symlink, writeFile, copyFile, chmod } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { ToolError } from "../errors.js";
import { run } from "../util/exec.js";
import { sortBytes } from "../util/sort.js";
import type { Snapshot } from "../types.js";
import { filesAt, git, resolveCommit, treeOf } from "./git.js";

/** `Snapshot.ref` of a working-tree snapshot. */
export const WORKTREE_REF = "WORKTREE";
/** Marker file at the root of every complete snapshot. Not part of the repo's files. */
export const SNAPSHOT_MARKER = ".aicek-snapshot";

export interface MaterializeOptions {
  /** Use this commit instead of resolving `ref` (e.g. the merge base, keeping the ref name for display). */
  commit?: string;
  /** Where snapshots live; default `$TMPDIR/aicek`. */
  cacheRoot?: string;
}

/** A snapshot plus the repo files it contains (sorted byte-wise; excludes the marker and node_modules link). */
export interface MaterializedSnapshot {
  snapshot: Snapshot;
  files: string[];
}

export function defaultCacheRoot(): string {
  return join(tmpdir(), "aicek");
}

/**
 * Materialise `ref` (any commit-ish) or the working tree (`"worktree"`) of `repoRoot` on disk.
 * A branch literally named `worktree` must be written as `refs/heads/worktree`.
 */
export async function materialize(repoRoot: string, ref: string, opts: MaterializeOptions = {}): Promise<Snapshot> {
  return (await materializeWithFiles(repoRoot, ref, opts)).snapshot;
}

/** Like `materialize`, and also returns the snapshot's file list. */
export async function materializeWithFiles(repoRoot: string, ref: string, opts: MaterializeOptions = {}): Promise<MaterializedSnapshot> {
  const root = resolve(repoRoot);
  const cacheRoot = resolve(opts.cacheRoot ?? defaultCacheRoot());
  await mkdir(cacheRoot, { recursive: true });

  if (ref === "worktree" || ref === WORKTREE_REF) {
    const entries = await worktreeEntries(root);
    const treeHash = await worktreeTreeHash(root, entries, cacheRoot);
    const dir = await ensureSnapshot(cacheRoot, treeHash, (tmp) => copyEntries(root, entries, tmp));
    await linkNodeModules(root, dir);
    return { snapshot: { ref: WORKTREE_REF, commit: null, treeHash, dir }, files: entries.map((e) => e.path) };
  }

  const commit = opts.commit ?? (await resolveCommit(root, ref));
  const treeHash = await treeOf(root, commit);
  const dir = await ensureSnapshot(cacheRoot, treeHash, (tmp) => extractArchive(root, commit, tmp));
  await linkNodeModules(root, dir);
  return { snapshot: { ref, commit, treeHash, dir }, files: await filesAt(root, commit) };
}

/** True when `dir` holds a complete snapshot of `treeHash`. */
async function isComplete(dir: string, treeHash: string): Promise<boolean> {
  try {
    return (await readFile(join(dir, SNAPSHOT_MARKER), "utf8")) === `${treeHash}\n`;
  } catch {
    return false;
  }
}

/** Reuse `snap-<treeHash>` if complete; otherwise build it in a temp dir and rename it into place. */
async function ensureSnapshot(cacheRoot: string, treeHash: string, build: (tmp: string) => Promise<void>): Promise<string> {
  if (!/^[0-9a-f]{40,64}$/.test(treeHash)) throw new ToolError(`unexpected tree hash: ${treeHash}`);
  const dir = join(cacheRoot, `snap-${treeHash}`);
  if (await isComplete(dir, treeHash)) return dir;

  const tmp = join(cacheRoot, `.tmp-snap-${treeHash}-${process.pid}-${randomBytes(6).toString("hex")}`);
  await mkdir(tmp, { recursive: true });
  try {
    await build(tmp);
    await writeFile(join(tmp, SNAPSHOT_MARKER), `${treeHash}\n`);
    for (let attempt = 0; ; attempt++) {
      try {
        await rename(tmp, dir);
        return dir;
      } catch (e) {
        const code = (e as NodeJS.ErrnoException).code;
        if (code !== "EEXIST" && code !== "ENOTEMPTY" && code !== "EPERM") throw e;
        // Someone else finished first: use theirs. A leftover without a marker is removed once.
        if (await isComplete(dir, treeHash)) return dir;
        if (attempt > 0) throw e;
        await rm(dir, { recursive: true, force: true });
      }
    }
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
}

/** `git archive <commit>` extracted into `dest`. Archiving the commit (not the tree) fixes file mtimes to the commit time. */
async function extractArchive(repoRoot: string, commit: string, dest: string): Promise<void> {
  const tar = `${dest}.tar`;
  try {
    await git(repoRoot, ["archive", "--format=tar", `--output=${tar}`, "--end-of-options", commit]);
    const r = await run("tar", ["-xf", tar, "-C", dest, "--no-same-owner"], { cwd: dest });
    if (r.exitCode !== 0) throw new ToolError(`tar failed (exit ${r.exitCode}): ${r.stderr.trim()}`);
  } finally {
    await rm(tar, { force: true });
  }
}

interface WorktreeEntry {
  path: string;
  kind: "file" | "symlink";
  mode: "100644" | "100755" | "120000";
}

/** Tracked and untracked-but-not-ignored files that exist on disk, sorted. Directories (submodules, nested repos) are skipped. */
async function worktreeEntries(repoRoot: string): Promise<WorktreeEntry[]> {
  const out = await git(repoRoot, ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--full-name"]);
  const paths = sortBytes([...new Set(out.split("\0").filter((p) => p !== "" && !p.endsWith("/")))]);
  const entries: WorktreeEntry[] = [];
  for (const path of paths) {
    let st;
    try {
      st = await lstat(join(repoRoot, path));
    } catch {
      continue; // tracked but deleted in the working tree
    }
    if (st.isSymbolicLink()) entries.push({ path, kind: "symlink", mode: "120000" });
    else if (st.isFile()) entries.push({ path, kind: "file", mode: st.mode & 0o111 ? "100755" : "100644" });
  }
  return entries;
}

/** Git tree hash of the entries, built in a throwaway index (see the module comment). */
async function worktreeTreeHash(repoRoot: string, entries: WorktreeEntry[], cacheRoot: string): Promise<string> {
  const files = entries.filter((e) => e.kind === "file");
  for (const f of files) if (f.path.includes("\n")) throw new ToolError(`file name with a newline is not supported: ${JSON.stringify(f.path)}`);

  const blobs = new Map<string, string>();
  if (files.length > 0) {
    const out = await git(repoRoot, ["hash-object", "--stdin-paths"], { input: files.map((f) => `${f.path}\n`).join("") });
    const ids = out.split("\n").filter(Boolean);
    if (ids.length !== files.length) throw new ToolError("git hash-object returned an unexpected number of ids");
    files.forEach((f, i) => blobs.set(f.path, ids[i]!));
  }
  for (const s of entries.filter((e) => e.kind === "symlink")) {
    const target = await readlink(join(repoRoot, s.path));
    blobs.set(s.path, (await git(repoRoot, ["hash-object", "--stdin"], { input: target })).trim());
  }

  const index = join(cacheRoot, `.tmp-index-${process.pid}-${randomBytes(6).toString("hex")}`);
  const env = { GIT_INDEX_FILE: index };
  try {
    const info = entries.map((e) => `${e.mode} ${blobs.get(e.path)}\t${e.path}\0`).join("");
    await git(repoRoot, ["update-index", "-z", "--index-info"], { env, input: info });
    return (await git(repoRoot, ["write-tree", "--missing-ok"], { env })).trim();
  } finally {
    await rm(index, { force: true });
    await rm(`${index}.lock`, { force: true });
  }
}

async function copyEntries(repoRoot: string, entries: WorktreeEntry[], dest: string): Promise<void> {
  for (const e of entries) {
    const to = join(dest, e.path);
    await mkdir(dirname(to), { recursive: true });
    if (e.kind === "symlink") {
      await symlink(await readlink(join(repoRoot, e.path)), to);
    } else {
      await copyFile(join(repoRoot, e.path), to);
      await chmod(to, e.mode === "100755" ? 0o755 : 0o644);
    }
  }
}

/**
 * Point `<dir>/node_modules` at the repo's node_modules. A snapshot shared between clones gets its
 * link re-pointed atomically; a real node_modules directory inside the snapshot is left alone.
 */
async function linkNodeModules(repoRoot: string, dir: string): Promise<void> {
  const src = join(repoRoot, "node_modules");
  const link = join(dir, "node_modules");
  const srcExists = await lstat(src).then((s) => s.isDirectory() || s.isSymbolicLink(), () => false);
  const cur = await lstat(link).catch(() => null);
  if (cur && !cur.isSymbolicLink()) return;
  if (!srcExists) {
    if (cur) await rm(link, { force: true });
    return;
  }
  if (cur && (await readlink(link)) === src) return;
  const tmp = `${link}.tmp-${process.pid}-${randomBytes(6).toString("hex")}`;
  await symlink(src, tmp, "dir");
  await rename(tmp, link);
}
