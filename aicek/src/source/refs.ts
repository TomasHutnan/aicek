/**
 * Read-only git listing for the interactive range picker (cli.md `ui`): which refs and commits can be chosen,
 * the default range, and what a chosen range would cover. Local git commands only (no fetch, no network). It only
 * helps choose the arguments of `verify`; nothing here is read by the engine or the report.
 */
import { changedFiles, gitRaw, mergeBase, resolveCommit } from "./git.js";

export interface RefListing {
  /** Current branch, or null when HEAD is detached. */
  current: string | null;
  /** Uncommitted changes (tracked or untracked) in the working tree. */
  dirty: boolean;
  local: string[];
  /** `origin/x` style names, without the `<remote>/HEAD` aliases. */
  remote: string[];
  tags: string[];
  /** The last commits of the current branch, newest first. */
  commits: { sha: string; subject: string }[];
}

const lines = (s: string): string[] => s.split("\n").filter((l) => l !== "");

export async function listRefs(repoRoot: string, commitLimit = 20): Promise<RefListing> {
  const [refs, head, status, log] = await Promise.all([
    gitRaw(repoRoot, ["for-each-ref", "--sort=refname", "--format=%(refname)", "refs/heads", "refs/remotes", "refs/tags"]),
    gitRaw(repoRoot, ["symbolic-ref", "--short", "-q", "HEAD"]),
    gitRaw(repoRoot, ["status", "--porcelain"]),
    gitRaw(repoRoot, ["log", `-n${commitLimit}`, "--format=%h%x00%s", "--end-of-options", "HEAD"]),
  ]);
  const local: string[] = [];
  const remote: string[] = [];
  const tags: string[] = [];
  for (const r of refs.exitCode === 0 ? lines(refs.stdout) : []) {
    if (r.startsWith("refs/heads/")) local.push(r.slice(11));
    else if (r.startsWith("refs/tags/")) tags.push(r.slice(10));
    else if (r.startsWith("refs/remotes/") && !r.endsWith("/HEAD")) remote.push(r.slice(13));
  }
  const commits = (log.exitCode === 0 ? lines(log.stdout) : []).map((l) => {
    const [sha = "", subject = ""] = l.split("\0");
    return { sha, subject };
  });
  return { current: head.exitCode === 0 ? head.stdout.trim() || null : null, dirty: status.exitCode === 0 && status.stdout.trim() !== "", local, remote, tags, commits };
}

/** Short sha of `ref`, or null when it does not name a commit. */
export async function shortSha(repoRoot: string, ref: string): Promise<string | null> {
  try {
    return (await resolveCommit(repoRoot, ref)).slice(0, 7);
  } catch {
    return null;
  }
}

/** The default branch's name: `main`, else `origin/main`, else `origin/HEAD`; null when none resolves. */
export async function defaultBranch(repoRoot: string): Promise<string | null> {
  for (const ref of ["main", "origin/main", "origin/HEAD"]) if ((await shortSha(repoRoot, ref)) !== null) return ref;
  return null;
}

export interface RangeDefaults {
  /** The default branch (the engine takes its merge base with head); null when the repo has none. */
  base: string | null;
  /** The current branch, `HEAD` when detached; null means the working tree (it has uncommitted changes). */
  head: string | null;
}

export async function defaultRange(repoRoot: string, listing: RefListing): Promise<RangeDefaults> {
  return { base: await defaultBranch(repoRoot), head: listing.dirty ? null : (listing.current ?? "HEAD") };
}

export interface RangeSummary {
  /** The merge base: what the diff starts from. */
  baseSha: string;
  headSha: string;
  commits: number;
  files: number;
}

/** What `base..head` covers. Throws a ConfigError (message ready for the screen) when a ref is unknown or unrelated. */
export async function describeRange(repoRoot: string, base: string, head: string): Promise<RangeSummary> {
  const [baseTip, headSha] = [await resolveCommit(repoRoot, base), await resolveCommit(repoRoot, head)];
  const mb = await mergeBase(repoRoot, baseTip, headSha);
  const count = await gitRaw(repoRoot, ["rev-list", "--count", "--end-of-options", `${mb}..${headSha}`]);
  return { baseSha: mb.slice(0, 7), headSha: headSha.slice(0, 7), commits: Number(count.stdout.trim()) || 0, files: (await changedFiles(repoRoot, mb, headSha)).length };
}

type Target = { mode: "tree" } | { mode: "at"; commit: string } | { mode: "diff"; base: string; head: string };

/**
 * Checks the refs of a target the user typed. Null when all resolve. Otherwise the first problem (`unknown git ref: x`)
 * and, when every bad ref has a remote-tracking twin (a fresh clone has only its default branch locally), the target
 * with `origin/` added. The caller shows it and lets the user confirm; nothing is rewritten silently.
 */
export async function diagnoseTarget(repoRoot: string, t: Target): Promise<{ message: string; suggestion?: Target } | null> {
  const refs = t.mode === "diff" ? [t.base, t.head] : t.mode === "at" ? [t.commit] : [];
  let message: string | null = null;
  const fixed = new Map<string, string>();
  let allFixable = true;
  for (const ref of refs) {
    if ((await shortSha(repoRoot, ref)) !== null || fixed.has(ref)) continue;
    message ??= ref.startsWith("-") ? `invalid ref: ${ref}` : `unknown git ref: ${ref}`;
    const twin = `origin/${ref}`;
    if (!ref.startsWith("-") && !ref.includes("/") && (await shortSha(repoRoot, twin)) !== null) fixed.set(ref, twin);
    else allFixable = false;
  }
  if (message === null) return null;
  if (!allFixable) return { message };
  const fix = (r: string): string => fixed.get(r) ?? r;
  return { message, suggestion: t.mode === "diff" ? { mode: "diff", base: fix(t.base), head: fix(t.head) } : t.mode === "at" ? { mode: "at", commit: fix(t.commit) } : t };
}
