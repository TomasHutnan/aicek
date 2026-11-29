/**
 * `aicek perturb <from>..<to> --runs N` (cli.md, determinism.md#two-hashes): the reproducibility demo.
 *
 * Every variant lives in its own throw-away git repo under the OS temp dir, built from `git archive`
 * of the range's merge base and head; the user's repo and branches are only read. Each run is a fresh
 * `node cli.js --json verify pt-base..pt-head` process (the strongest proof: no shared memory, module
 * state or snapshot cache between runs beyond what a CI re-run would also share).
 *
 *  - exact reruns: N runs on the identical repo. Report hashes must match.
 *  - variants (one run each): reformatted, rebased onto a newer base, file-reordered, local variables
 *    renamed. Report hashes may differ; decision hashes must not.
 */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ToolError } from "../errors.js";
import { asciify } from "../ui/glyphs.js";
import { muted, paintLines, verdictBadge, type Line } from "../ui/doc.js";
import type { Span } from "../ui/theme.js";
import { canonicalJson, sha256Hex } from "../report/canonical.js";
import { git, gitRaw, mergeBase, resolveCommit, treeOf } from "../source/git.js";
import { run } from "../util/exec.js";
import type { Report } from "../types.js";
import { SIDE_BASE, SIDE_HEAD, VARIANTS, type Variant } from "./variants.js";

export interface PerturbOptions {
  repoRoot: string;
  base: string;
  head: string;
  runs: number;
  /** false: pass --no-tests to every verify run. Default true. */
  tests?: boolean;
  /** Absolute path of the built CLI (`dist/cli.js`). */
  cliPath: string;
  configPath?: string;
  onRow?: (row: PerturbRun) => void;
}

export interface PerturbRun {
  run: number;
  variant: string;
  verdict: "PASS" | "FAIL";
  score: number;
  reportHash: string;
  decisionHash: string;
  /** Resolved head commit of the variant repo: proves the variant's input SHAs differ. */
  inputHead: string;
  /** false when the variant's trees equal the original's on both sides (it proves nothing). Exact reruns are always true. */
  effective: boolean;
}

export interface PerturbResult {
  command: string;
  runs: PerturbRun[];
  exactReportsMatch: boolean;
  allDecisionsMatch: boolean;
  /** Every variant actually changed the input. */
  variantsEffective: boolean;
}

const EXACT = "exact rerun";

async function gitIn(dir: string, args: readonly string[], env: Record<string, string> = {}): Promise<void> {
  const r = await run("git", ["-c", "commit.gpgsign=false", "-c", "core.autocrlf=false", ...args], { cwd: dir, env });
  if (r.exitCode !== 0) throw new ToolError(`git ${args[0] ?? ""} failed in ${dir}: ${r.stderr.trim()}`);
}

function clearDir(dir: string): void {
  for (const n of readdirSync(dir)) if (n !== ".git") rmSync(join(dir, n), { recursive: true, force: true });
}

async function extract(repoRoot: string, commit: string, dir: string, tar: string): Promise<void> {
  const r = await gitRaw(repoRoot, ["archive", "--format=tar", "-o", tar, commit]);
  if (r.exitCode !== 0) throw new ToolError(`git archive ${commit} failed: ${r.stderr.trim()}`);
  const t = await run("tar", ["-xf", tar, "-C", dir], { cwd: dir });
  if (t.exitCode !== 0) throw new ToolError(`tar failed: ${t.stderr.trim()}`);
}

/** A fresh repo with branches pt-base (merge base, transformed) and pt-head (head, transformed, child of pt-base). */
async function buildVariantRepo(opts: PerturbOptions, v: Variant, commits: { base: string; head: string }, changed: readonly string[], work: string): Promise<{ dir: string; effective: boolean }> {
  const dir = join(work, v.id);
  mkdirSync(dir, { recursive: true });
  const date = v.date ?? "2026-11-28T12:00:00Z";
  const env = {
    GIT_AUTHOR_NAME: "aicek perturb", GIT_AUTHOR_EMAIL: "perturb@aicek.invalid", GIT_AUTHOR_DATE: date,
    GIT_COMMITTER_NAME: "aicek perturb", GIT_COMMITTER_EMAIL: "perturb@aicek.invalid", GIT_COMMITTER_DATE: date,
  };
  await gitIn(dir, ["init", "-q", "-b", "pt-base"], env);
  const tar = join(work, `${v.id}.tar`);
  for (const [side, commit, branch] of [[SIDE_BASE, commits.base, "pt-base"], [SIDE_HEAD, commits.head, "pt-head"]] as const) {
    clearDir(dir);
    await extract(opts.repoRoot, commit, dir, tar);
    v.apply(dir, changed, side);
    if (branch === "pt-head") await gitIn(dir, ["switch", "-q", "-c", "pt-head"], env);
    await gitIn(dir, ["add", "-A"], env);
    await gitIn(dir, ["commit", "-q", "--allow-empty", "-m", `${v.id} ${side}`], env);
  }
  const [tb, th, ob, oh] = [await treeOf(dir, "pt-base"), await treeOf(dir, "pt-head"), await treeOf(opts.repoRoot, commits.base), await treeOf(opts.repoRoot, commits.head)];
  const effective = tb !== ob || th !== oh;
  // node_modules is linked after the commits so it can never end up in them.
  const nm = join(opts.repoRoot, "node_modules");
  if (existsSync(nm)) symlinkSync(nm, join(dir, "node_modules"));
  return { dir, effective };
}

interface Verified { report: Report; reportHash: string }

async function verifyIn(dir: string, opts: PerturbOptions): Promise<Verified> {
  const args = [opts.cliPath, ...(opts.configPath ? ["--config", opts.configPath] : []), "--json", "verify", ...(opts.tests === false ? ["--no-tests"] : []), "pt-base..pt-head"];
  const r = await run(process.execPath, args, { cwd: dir });
  if (r.exitCode !== 0 && r.exitCode !== 1) throw new ToolError(`verify failed in ${dir} (exit ${r.exitCode}): ${r.stderr.trim().split("\n")[0] ?? ""}`);
  let report: Report;
  try {
    report = JSON.parse(r.stdout) as Report;
  } catch {
    throw new ToolError(`verify printed no report JSON in ${dir}`);
  }
  return { report, reportHash: sha256Hex(r.stdout) };
}

export async function perturb(opts: PerturbOptions): Promise<PerturbResult> {
  const baseCommit = await resolveCommit(opts.repoRoot, opts.base);
  const headCommit = await resolveCommit(opts.repoRoot, opts.head);
  const mb = await mergeBase(opts.repoRoot, baseCommit, headCommit);
  const changedRaw = await git(opts.repoRoot, ["diff", "--name-only", "-z", mb, headCommit]);
  const changed = changedRaw.split("\0").filter((f) => /\.tsx?$/.test(f) && !f.endsWith(".d.ts")).sort();

  const work = mkdtempSync(join(tmpdir(), "aicek-perturb-"));
  const runs: PerturbRun[] = [];
  const push = (variant: string, v: Verified, effective: boolean): void => {
    const row: PerturbRun = {
      run: runs.length + 1,
      variant,
      verdict: v.report.verdict,
      score: v.report.score.head,
      reportHash: v.reportHash,
      decisionHash: v.report.decisionHash,
      inputHead: v.report.input.head,
      effective,
    };
    runs.push(row);
    opts.onRow?.(row);
  };
  try {
    const exact = VARIANTS[0] as Variant;
    const { dir: exactDir } = await buildVariantRepo(opts, exact, { base: mb, head: headCommit }, changed, work);
    for (let i = 0; i < opts.runs; i++) push(EXACT, await verifyIn(exactDir, opts), true);
    for (const v of VARIANTS.slice(1)) {
      const { dir, effective } = await buildVariantRepo(opts, v, { base: mb, head: headCommit }, changed, work);
      push(v.label, await verifyIn(dir, opts), effective);
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }

  const first = runs[0];
  const exactRows = runs.filter((r) => r.variant === EXACT);
  return {
    command: `aicek perturb ${opts.base}..${opts.head} --runs ${opts.runs}${opts.tests === false ? " --no-tests" : ""}`,
    runs,
    exactReportsMatch: exactRows.every((r) => r.reportHash === first?.reportHash),
    allDecisionsMatch: runs.every((r) => r.decisionHash === first?.decisionHash),
    variantsEffective: runs.every((r) => r.effective),
  };
}

const short = (h: string): string => h.slice(0, 12);

/**
 * The table printed to stdout: one line per run, ✓/✗ against run 1. Plain mode keeps the bare columns (ASCII);
 * pretty mode adds the verdict badge line, dim headers and hashes, PASS green / FAIL red (cli.md#output-style).
 */
export function renderPerturb(res: PerturbResult, opts: { mode?: "pretty" | "plain"; color?: boolean } = {}): string {
  const first = res.runs[0];
  const rows = res.runs.map((r) => {
    const exact = r.variant === EXACT;
    const sameDecision = r.decisionHash === first?.decisionHash;
    const sameReport = r.reportHash === first?.reportHash;
    const mark = !r.effective ? "✗ variant changed nothing" : exact ? (sameReport && sameDecision ? "✓ same report, same decision" : `✗ ${sameReport ? "" : "report differs"}${sameDecision ? "" : " decision differs"}`.trimEnd())
      : sameDecision ? `✓ same decision${sameReport ? "" : ", report differs"}` : "✗ decision differs";
    return [String(r.run), r.variant, r.verdict, String(r.score), short(r.reportHash), short(r.decisionHash), mark];
  });
  const head = ["run", "variant", "verdict", "score", "report", "decision", "vs run 1"];
  const widths = head.map((h, i) => Math.max(h.length, ...rows.map((r) => (r[i] ?? "").length)));
  const yes = (b: boolean): string => (b ? "yes" : "NO");
  const checks = [
    ["exact reruns share one report hash", res.exactReportsMatch],
    ["every run shares one decision hash", res.allDecisionsMatch],
    ["every variant changed the input", res.variantsEffective],
  ] as const;
  if (opts.mode === "plain") {
    const fmt = (cells: string[]): string => cells.map((c, i) => c.padEnd(widths[i] ?? 0)).join("  ").trimEnd();
    const lines = [fmt(head), ...rows.map(fmt), "", ...checks.map(([l, ok]) => `${l}: ${yes(ok)}`)];
    return asciify(lines.join("\n") + "\n");
  }
  const pad = (c: string, i: number): Span => ({ text: c.padEnd(widths[i] ?? 0) });
  const lines: Line[] = [];
  const pass = res.exactReportsMatch && res.allDecisionsMatch && res.variantsEffective;
  lines.push([verdictBadge(pass ? "PASS" : "FAIL"), { text: " " }, { text: `${res.runs.length} runs`, bold: true }, muted(` · ${checks.filter(([, ok]) => ok).length} of ${checks.length} checks hold`)], []);
  lines.push(head.flatMap((h, i): Span[] => [...(i > 0 ? [{ text: "  " }] : []), i === head.length - 1 ? muted(h) : { ...muted(h.padEnd(widths[i] ?? 0)) }]));
  for (const r of rows) {
    lines.push(r.flatMap((c, i): Span[] => {
      const sep: Span[] = i > 0 ? [{ text: "  " }] : [];
      if (i === 2) return [...sep, { ...pad(c, i), tone: c === "PASS" ? "ok" : "danger" }];
      if (i === 4 || i === 5) return [...sep, { ...pad(c, i), tone: "muted" }];
      if (i === 6) return [...sep, { text: c, tone: c.startsWith("✓") ? "ok" : "danger" }];
      return [...sep, pad(c, i)];
    }));
  }
  lines.push([]);
  for (const [l, ok] of checks) lines.push([muted(`${l}: `), { text: yes(ok), tone: ok ? "ok" : "danger", bold: !ok }]);
  return paintLines(lines, opts.color === true);
}

/** Write `.aicek/perturb.json` (canonical JSON + newline) under `dir`. */
export function writePerturb(dir: string, res: PerturbResult): string {
  mkdirSync(dir, { recursive: true });
  const path = join(dir, "perturb.json");
  writeFileSync(path, canonicalJson(res) + "\n");
  return path;
}

