/**
 * LCOV parsing and the per-function coverage join (score.md, config-format.md#metrics).
 *
 * Parsed records: SF, DA, BRDA, FN/FNDA (both `FN:<line>,<name>` and lcov 2.x `FN:<start>,<end>,<name>`).
 * Everything else (TN, LF/LH, BRF/BRH, FNF/FNH, VER, …) is ignored; the totals are derived, not trusted.
 * Several records for one file are merged: hit counts are summed.
 *
 * Paths: SF is made repo-relative with `/` separators. An absolute SF must lie under one of the given
 * roots (the directory the coverage command ran in, and its realpath); a relative SF is taken relative
 * to the root. Paths that leave the root, or are absolute elsewhere, are dropped and counted in `ignored`.
 *
 * Function coverage (`functionCoverage`) = covered DA lines / DA lines within the function's span
 * (inclusive). Lines of nested functions inside the span count for the outer function too.
 * Fallbacks, in order (score.md#coverage-per-function):
 *   - no LCOV at all                      → 0 %, missing "no coverage data"
 *   - the file has no LCOV record         → 0 %, missing "file not in LCOV"
 *   - no DA line in the span, but an FN record starts in it → 100 % if its FNDA hits > 0, else 0 %
 *   - no DA line and no FN record in span → 0 %, missing "no instrumentable lines in span"
 */
import { posix } from "node:path";
import type { FunctionFact } from "../types.js";
import { byteCompare } from "../util/sort.js";
import { canonicalHash } from "../report/canonical.js";

export interface LcovFunction {
  name: string;
  line: number;
  endLine: number | null;
  hits: number;
}

export interface LcovBranch {
  line: number;
  block: string;
  branch: string;
  taken: number | null;         // null for "-" (the branch's block never ran)
}

export interface LcovFile {
  path: string;                 // repo-relative, `/`-separated
  lines: Map<number, number>;   // DA: line → hits
  functions: Map<string, LcovFunction>;   // keyed by name
  branches: Map<string, LcovBranch>;      // keyed by `${line},${block},${branch}`
}

export interface LcovData {
  files: Map<string, LcovFile>;
}

export interface LcovParseResult {
  data: LcovData;
  ignored: number;              // SF records dropped because their path is outside the roots
  malformed: number;            // lines that looked like a known record but didn't parse
}

const isWinAbs = (p: string): boolean => /^[A-Za-z]:\//.test(p);

/**
 * Repo-relative form of an SF path, or null when it lies outside every root.
 * `roots` are absolute directories; the first one is also the base for relative paths.
 */
export function normalizeLcovPath(raw: string, roots: readonly string[]): string | null {
  const p = raw.trim().replaceAll("\\", "/");
  if (p === "") return null;
  let rel: string | null = null;
  if (p.startsWith("/") || isWinAbs(p)) {
    for (const r of roots) {
      const root = r.replaceAll("\\", "/").replace(/\/+$/, "");
      if (p.startsWith(`${root}/`)) {
        rel = p.slice(root.length + 1);
        break;
      }
    }
    if (rel === null) return null;
  } else {
    rel = p;
  }
  const norm = posix.normalize(rel);
  if (norm === "." || norm === ".." || norm.startsWith("../") || norm.startsWith("/")) return null;
  return norm.replace(/^\.\//, "");
}

const INT = /^\d+$/;

function fileRecord(files: Map<string, LcovFile>, path: string): LcovFile {
  let f = files.get(path);
  if (!f) {
    f = { path, lines: new Map(), functions: new Map(), branches: new Map() };
    files.set(path, f);
  }
  return f;
}

/** Parse LCOV text. Never throws; unparseable records are counted in `malformed`. */
export function parseLcov(text: string, roots: readonly string[]): LcovParseResult {
  const files = new Map<string, LcovFile>();
  let ignored = 0;
  let malformed = 0;
  let cur: LcovFile | null = null;
  let skipping = false;       // inside an SF record whose path was dropped
  // FNDA may precede its FN; keep hits per name until end_of_record.
  let pendingHits = new Map<string, number>();

  const flush = (): void => {
    if (cur) {
      for (const [name, hits] of pendingHits) {
        const fn = cur.functions.get(name);
        if (fn) fn.hits += hits;
        else cur.functions.set(name, { name, line: 0, endLine: null, hits });
      }
    }
    pendingHits = new Map();
    cur = null;
    skipping = false;
  };

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line === "") continue;
    if (line === "end_of_record") {
      flush();
      continue;
    }
    const colon = line.indexOf(":");
    if (colon < 0) continue;
    const tag = line.slice(0, colon);
    const val = line.slice(colon + 1);
    if (tag === "SF") {
      flush();
      const path = normalizeLcovPath(val, roots);
      if (path === null) {
        ignored++;
        skipping = true;
      } else {
        cur = fileRecord(files, path);
      }
      continue;
    }
    if (skipping || !cur) continue;
    const file: LcovFile = cur;
    if (tag === "DA") {
      const [l, h] = val.split(",");
      if (l === undefined || h === undefined || !INT.test(l) || !INT.test(h) || Number(l) < 1) {
        malformed++;
        continue;
      }
      const ln = Number(l);
      file.lines.set(ln, (file.lines.get(ln) ?? 0) + Number(h));
    } else if (tag === "FN") {
      const m3 = /^(\d+),(\d+),(.+)$/.exec(val);
      const m2 = /^(\d+),(.+)$/.exec(val);
      const [start, end, name] = m3 ? [Number(m3[1]), Number(m3[2]), m3[3]!] : m2 ? [Number(m2[1]), null, m2[2]!] : [0, null, ""];
      if (name === "" || start < 1) {
        malformed++;
        continue;
      }
      const prev = file.functions.get(name);
      if (prev) {
        if (prev.line === 0) prev.line = start;
        if (prev.endLine === null) prev.endLine = end;
      } else {
        file.functions.set(name, { name, line: start, endLine: end, hits: 0 });
      }
    } else if (tag === "FNDA") {
      const m = /^(\d+),(.+)$/.exec(val);
      if (!m) {
        malformed++;
        continue;
      }
      pendingHits.set(m[2]!, (pendingHits.get(m[2]!) ?? 0) + Number(m[1]));
    } else if (tag === "BRDA") {
      const parts = val.split(",");
      const [l, block, branch, taken] = parts;
      if (parts.length !== 4 || !INT.test(l!) || (taken !== "-" && !INT.test(taken!))) {
        malformed++;
        continue;
      }
      const key = `${l},${block},${branch}`;
      const t = taken === "-" ? null : Number(taken);
      const prev = file.branches.get(key);
      if (prev) prev.taken = prev.taken === null && t === null ? null : (prev.taken ?? 0) + (t ?? 0);
      else file.branches.set(key, { line: Number(l), block: block!, branch: branch!, taken: t });
    }
  }
  flush();
  // Functions that only ever had FNDA (no FN line) are unusable for span matching.
  for (const f of files.values()) for (const [n, fn] of f.functions) if (fn.line === 0) f.functions.delete(n);
  return { data: { files }, ignored, malformed };
}

/** A plain, sorted, path-independent form of the data: what lcovHash is computed over. */
export function lcovCanonical(data: LcovData): unknown {
  const paths = [...data.files.keys()].sort(byteCompare);
  return paths.map((p) => {
    const f = data.files.get(p)!;
    return {
      path: p,
      lines: [...f.lines.entries()].sort((a, b) => a[0] - b[0]),
      functions: [...f.functions.values()]
        .sort((a, b) => a.line - b.line || byteCompare(a.name, b.name))
        .map((fn) => [fn.line, fn.endLine, fn.name, fn.hits]),
      branches: [...f.branches.values()]
        .sort((a, b) => a.line - b.line || byteCompare(a.block, b.block) || byteCompare(a.branch, b.branch))
        .map((b) => [b.line, b.block, b.branch, b.taken]),
    };
  });
}

/**
 * sha256 of the canonical parsed data. Independent of record order, of absolute paths (the temp
 * directory the command ran in) and of TN/summary lines, so equal coverage gives an equal hash on
 * every machine.
 */
export function lcovHash(data: LcovData): string {
  return canonicalHash(lcovCanonical(data));
}

export type CoverageSource = "lines" | "function" | "missing";

export interface FunctionCoverage {
  pct: number;                  // 0..100
  source: CoverageSource;       // "missing" = counted as 0 % for want of data
  covered: number;              // DA lines with hits > 0 in the span ("lines" only)
  total: number;                // DA lines in the span ("lines" only)
  reason?: string;              // only for "missing"
}

/** Coverage of one function from its span (see the module comment for the fallbacks). */
export function functionCoverage(data: LcovData | null, fn: Pick<FunctionFact, "file" | "span">): FunctionCoverage {
  if (data === null) return { pct: 0, source: "missing", covered: 0, total: 0, reason: "no coverage data" };
  const f = data.files.get(fn.span.file || fn.file);
  if (!f) return { pct: 0, source: "missing", covered: 0, total: 0, reason: "file not in LCOV" };
  const { startLine, endLine } = fn.span;
  let total = 0;
  let covered = 0;
  for (const [ln, hits] of f.lines) {
    if (ln < startLine || ln > endLine) continue;
    total++;
    if (hits > 0) covered++;
  }
  if (total > 0) return { pct: (covered / total) * 100, source: "lines", covered, total };
  const starts = [...f.functions.values()].filter((x) => x.line >= startLine && x.line <= endLine).sort((a, b) => a.line - b.line || byteCompare(a.name, b.name));
  const first = starts[0];
  if (first) return { pct: first.hits > 0 ? 100 : 0, source: "function", covered: 0, total: 0 };
  return { pct: 0, source: "missing", covered: 0, total: 0, reason: "no instrumentable lines in span" };
}
