/**
 * Runs `metrics.coverage.command` for one snapshot (architecture.md step 3, config-format.md#metrics).
 *
 * Cached snapshots are shared between runs and must stay pristine, so the command never runs in the
 * snapshot itself: the snapshot is copied to a fresh directory
 * `<cacheRoot>/<treeHash>/coverage-<side>-<random>` (cacheRoot defaults to `$TMPDIR/aicek`; the random
 * suffix keeps concurrent runs on the same tree apart). Symlinks are copied as links, so the
 * snapshot's `node_modules` link still points at the repo's pinned install. A committed LCOV file at
 * the configured path is deleted from the copy first, so a stale file can never stand in for a run.
 * The command is split without a shell (util/exec.ts `splitCommand`) and run with the fixed
 * environment (LC_ALL=C, TZ=UTC, NO_COLOR, CI=1) and `node_modules/.bin` first on PATH. The LCOV is
 * parsed with paths made relative to the copy, then the copy is deleted.
 *
 * Failure is not a crash: no command, a non-zero exit, a timeout, a missing or empty LCOV all give
 * `lcov: null` plus a note. The caller counts such functions as 0 % with an INFO finding (score.md).
 * Notes never contain absolute paths or tool output, so they can go into the report as-is.
 *
 * Determinism is partly the user's command's job: for vitest use
 * `--pool=forks --maxWorkers=1 --no-file-parallelism` and no `--sequence.shuffle` (determinism.md).
 * Hit counts can still differ if tests are order- or time-dependent; the LCOV hash in the report
 * makes that visible.
 */
import { randomBytes } from "node:crypto";
import { cp, lstat, readFile, realpath, rm } from "node:fs/promises";
import { join, posix, sep } from "node:path";
import type { AicekConfig } from "../config/schema.js";
import { ConfigError, ToolError } from "../errors.js";
import { defaultCacheRoot } from "../source/snapshot.js";
import type { Snapshot } from "../types.js";
import { trustedCacheDir } from "../util/cache-dir.js";
import { isForbiddenCommand, run, splitCommand } from "../util/exec.js";
import { coverageCacheEntry, readCoverageEntry, writeCoverageEntry } from "./coverage-cache.js";
import { lcovHash, parseLcov, type LcovData } from "./lcov.js";
import { reportDetail } from "../util/progress.js";

export type CoverageSide = "base" | "head";

export interface CoverageOptions {
  side?: CoverageSide;          // default "head"; names the copy directory
  cacheRoot?: string;           // default `$TMPDIR/aicek`
  /** Reuse and store the result of a successful run (coverage-cache.ts). Default false; the engine enables it for the base side only. */
  cache?: boolean;
  timeoutMs?: number;           // default 10 minutes
}

export interface CoverageResult {
  lcovPath: string | null;      // the configured repo-relative LCOV path, when it was read
  lcovHash: string | null;      // sha256 over the canonical parsed LCOV (lcov.ts lcovHash)
  lcov: LcovData | null;
  notes: string[];              // why coverage is missing or partial; no absolute paths
}

const DEFAULT_TIMEOUT_MS = 10 * 60 * 1000;

/** True for a safe repo-relative path (no absolute path, no `..`). */
function safeRelPath(p: string): boolean {
  const n = posix.normalize(p.replaceAll("\\", "/"));
  return !n.startsWith("/") && !/^[A-Za-z]:\//.test(n) && n !== "." && n !== ".." && !n.startsWith("../");
}

const missing = (notes: string[]): CoverageResult => ({ lcovPath: null, lcovHash: null, lcov: null, notes });

/**
 * Run the configured coverage command in a throwaway copy of `snapshot` and parse its LCOV.
 * Throws ConfigError only for an invalid command (bad quoting, npx); everything else becomes a note.
 */
export async function runCoverage(
  snapshot: Snapshot,
  config: Pick<AicekConfig, "metrics">,
  opts: CoverageOptions = {},
): Promise<CoverageResult> {
  const cov = config.metrics.coverage;
  if (!cov?.command) return missing(["no metrics.coverage.command configured: coverage counts as 0 %"]);
  const argv = splitCommand(cov.command);
  const [cmd, ...args] = argv;
  if (cmd === undefined) throw new ConfigError("metrics.coverage.command is empty");
  if (isForbiddenCommand(cmd)) throw new ConfigError(`metrics.coverage.command must not use ${cmd}: verify must not fetch packages`);
  const lcovRel = posix.normalize(cov.lcov.replaceAll("\\", "/"));
  if (!safeRelPath(lcovRel)) throw new ConfigError(`metrics.coverage.lcov must be a repo-relative path: ${cov.lcov}`);
  if (!/^[0-9a-f]{40,64}$/.test(snapshot.treeHash)) throw new ToolError(`unexpected tree hash: ${snapshot.treeHash}`);

  const side = opts.side ?? "head";
  const cacheRoot = opts.cacheRoot ?? defaultCacheRoot();
  const entry = opts.cache ? await coverageCacheEntry(cacheRoot, snapshot.treeHash, snapshot.dir, cov) : null;
  if (entry) {
    const hit = await readCoverageEntry(entry);
    if (hit) {
      reportDetail({ detail: "cached" });
      return hit;
    }
  }
  const result = await runUncached(snapshot, cmd, args, lcovRel, side, cacheRoot, opts.timeoutMs);
  if (entry) await writeCoverageEntry(entry, result);
  return result;
}

async function runUncached(
  snapshot: Snapshot, cmd: string, args: string[], lcovRel: string, side: CoverageSide, cacheRoot: string, timeoutMs: number | undefined,
): Promise<CoverageResult> {
  const parent = trustedCacheDir(cacheRoot, snapshot.treeHash);
  if (parent === null) throw new ToolError(`cache directory under ${cacheRoot} is not safe to use (not a private directory owned by this user)`);
  const dir = join(parent, `coverage-${side}-${process.pid}-${randomBytes(6).toString("hex")}`);
  try {
    // verbatimSymlinks: copy link targets as written (node_modules stays a link to the repo install).
    await cp(snapshot.dir, dir, { recursive: true, verbatimSymlinks: true, dereference: false, errorOnExist: true });
    // Remove a committed LCOV from the copy, but never through a symlinked directory that leads outside it.
    const realCopy = await realpath(dir).catch(() => null);
    const realParent = await realpath(join(dir, posix.dirname(lcovRel))).catch(() => null);
    if (realCopy !== null && realParent !== null && (realParent === realCopy || realParent.startsWith(realCopy + sep))) {
      await rm(join(dir, lcovRel), { force: true });
    }

    let exitCode: number;
    try {
      reportDetail({ detail: [cmd, ...args].join(" ") });
      exitCode = (await run(cmd, args, { cwd: dir, timeoutMs: timeoutMs ?? DEFAULT_TIMEOUT_MS })).exitCode;
    } catch (e) {
      if (e instanceof ToolError) return missing([`coverage command did not run to completion (failed to start or timed out): ${cmd}`]);
      throw e;
    }
    if (exitCode !== 0) return missing([`coverage command exited with code ${exitCode}: coverage counts as 0 %`]);

    const lcovAbs = join(dir, lcovRel);
    const st = await lstat(lcovAbs).catch(() => null);
    // A symlinked directory (or file) along the LCOV path must not lead outside the copy.
    const [realLcov, realDir] = await Promise.all([realpath(lcovAbs).catch(() => null), realpath(dir).catch(() => null)]);
    const inside = realLcov !== null && realDir !== null && (realLcov === realDir || realLcov.startsWith(realDir + sep));
    if (!st || !st.isFile() || !inside) return missing([`coverage command wrote no LCOV at ${lcovRel}: coverage counts as 0 %`]);
    const text = await readFile(lcovAbs, "utf8");
    const roots = [dir];
    const real = await realpath(dir).catch(() => dir);
    if (real !== dir) roots.push(real);
    // Paths may also be reported against the original snapshot (e.g. through a config that pins root).
    roots.push(snapshot.dir);
    const parsed = parseLcov(text, roots);
    if (parsed.data.files.size === 0) return missing([`LCOV at ${lcovRel} has no file records: coverage counts as 0 %`]);

    const notes: string[] = [];
    if (parsed.ignored > 0) notes.push(`LCOV: ${parsed.ignored} file record(s) outside the repo ignored`);
    if (parsed.malformed > 0) notes.push(`LCOV: ${parsed.malformed} malformed line(s) ignored`);
    return { lcovPath: lcovRel, lcovHash: lcovHash(parsed.data), lcov: parsed.data, notes };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
