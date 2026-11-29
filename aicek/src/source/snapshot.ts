/**
 * Snapshot directories (architecture.md "What verify does" step 2). Every later step reads files
 * from a snapshot, never from the working tree, so diff, `at` and working-tree modes share one path.
 *
 * Layout: `<cacheRoot>/snap-<treeHash>/`, where cacheRoot defaults to `$TMPDIR/aicek`. A snapshot is
 * built in a temp directory next to it and renamed into place; then the sibling marker
 * `snap-<treeHash>.ok` (containing the tree hash) is written, also via temp file + rename. The marker
 * lives outside the snapshot tree, so no repo file can collide with it or redirect it. A snapshot is
 * reused only when the directory and a valid marker both exist. A stale directory is never deleted
 * in place: it is first renamed to a unique name (atomic), so a snapshot another process has just
 * renamed in can't be half-deleted.
 *
 * Path safety: a commit's tree is checked before extraction (no `.`/`..`/empty components, no entry
 * below a symlink entry, no duplicates); a bad tree is a ToolError. In working-tree mode, entries
 * whose path goes through a symlinked directory are skipped and reported in `skipped`, and every
 * write into the snapshot first checks (lstat) that no ancestor inside it is a symlink.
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
import { readCacheFile, trustedCacheRoot, trustedDir } from "../util/cache-dir.js";
import { run } from "../util/exec.js";
import { sortBytes } from "../util/sort.js";
import type { Snapshot } from "../types.js";
import { filesAt, git, resolveCommit, treeOf } from "./git.js";

/** `Snapshot.ref` of a working-tree snapshot. */
export const WORKTREE_REF = "WORKTREE";
/** Suffix of the completion marker next to each snapshot dir: `snap-<treeHash>.ok`. */
export const SNAPSHOT_MARKER_SUFFIX = ".ok";

/** A repo file left out of a snapshot, and why (shape of Report.notChecked). */
export interface SkippedPath {
  site: string;
  reason: string;
}

export interface MaterializeOptions {
  /** Use this commit instead of resolving `ref` (e.g. the merge base, keeping the ref name for display). */
  commit?: string;
  /** Where snapshots live; default `$TMPDIR/aicek`. */
  cacheRoot?: string;
  /** Working tree only: repo-relative directories left out silently (the output dir, so reports don't feed back into the next run). */
  excludeDirs?: readonly string[];
}

/** A snapshot plus the repo files it contains (sorted byte-wise; excludes the node_modules link). */
export interface MaterializedSnapshot {
  snapshot: Snapshot;
  files: string[];
  skipped: SkippedPath[];       // sorted by site; only the working tree can skip files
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
  if (trustedCacheRoot(cacheRoot) === null) throw new ToolError(`cache directory ${cacheRoot} is not safe to use (not a private directory owned by this user); remove it or set TMPDIR to a private directory`);

  if (ref === "worktree" || ref === WORKTREE_REF) {
    const { entries, skipped } = await worktreeEntries(root, opts.excludeDirs ?? []);
    const treeHash = await worktreeTreeHash(root, entries, cacheRoot);
    const dir = await ensureSnapshot(cacheRoot, treeHash, (tmp) => copyEntries(root, entries, tmp));
    await linkNodeModules(root, dir);
    return { snapshot: { ref: WORKTREE_REF, commit: null, treeHash, dir }, files: entries.map((e) => e.path), skipped };
  }

  const commit = opts.commit ?? (await resolveCommit(root, ref));
  const treeHash = await treeOf(root, commit);
  const dir = await ensureSnapshot(cacheRoot, treeHash, (tmp) => extractArchive(root, commit, tmp));
  await linkNodeModules(root, dir);
  return { snapshot: { ref, commit, treeHash, dir }, files: await filesAt(root, commit), skipped: [] };
}

const uniq = (): string => `${process.pid}-${randomBytes(6).toString("hex")}`;

/** True when `dir` is a real directory (not a symlink) and its sibling marker is a regular file naming `treeHash`. */
async function isComplete(dir: string, treeHash: string): Promise<boolean> {
  try {
    // lstat both: a symlinked snapshot dir or marker is never trusted (or followed).
    if (!trustedDir(dir)) return false;                        // real directory, ours, not group/other writable
    const marker = `${dir}${SNAPSHOT_MARKER_SUFFIX}`;
    return readCacheFile(marker) === `${treeHash}\n`;         // O_NOFOLLOW, regular file, size-capped
  } catch {
    return false;
  }
}

/** Write the marker via a temp file + rename, so a planted symlink at the marker path is replaced, not followed. */
async function writeMarker(dir: string, treeHash: string): Promise<void> {
  const marker = `${dir}${SNAPSHOT_MARKER_SUFFIX}`;
  const tmp = `${marker}.tmp-${uniq()}`;
  await writeFile(tmp, `${treeHash}\n`, { flag: "wx" });
  await rename(tmp, marker);
}

/** Atomically move `path` out of the way, then delete it. Never deletes in place. */
async function moveAsideAndRemove(cacheRoot: string, path: string): Promise<void> {
  const trash = join(cacheRoot, `.trash-${uniq()}`);
  try {
    await rename(path, trash);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return;
    throw e;
  }
  await rm(trash, { recursive: true, force: true });
}

/** Reuse `snap-<treeHash>` if complete; otherwise build it in a temp dir and rename it into place. */
async function ensureSnapshot(cacheRoot: string, treeHash: string, build: (tmp: string) => Promise<void>): Promise<string> {
  if (!/^[0-9a-f]{40,64}$/.test(treeHash)) throw new ToolError(`unexpected tree hash: ${treeHash}`);
  const dir = join(cacheRoot, `snap-${treeHash}`);
  if (await isComplete(dir, treeHash)) return dir;

  const tmp = join(cacheRoot, `.tmp-snap-${treeHash}-${uniq()}`);
  await mkdir(tmp, { mode: 0o700 });
  try {
    await build(tmp);
    for (let attempt = 0; ; attempt++) {
      try {
        await rename(tmp, dir);
        break;
      } catch (e) {
        const code = (e as NodeJS.ErrnoException).code;
        if (code !== "EEXIST" && code !== "ENOTEMPTY" && code !== "EPERM" && code !== "ENOTDIR") throw e;
        // Someone else finished first: use theirs.
        if (await isComplete(dir, treeHash)) return dir;
        // A stale leftover, or another builder between its rename and its marker. Every directory that
        // reaches this path is a complete build of the same tree, so replacing it is safe.
        if (attempt >= 3) throw e;
        await moveAsideAndRemove(cacheRoot, dir);
      }
    }
    await writeMarker(dir, treeHash);
    return dir;
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
}

/** One entry of `git ls-tree -r -t`. */
export interface TreeEntry {
  mode: string;
  type: string;
  path: string;
}

/** True for a repo-relative path with no empty, `.` or `..` component and no leading `/`. */
function isSafeRelPath(p: string): boolean {
  return p !== "" && !p.includes("\0") && p.split("/").every((c) => c !== "" && c !== "." && c !== "..");
}

/**
 * Entries that would make extraction write outside the snapshot or through a symlink: unsafe
 * components, an entry below a symlink entry, or a duplicate path. Git refuses to create such trees
 * normally, but `git mktree` accepts them. Exported for tests.
 */
export function unsafeTreeEntries(entries: readonly TreeEntry[]): string[] {
  const links = new Set(entries.filter((e) => e.mode === "120000").map((e) => e.path));
  const seen = new Set<string>();
  const bad = new Set<string>();
  for (const e of entries) {
    const parts = e.path.split("/");
    const underLink = parts.slice(0, -1).some((_, i) => links.has(parts.slice(0, i + 1).join("/")));
    if (!isSafeRelPath(e.path) || underLink || seen.has(e.path)) bad.add(e.path);
    seen.add(e.path);
  }
  return sortBytes([...bad]);
}

async function treeEntries(repoRoot: string, commit: string): Promise<TreeEntry[]> {
  const out = await git(repoRoot, ["ls-tree", "-r", "-t", "-z", "--full-tree", "--end-of-options", commit]);
  return out
    .split("\0")
    .filter(Boolean)
    .map((rec) => {
      const tab = rec.indexOf("\t");
      const [mode = "", type = ""] = rec.slice(0, tab).split(" ");
      return { mode, type, path: rec.slice(tab + 1) };
    });
}

/**
 * `git archive <commit>` extracted into `dest`, after checking the tree for unsafe paths.
 * Archiving the commit (not the tree) fixes file mtimes to the commit time.
 */
async function extractArchive(repoRoot: string, commit: string, dest: string): Promise<void> {
  const bad = unsafeTreeEntries(await treeEntries(repoRoot, commit));
  if (bad.length > 0) throw new ToolError(`refusing to extract ${commit}: unsafe paths in tree: ${bad.join(", ")}`);
  const tar = `${dest}.tar`;
  try {
    await git(repoRoot, ["archive", "--format=tar", `--output=${tar}`, "--end-of-options", commit]);
    const r = await run("tar", ["-xf", tar, "-C", dest, "--no-same-owner"], { cwd: dest });
    if (r.exitCode !== 0) throw new ToolError(`tar failed (exit ${r.exitCode}): ${r.stderr.trim()}`);
  } finally {
    await rm(tar, { force: true });
  }
}

/** True when some proper ancestor of `rel` below `root` is a symlink (or not a directory). */
async function hasLinkedAncestor(root: string, rel: string, cache?: Map<string, boolean>): Promise<boolean> {
  const parts = rel.split("/");
  for (let i = 1; i < parts.length; i++) {
    const prefix = parts.slice(0, i).join("/");
    let bad = cache?.get(prefix);
    if (bad === undefined) {
      const st = await lstat(join(root, prefix)).catch(() => null);
      bad = st !== null && !st.isDirectory();
      cache?.set(prefix, bad);
    }
    if (bad) return true;
  }
  return false;
}

interface WorktreeEntry {
  path: string;
  kind: "file" | "symlink";
  mode: "100644" | "100755" | "120000";
}

/**
 * Tracked and untracked-but-not-ignored files that exist on disk, sorted. Directories (submodules,
 * nested repos) are left out silently; paths through a symlinked directory or with unsafe
 * components are left out and reported.
 */
async function worktreeEntries(repoRoot: string, excludeDirs: readonly string[]): Promise<{ entries: WorktreeEntry[]; skipped: SkippedPath[] }> {
  const out = await git(repoRoot, ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--full-name"]);
  const paths = sortBytes([...new Set(out.split("\0").filter((p) => p !== "" && !p.endsWith("/")))]);
  const entries: WorktreeEntry[] = [];
  const skipped: SkippedPath[] = [];
  const ancestors = new Map<string, boolean>();
  for (const path of paths) {
    if (excludeDirs.some((d) => path === d || path.startsWith(`${d}/`))) continue;
    if (!isSafeRelPath(path)) {
      skipped.push({ site: path, reason: "unsafe path" });
      continue;
    }
    if (await hasLinkedAncestor(repoRoot, path, ancestors)) {
      skipped.push({ site: path, reason: "path goes through a symlink" });
      continue;
    }
    let st;
    try {
      st = await lstat(join(repoRoot, path));
    } catch {
      continue; // tracked but deleted in the working tree
    }
    if (st.isSymbolicLink()) entries.push({ path, kind: "symlink", mode: "120000" });
    else if (st.isFile()) entries.push({ path, kind: "file", mode: st.mode & 0o111 ? "100755" : "100644" });
  }
  return { entries, skipped };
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

  const index = join(cacheRoot, `.tmp-index-${uniq()}`);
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
    // worktreeEntries already dropped such paths; this guards the write itself.
    if (!isSafeRelPath(e.path) || (await hasLinkedAncestor(dest, e.path))) {
      throw new ToolError(`refusing to write ${e.path}: it would go through a symlink in the snapshot`);
    }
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
  const tmp = `${link}.tmp-${uniq()}`;
  await symlink(src, tmp, "dir");
  await rename(tmp, link);
}
