/**
 * Source resolution for `verify` (architecture.md steps 1–2): which snapshots, which diff.
 *
 * - diff `base..head`: base snapshot at merge-base(base, head) (see git.ts), head at head,
 *   diff = `git diff --name-status -M` between them.
 * - `at <commit>` and the working tree: full scans. No base snapshot; the diff lists every head
 *   file as `added`, matching `base = emptyFacts()`, so the checked set is the whole snapshot.
 *
 * Config is always read from head (the snapshot), and in diff mode also from base for GATE-001.
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { ChangedFile, InputMode, Report, Snapshot } from "../types.js";
import { changedFiles, changedLines, resolveRange } from "./git.js";
import { materializeWithFiles, WORKTREE_REF, type MaterializeOptions, type SkippedPath } from "./snapshot.js";

export * from "./git.js";
export * from "./snapshot.js";
export * from "./checked.js";

/** Same shape as the CLI's VerifyTarget, so a parsed command can be passed straight in. */
export type InputSpec =
  | { mode: "tree" }
  | { mode: "diff"; base: string; head: string }
  | { mode: "at"; commit: string };

export interface ResolvedInput {
  mode: InputMode;
  base?: Snapshot;
  head: Snapshot;
  diff: ChangedFile[];          // sorted by path
  headFiles: string[];          // every file in the head snapshot, sorted
  baseFiles?: string[];         // every file in the base snapshot, sorted (diff mode)
  skipped: SkippedPath[];       // head files left out of the snapshot (working tree only), for Report.notChecked
}

export interface ResolveOptions {
  cacheRoot?: string;
  /** Working-tree mode: directories (repo-relative) not to snapshot, e.g. the output dir. */
  excludeDirs?: readonly string[];
}

export async function resolveInput(repoRoot: string, spec: InputSpec, opts: ResolveOptions = {}): Promise<ResolvedInput> {
  const mopts: MaterializeOptions = {
    ...(opts.cacheRoot !== undefined ? { cacheRoot: opts.cacheRoot } : {}),
    ...(opts.excludeDirs !== undefined ? { excludeDirs: opts.excludeDirs } : {}),
  };
  if (spec.mode === "diff") {
    const range = await resolveRange(repoRoot, spec.base, spec.head);
    const base = await materializeWithFiles(repoRoot, range.base.ref, { ...mopts, commit: range.base.commit });
    const head = await materializeWithFiles(repoRoot, range.head.ref, { ...mopts, commit: range.head.commit });
    const names = await changedFiles(repoRoot, range.base.commit, range.head.commit);
    const lines = await changedLines(repoRoot, range.base.commit, range.head.commit);
    const diff = names.map((c) => {
      const r = lines.get(c.path);
      return c.status !== "deleted" && r ? { ...c, addedLines: r } : c;
    });
    return { mode: "diff", base: base.snapshot, head: head.snapshot, diff, headFiles: head.files, baseFiles: base.files, skipped: [] };
  }
  const head = await materializeWithFiles(repoRoot, spec.mode === "at" ? spec.commit : "worktree", mopts);
  const diff: ChangedFile[] = head.files.map((path) => ({ path, status: "added" }));
  return { mode: spec.mode, head: head.snapshot, diff, headFiles: head.files, skipped: head.skipped };
}

/**
 * `Report.input` for a resolved input: resolved commit SHAs, never ref names, so `main..patch-b`
 * locally and `origin/main..HEAD` in CI give byte-identical reports. base = the merge-base sha;
 * head = the head sha, or "WORKTREE" for the working tree. No absolute paths.
 */
export function reportInput(input: ResolvedInput): Report["input"] {
  return {
    mode: input.mode,
    ...(input.base ? { base: input.base.commit ?? WORKTREE_REF } : {}),
    head: input.head.commit ?? WORKTREE_REF,
    treeHash: input.head.treeHash,
  };
}

/** A file from a snapshot as UTF-8, or null when it doesn't exist (e.g. aicek.yml at base). */
export async function readSnapshotFile(snapshot: Snapshot, path: string): Promise<string | null> {
  try {
    return await readFile(join(snapshot.dir, path), "utf8");
  } catch {
    return null;
  }
}
