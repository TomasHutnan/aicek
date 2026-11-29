/**
 * On-disk cache of extracted facts (architecture.md "Facts cache", determinism.md).
 *
 * Facts of a snapshot are a pure function of: the snapshot's tree hash, the analysed file list, the
 * extractor code, the TypeScript and ts-morph versions, and the installed packages the type checker
 * reads through the snapshot's `node_modules` link. All of these go into the key, so a hit returns
 * exactly what a fresh extraction would; the report cannot tell the two apart (`Facts.snapshot.ref`
 * is the display name of the run and is set on read, never stored).
 *
 * Layout: `<cacheRoot>/<treeHash>/facts-<key>.json` (outside the repo, so a PR cannot plant an entry).
 * File = `<sha256 of body>\n<body>`, body = JSON of `{ key, facts }`. A read verifies the hash, the key
 * and the shape; anything else (corrupt, truncated, foreign, unreadable) is a miss and is rebuilt.
 * Writes go to a temp file and are renamed into place, so a reader never sees half an entry.
 * `mode: "off"` neither reads nor writes (the `--verify` second run uses it, so the self-check compares a cached
 * run with a fresh extraction). A failing cache (read-only disk, no space) never fails verify: the facts are simply not stored.
 */
import { createHash, randomBytes } from "node:crypto";
import { readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { ts } from "ts-morph";
import type { Facts } from "../types.js";
import { readCacheFile, trustedCacheDir } from "../util/cache-dir.js";
import { reportDetail } from "../util/progress.js";
import { TOOL_VERSION } from "../version.js";
import { extractFacts, type SnapshotMeta } from "./extract.js";

/** Bump when the stored shape changes. Extractor code changes are covered by the code hash. */
const CACHE_FORMAT = 1;

let codeHashMemo: string | undefined;
/** sha256 over the extractor's own source files (the `facts/` directory), so edits to it invalidate old entries. */
function extractorHash(): string {
  if (codeHashMemo !== undefined) return codeHashMemo;
  const dir = fileURLToPath(new URL("./", import.meta.url));
  const h = createHash("sha256");
  for (const f of readdirSync(dir).filter((n) => /\.(ts|js)$/.test(n) && !n.endsWith(".d.ts")).sort()) {
    h.update(f).update("\0").update(readFileSync(join(dir, f))).update("\0");
  }
  return (codeHashMemo = h.digest("hex"));
}

let tsMorphVersionMemo: string | undefined;
function tsMorphVersion(): string {
  if (tsMorphVersionMemo !== undefined) return tsMorphVersionMemo;
  const pkg = createRequire(import.meta.url)("ts-morph/package.json") as { version: string };
  return (tsMorphVersionMemo = pkg.version);
}

/**
 * Identity of the installed packages visible through `<dir>/node_modules`: "none" without one, the hash of the
 * package manager's own lock record otherwise, null when there is a node_modules we cannot fingerprint.
 */
function installedPackages(dir: string): string | null {
  const nm = join(dir, "node_modules");
  try {
    readdirSync(nm);
  } catch {
    return "none";
  }
  for (const rec of [".package-lock.json", ".yarn-integrity", ".pnpm/lock.yaml"]) {
    try {
      return createHash("sha256").update(readFileSync(join(nm, rec))).digest("hex");
    } catch {
      // try the next one
    }
  }
  return null;
}

/** The cache key, or null when the inputs can't be fingerprinted (then nothing is cached). */
export function factsCacheKey(dir: string, files: readonly string[]): string | null {
  const pkgs = installedPackages(dir);
  if (pkgs === null) return null;
  const h = createHash("sha256");
  h.update(JSON.stringify([CACHE_FORMAT, TOOL_VERSION, ts.version, tsMorphVersion(), extractorHash(), pkgs, files]));
  return h.digest("hex").slice(0, 32);
}

function isFacts(v: unknown, treeHash: string): v is Facts {
  if (typeof v !== "object" || v === null) return false;
  const f = v as Partial<Record<keyof Facts, unknown>>;
  const snap = f.snapshot as { treeHash?: unknown } | undefined;
  return (
    typeof snap === "object" && snap !== null && snap.treeHash === treeHash &&
    Array.isArray(f.files) && Array.isArray(f.functions) && Array.isArray(f.conditions) &&
    Array.isArray(f.calls) && Array.isArray(f.imports) && Array.isArray(f.tests)
  );
}

const sha = (s: string): string => createHash("sha256").update(s).digest("hex");

/** The entry path under a verified directory, or null when the directory can't be trusted (cache.ts then neither reads nor writes). */
function entryPath(cacheRoot: string, treeHash: string, key: string): string | null {
  const dir = trustedCacheDir(cacheRoot, treeHash);
  return dir === null ? null : join(dir, `facts-${key}.json`);
}

function readEntry(path: string, key: string, meta: SnapshotMeta): Facts | null {
  try {
    const text = readCacheFile(path);
    if (text === null) return null;
    const nl = text.indexOf("\n");
    if (nl !== 64) return null;
    const body = text.slice(nl + 1);
    if (sha(body) !== text.slice(0, nl)) return null;
    const parsed = JSON.parse(body) as { key?: unknown; facts?: unknown };
    if (parsed.key !== key || !isFacts(parsed.facts, meta.treeHash)) return null;
    return { ...parsed.facts, snapshot: { ref: meta.ref, treeHash: meta.treeHash } };
  } catch {
    return null;
  }
}

function writeEntry(path: string, key: string, facts: Facts): void {
  const tmp = `${path}.tmp-${process.pid}-${randomBytes(6).toString("hex")}`;
  try {
    const body = JSON.stringify({ key, facts: { ...facts, snapshot: { ref: "", treeHash: facts.snapshot.treeHash } } });
    writeFileSync(tmp, `${sha(body)}\n${body}`, { flag: "wx" });
    renameSync(tmp, path);
  } catch {
    rmSync(tmp, { force: true });
  }
}

/** `extractFacts` through the cache. Same result as `extractFacts(dir, files, meta)`, only faster on a hit. */
export function extractFactsCached(dir: string, files: string[], meta: SnapshotMeta, cacheRoot: string, mode: "use" | "off" = "use"): Facts {
  if (mode === "off") return extractFacts(dir, files, meta);
  const key = /^[0-9a-f]{40,64}$/.test(meta.treeHash) ? factsCacheKey(dir, files) : null;
  if (key === null) return extractFacts(dir, files, meta);
  const path = entryPath(cacheRoot, meta.treeHash, key);
  if (path === null) return extractFacts(dir, files, meta);
  const hit = readEntry(path, key, meta);
  if (hit) {
    reportDetail({ detail: "cached", current: hit.files.length, total: hit.files.length });
    return hit;
  }
  const facts = extractFacts(dir, files, meta);
  writeEntry(path, key, facts);
  return facts;
}
