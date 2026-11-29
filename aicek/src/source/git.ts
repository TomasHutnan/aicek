/**
 * Thin, deterministic git plumbing for the verify path (architecture.md "What verify does" steps 1–2).
 * Every call goes through util/exec.ts (fixed env, no npx). Output paths are repo-relative, `/`-separated.
 *
 * Range semantics: `base..head` diffs the **merge base** of base and head against head, i.e. what
 * `git diff base...head` shows and what a pull request shows. That way commits that landed on the
 * base branch after the PR branched off are not reported as changes of the PR. The base snapshot is
 * therefore materialised at the merge base, while `Snapshot.ref` keeps the ref as the user wrote it.
 * Three-dot syntax is rejected so there is only one way to spell a range.
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { ConfigError, ToolError } from "../errors.js";
import { run, type RunResult } from "../util/exec.js";
import { sortByKey } from "../util/sort.js";
import type { ChangedFile } from "../types.js";

/**
 * Config overrides that make output independent of the user's git config. `-c` beats every config
 * file, so a global `diff.renames=false` or `core.quotePath` setting can't change what we parse.
 */
const GIT_FIXED = ["--literal-pathspecs", "-c", "core.quotePath=false", "-c", "diff.renames=true", "-c", "diff.relative=false", "-c", "color.ui=false"];

export interface GitOptions {
  env?: Record<string, string>;
  input?: string;
}

/** Run git in `repoRoot`; returns the raw result without throwing on a non-zero exit. */
export async function gitRaw(repoRoot: string, args: readonly string[], opts: GitOptions = {}): Promise<RunResult> {
  return run("git", [...GIT_FIXED, ...args], { cwd: repoRoot, ...opts });
}

/** Run git in `repoRoot`; a non-zero exit is a ToolError carrying git's stderr. */
export async function git(repoRoot: string, args: readonly string[], opts: GitOptions = {}): Promise<string> {
  const r = await gitRaw(repoRoot, args, opts);
  if (r.exitCode !== 0) throw new ToolError(`git ${args[0] ?? ""} failed (exit ${r.exitCode}): ${r.stderr.trim()}`);
  return r.stdout;
}

/** The top-level directory of the repository containing `cwd` (absolute). */
export async function repoRootOf(cwd: string): Promise<string> {
  const r = await gitRaw(cwd, ["rev-parse", "--show-toplevel"]);
  if (r.exitCode !== 0) throw new ConfigError(`not a git repository: ${cwd}`);
  return r.stdout.trim();
}

/** `a..b` → {base, head}. Rejects `...` and empty sides (same rules as the CLI). */
export function parseRange(spec: string): { base: string; head: string } {
  if (spec.includes("...")) throw new ConfigError(`three-dot ranges are not supported: ${spec} (use base..head; aicek always diffs against the merge base)`);
  const i = spec.indexOf("..");
  if (i <= 0 || i === spec.length - 2 || spec.indexOf("..", i + 2) !== -1) throw new ConfigError(`expected base..head, got ${spec}`);
  return { base: spec.slice(0, i), head: spec.slice(i + 2) };
}

/** Full commit sha of `ref`. An unknown ref is a ConfigError (exit 2), since it comes from the user. */
export async function resolveCommit(repoRoot: string, ref: string): Promise<string> {
  if (ref.startsWith("-")) throw new ConfigError(`invalid ref: ${ref}`);
  const r = await gitRaw(repoRoot, ["rev-parse", "--verify", "--quiet", "--end-of-options", `${ref}^{commit}`]);
  const sha = r.stdout.trim();
  if (r.exitCode !== 0 || !sha) {
    // A fresh clone has only its default branch locally: point at the remote-tracking name instead of rewriting the ref.
    const remote = ref.includes("/") ? "" : await gitRaw(repoRoot, ["rev-parse", "--verify", "--quiet", "--end-of-options", `refs/remotes/origin/${ref}^{commit}`]);
    const hint = remote !== "" && remote.exitCode === 0 && remote.stdout.trim() ? ` (did you mean origin/${ref}?)` : "";
    throw new ConfigError(`unknown git ref: ${ref}${hint}`);
  }
  return sha;
}

/** The tree hash of a commit. */
export async function treeOf(repoRoot: string, commit: string): Promise<string> {
  return (await git(repoRoot, ["rev-parse", "--verify", "--end-of-options", `${commit}^{tree}`])).trim();
}

/** The merge base of two commits; a ConfigError when the histories are unrelated. */
export async function mergeBase(repoRoot: string, a: string, b: string): Promise<string> {
  const r = await gitRaw(repoRoot, ["merge-base", "--end-of-options", a, b]);
  const sha = r.stdout.trim().split("\n")[0] ?? "";
  if (r.exitCode !== 0 || !sha) throw new ConfigError(`no merge base between ${a} and ${b}`);
  return sha;
}

export interface ResolvedRange {
  base: { ref: string; commit: string };   // commit = the merge base, not necessarily the tip of `ref`
  head: { ref: string; commit: string };
  baseTip: string;                         // the commit `base` itself points at
}

/** Resolve `base..head` with merge-base semantics (see the module comment). */
export async function resolveRange(repoRoot: string, base: string, head: string): Promise<ResolvedRange> {
  const [baseTip, headCommit] = [await resolveCommit(repoRoot, base), await resolveCommit(repoRoot, head)];
  const mb = await mergeBase(repoRoot, baseTip, headCommit);
  return { base: { ref: base, commit: mb }, head: { ref: head, commit: headCommit }, baseTip };
}

/** Parse `git diff --name-status -z` output. Exported for tests. */
export function parseNameStatus(out: string): ChangedFile[] {
  const parts = out.split("\0");
  if (parts[parts.length - 1] === "") parts.pop();
  const files: ChangedFile[] = [];
  for (let i = 0; i < parts.length; ) {
    const code = parts[i++] ?? "";
    const letter = code[0];
    if (letter === "R" || letter === "C") {
      const oldPath = parts[i++];
      const path = parts[i++];
      if (oldPath === undefined || path === undefined) throw new ToolError(`truncated git diff output after ${code}`);
      // Copies only appear with -C, which we never pass; treat one as an addition to be safe.
      files.push(letter === "R" ? { path, status: "renamed", oldPath } : { path, status: "added" });
      continue;
    }
    const path = parts[i++];
    if (path === undefined) throw new ToolError(`truncated git diff output after ${code}`);
    switch (letter) {
      case "A":
        files.push({ path, status: "added" });
        break;
      case "D":
        files.push({ path, status: "deleted" });
        break;
      case "M":
      case "T": // type change (file ↔ symlink): content changed
        files.push({ path, status: "modified" });
        break;
      default:
        throw new ToolError(`unexpected git diff status ${code} for ${path}`);
    }
  }
  return sortByKey(files, (f) => f.path);
}

/**
 * Files changed between two commits, sorted byte-wise by path. Renames are detected with git's
 * default 50 % similarity and no file-count limit (`-l0`), so the result doesn't depend on config.
 */
export async function changedFiles(repoRoot: string, baseCommit: string, headCommit: string): Promise<ChangedFile[]> {
  const out = await git(repoRoot, ["diff", "--name-status", "-z", "-M", "-l0", "--no-ext-diff", "--end-of-options", baseCommit, headCommit]);
  return parseNameStatus(out);
}

/**
 * Head-side changed line ranges per head path, from `git diff -U0` hunk headers
 * (`@@ -a,b +c,d @@`: d = 0 is a pure deletion and contributes nothing). Exported for tests.
 */
export function parseHunks(out: string): Map<string, [number, number][]> {
  const res = new Map<string, [number, number][]>();
  let cur: [number, number][] | null = null;
  let oldLeft = 0;
  let newLeft = 0;
  for (const raw of out.split("\n")) {
    const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
    if (oldLeft > 0 || newLeft > 0) {
      // Inside a hunk: content lines are counted off, so `+++ x` (an added `++ x`) is never a header.
      if (line.startsWith("+")) newLeft--;
      else if (line.startsWith("-")) oldLeft--;
      else if (!line.startsWith("\\")) {
        oldLeft--;
        newLeft--;
      }
      continue;
    }
    if (line.startsWith("+++ ")) {
      const p = headerPath(line.slice(4));
      if (p === null) cur = null;
      else {
        cur = [];
        res.set(p, cur);
      }
      continue;
    }
    const m = /^@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (!m || !cur) continue;
    const start = Number(m[2]);
    const count = m[3] === undefined ? 1 : Number(m[3]);
    oldLeft = m[1] === undefined ? 1 : Number(m[1]);
    newLeft = count;
    if (count > 0) cur.push([start, start + count - 1]);
  }
  return res;
}

const C_ESCAPES: Record<string, number> = { a: 7, b: 8, t: 9, n: 10, v: 11, f: 12, r: 13, '"': 34, "\\": 92 };

/** Git's C-style quoted name (`"a\"b\303\251"`) as UTF-8 text. */
export function unquoteC(q: string): string {
  const bytes: number[] = [];
  for (let i = 1; i < q.length - 1; i++) {
    const ch = q[i]!;
    if (ch !== "\\") {
      // Whole code point, so a surrogate pair (emoji etc.) encodes as one UTF-8 sequence.
      const cp = String.fromCodePoint(q.codePointAt(i)!);
      bytes.push(...Buffer.from(cp));
      i += cp.length - 1;
      continue;
    }
    const n = q[++i]!;
    const oct = /^[0-7]{3}/.exec(q.slice(i, i + 3));
    if (oct) {
      bytes.push(parseInt(oct[0], 8));
      i += 2;
    } else bytes.push(C_ESCAPES[n] ?? n.charCodeAt(0));
  }
  return Buffer.from(bytes).toString("utf8");
}

/** Head path from the text after `+++ `, or null for /dev/null. */
function headerPath(rest: string): string | null {
  const t = rest.startsWith('"') ? unquoteC(rest.slice(0, rest.lastIndexOf('"') + 1)) : rest.replace(/\t.*$/, "");
  if (t === "/dev/null") return null;
  return t.startsWith("b/") ? t.slice(2) : t;
}

/** Changed head lines per head path between two commits (`-U0`, same rename detection as changedFiles). */
export async function changedLines(repoRoot: string, baseCommit: string, headCommit: string): Promise<Map<string, [number, number][]>> {
  const out = await git(repoRoot, [
    "-c", "core.quotepath=false", "diff", "-U0", "--no-color", "--no-ext-diff", "--no-textconv", "-M", "-l0",
    "--src-prefix=a/", "--dst-prefix=b/", "--end-of-options", baseCommit, headCommit,
  ]);
  return parseHunks(out);
}

/** Every file path in a commit's tree, sorted byte-wise (submodules excluded). */
export async function filesAt(repoRoot: string, commit: string): Promise<string[]> {
  const out = await git(repoRoot, ["ls-tree", "-r", "-z", "--full-tree", "--end-of-options", commit]);
  const paths: string[] = [];
  for (const rec of out.split("\0")) {
    if (!rec) continue;
    const tab = rec.indexOf("\t");
    const [, type] = rec.slice(0, tab).split(" ");
    if (type === "blob") paths.push(rec.slice(tab + 1));
  }
  return sortByKey(paths, (p) => p);
}

/**
 * Content of `path` at `commit` (UTF-8), or null when the file doesn't exist there.
 * `commit` null reads the working tree. Used to load aicek.yml at head and at base (GATE-001).
 * Uses `git cat-file blob` rather than `git show`, so no textconv or pager can change the bytes.
 */
export async function readFileAt(repoRoot: string, commit: string | null, path: string): Promise<string | null> {
  if (commit === null) {
    try {
      return await readFile(join(repoRoot, path), "utf8");
    } catch {
      return null;
    }
  }
  const ls = await git(repoRoot, ["ls-tree", "-z", "--full-tree", "--end-of-options", commit, "--", path]);
  const rec = ls.split("\0")[0] ?? "";
  if (!rec || rec.split(" ")[1] !== "blob") return null;
  return git(repoRoot, ["cat-file", "blob", "--end-of-options", `${commit}:${path}`]);
}
