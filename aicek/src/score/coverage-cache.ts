/**
 * On-disk cache of a successful coverage run (architecture.md "Coverage cache", determinism.md).
 *
 * Only a run that produced LCOV data is stored; a failed or timed-out command is never cached, so it is
 * retried. The key covers everything that can change the numbers: tree hash (directory name), the coverage
 * config, the node version, aicek's version, and the identity of the installed packages the tests run
 * against (node_modules/.package-lock.json); without such a record nothing is cached.
 * Layout and safety are those of the facts cache: `<cacheRoot>/<treeHash>/coverage-<key>.json`, outside the
 * repo, `<sha256 of body>\n<body>`, temp file + rename, any mismatch is a miss.
 * The stored LCOV is the canonical parsed form; the read rebuilds the maps and must reproduce the stored
 * `lcovHash`, otherwise the entry is ignored.
 */
import { createHash, randomBytes } from "node:crypto";
import { readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { AicekConfig } from "../config/schema.js";
import { readCacheFile, trustedCacheDir } from "../util/cache-dir.js";
import { TOOL_VERSION } from "../version.js";
import { lcovCanonical, lcovHash, type LcovBranch, type LcovData, type LcovFile, type LcovFunction } from "./lcov.js";

const FORMAT = 1;
const sha = (s: string): string => createHash("sha256").update(s).digest("hex");

/** Fingerprint of the installed packages under `<snapshotDir>/node_modules`, or null when there is none to trust. */
async function installedPackages(dir: string): Promise<string | null> {
  try {
    return sha(await readFile(join(dir, "node_modules", ".package-lock.json"), "utf8"));
  } catch {
    return null;
  }
}

/** Same shape as `CoverageResult` in coverage.ts (structural; kept here so the two files don't import each other). */
interface CoverageResult {
  lcovPath: string | null;
  lcovHash: string | null;
  lcov: LcovData | null;
  notes: string[];
}

export interface CoverageCacheEntry {
  path: string;
  key: string;
}

/** Where this run's entry lives, or null when the run can't be fingerprinted. */
export async function coverageCacheEntry(
  cacheRoot: string, treeHash: string, snapshotDir: string, cov: NonNullable<AicekConfig["metrics"]["coverage"]>,
): Promise<CoverageCacheEntry | null> {
  const pkgs = await installedPackages(snapshotDir);
  if (pkgs === null) return null;
  const key = sha(JSON.stringify([FORMAT, TOOL_VERSION, process.version, pkgs, cov.command, cov.lcov])).slice(0, 32);
  const dir = trustedCacheDir(cacheRoot, treeHash);
  return dir === null ? null : { path: join(dir, `coverage-${key}.json`), key };
}

type Canon = ReturnType<typeof lcovCanonical> & Array<{ path: string; lines: [number, number][]; functions: [number, number | null, string, number][]; branches: [number, string, string, number | null][] }>;

function rebuild(canon: Canon): LcovData {
  const files = new Map<string, LcovFile>();
  for (const f of canon) {
    const functions = new Map<string, LcovFunction>();
    for (const [line, endLine, name, hits] of f.functions) functions.set(name, { name, line, endLine, hits });
    const branches = new Map<string, LcovBranch>();
    for (const [line, block, branch, taken] of f.branches) branches.set(`${line},${block},${branch}`, { line, block, branch, taken });
    files.set(f.path, { path: f.path, lines: new Map(f.lines), functions, branches });
  }
  return { files };
}

export async function readCoverageEntry(e: CoverageCacheEntry): Promise<CoverageResult | null> {
  try {
    const text = readCacheFile(e.path);
    if (text === null) return null;
    if (text.indexOf("\n") !== 64) return null;
    const body = text.slice(65);
    if (sha(body) !== text.slice(0, 64)) return null;
    const p = JSON.parse(body) as { key: string; lcovPath: string; lcovHash: string; notes: string[]; lcov: Canon };
    if (p.key !== e.key || typeof p.lcovPath !== "string" || !Array.isArray(p.notes) || !Array.isArray(p.lcov)) return null;
    const data = rebuild(p.lcov);
    if (lcovHash(data) !== p.lcovHash) return null;
    return { lcovPath: p.lcovPath, lcovHash: p.lcovHash, lcov: data, notes: p.notes };
  } catch {
    return null;
  }
}

export async function writeCoverageEntry(e: CoverageCacheEntry, r: CoverageResult): Promise<void> {
  if (!r.lcov || r.lcovHash === null || r.lcovPath === null) return;
  const tmp = `${e.path}.tmp-${process.pid}-${randomBytes(6).toString("hex")}`;
  try {
    const body = JSON.stringify({ key: e.key, lcovPath: r.lcovPath, lcovHash: r.lcovHash, notes: r.notes, lcov: lcovCanonical(r.lcov) });
    await writeFile(tmp, `${sha(body)}\n${body}`, { flag: "wx" });
    await rename(tmp, e.path);
  } catch {
    await rm(tmp, { force: true });
  }
}
