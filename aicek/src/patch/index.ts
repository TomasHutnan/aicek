/**
 * `aicek patch` (cli.md#patch). Deterministic first: findings with `edits` are fixed without any LLM;
 * the rest become agent tasks (claude / opencode), each reverted when it touches a protected file.
 * After every pass the engine's verify reruns on the result. Only src/cli.ts may import this module.
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, posix } from "node:path";
import { loadConfig } from "../config/load.js";
import { canonicalRepoPath, protectedPatterns, protectionMatcher, type ProtectedPattern } from "../config/protected.js";
import { outputDir, verify } from "../engine.js";
import { ConfigError, ToolError } from "../errors.js";
import { canonicalJson } from "../report/canonical.js";
import { REPORT_JSON } from "../report/write.js";
import { git, gitRaw, treeOf } from "../source/git.js";
import { materialize, type InputSpec } from "../source/index.js";
import { EXIT, SEVERITY_ORDER, type ExitCode, type Finding, type FixEdit, type Report, type Severity } from "../types.js";
import { defaultRunner } from "./agents.js";
import { applyEdits } from "./edits.js";
import { lineDiff, type DiffLine } from "./diff.js";
import { buildTask } from "./task.js";
import { plainEntry } from "./render.js";
import type { AgentName, AgentRunner, PatchEntry, PatchLog, PatchLogFinding, PatchLogIteration, PatchMethod, PatchView } from "./types.js";

export const PATCH_LOG_JSON = "patch-log.json";
/** Findings only the owner can resolve: the agent must not edit config or tests (GATE-001, TST-001). */
const OWNER_RULES = new Set(["GATE-001", "TST-001"]);

export interface PatchOptions {
  repoRoot: string;
  configPath?: string;
  threshold: Severity | null;
  numbers: number[];
  maxIter: number;
  /** Absent: `none` when every selected finding has edits, else `claude`. */
  agent?: AgentName;
  dryRun: boolean;
  /** false: rerun verify with --no-tests. Default true. */
  tests?: boolean;
  runner?: AgentRunner;
  cacheRoot?: string;
  /** The plain-mode lines, as each finding is done (stable text, cli.md#patch). */
  out?: (s: string) => void;
  /** Called before a slow agent task starts (stderr in a TTY). */
  onProgress?: (s: string) => void;
}

export interface PatchResult {
  log: PatchLog;
  /** The same run for the pretty renderer (patch/render.ts). */
  view: PatchView;
  exit: ExitCode;
}

interface Selected {
  number: number;
  finding: Finding;
}

export interface FixPreview {
  /** edits: a deterministic fix exists; none: only an agent could fix it (or the owner must decide). */
  method: "edits" | "none";
  files: { file: string; diff: DiffLine[] }[];
  /** Why there is no preview (stale positions, protected file, needs an agent …). */
  reason?: string;
}

/**
 * The diff `aicek patch -n<n>` would commit for finding n of `report`, computed without touching anything
 * (the interactive `p` key). Mirrors runPatch's refusals: owner rules, protected files, stale positions.
 */
export function previewFix(repoRoot: string, configPath: string, report: Report, n: number): FixPreview {
  const finding = report.findings[n - 1];
  if (!finding) return { method: "none", files: [], reason: `no finding #${n}` };
  if (OWNER_RULES.has(finding.rule)) return { method: "none", files: [], reason: "needs an owner decision (config and tests are protected)" };
  if (!finding.edits || finding.edits.length === 0) {
    return { method: "none", files: [], reason: `no deterministic fix; an agent can try: aicek patch -n${n} --agent claude` };
  }
  const loaded = loadConfig(join(repoRoot, configPath));
  const isProtected = protectionMatcher([
    ...protectedPatterns(loaded.raw, configPath),
    ...loaded.config.tests.map((t) => ({ pattern: canonicalRepoPath(t, "tests", configPath), source: "tests" })),
  ]);
  const byFile = new Map<string, FixEdit[]>();
  for (const e of finding.edits) {
    let key: string;
    try {
      key = canonicalRepoPath(e.file, "edit path");
    } catch {
      return { method: "none", files: [], reason: `edit outside the repo: ${e.file}` };
    }
    byFile.set(key, [...(byFile.get(key) ?? []), e]);
  }
  const files: FixPreview["files"] = [];
  for (const [file, edits] of [...byFile].sort(([a], [b]) => (a < b ? -1 : 1))) {
    if (!safeRel(file)) return { method: "none", files: [], reason: `edit outside the repo: ${file}` };
    if (isProtected(file).length > 0) return { method: "none", files: [], reason: `edit touches protected file ${file}` };
    const abs = join(repoRoot, file);
    if (!existsSync(abs)) return { method: "none", files: [], reason: `file not found: ${file}` };
    const before = readFileSync(abs, "utf8");
    const res = applyEdits(before, edits);
    if (!res.ok) return { method: "none", files: [], reason: res.reason };
    files.push({ file, diff: lineDiff(before, res.text) });
  }
  return { method: "edits", files };
}

export function selectFindings(report: Report, threshold: Severity | null, numbers: readonly number[]): Selected[] {
  const picked = new Map<number, Selected>();
  for (const n of numbers) {
    const finding = report.findings[n - 1];
    if (!finding) throw new ConfigError(`no finding #${n} in the last verify (it reported ${report.findings.length})`);
    picked.set(n, { number: n, finding });
  }
  if (threshold !== null) {
    const limit = SEVERITY_ORDER.indexOf(threshold);
    report.findings.forEach((finding, i) => {
      const rank = SEVERITY_ORDER.indexOf(finding.severity);
      if (finding.severity !== "info" && rank <= limit) picked.set(i + 1, { number: i + 1, finding });
    });
  }
  return [...picked.values()].sort((a, b) => a.number - b.number);
}

const short = (fp: string): string => fp.slice(0, 8);
const msg = (n: number, f: Finding): string => `aicek patch: fix #${n} ${f.rule} ${f.file}:${f.line} (fp ${short(f.fingerprint)})`;

function safeRel(p: string): boolean {
  const n = posix.normalize(p);
  return !p.startsWith("/") && n !== ".." && !n.startsWith("../") && n !== ".";
}

async function porcelain(repoRoot: string, outDir: string): Promise<{ tracked: string[]; untracked: string[] }> {
  const raw = await git(repoRoot, ["status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all"]);
  const tracked: string[] = [];
  const untracked: string[] = [];
  const parts = raw.split("\0").filter((s) => s !== "");
  for (let i = 0; i < parts.length; i++) {
    const entry = parts[i] as string;
    const code = entry.slice(0, 2);   // --no-renames: a move is a delete of the source plus an add, both seen
    const path = entry.slice(3);
    if (path === outDir || path.startsWith(`${outDir}/`)) continue;
    (code === "??" ? untracked : tracked).push(path);
  }
  return { tracked, untracked };
}

async function headSha(repoRoot: string): Promise<string> {
  return (await git(repoRoot, ["rev-parse", "HEAD"])).trim();
}

function rerunTarget(report: Report): InputSpec {
  const i = report.input;
  if (i.mode === "diff" && i.base) return { mode: "diff", base: i.base, head: "HEAD" };
  if (i.mode === "at") return { mode: "at", commit: "HEAD" };
  return { mode: "tree" };
}

export async function runPatch(o: PatchOptions): Promise<PatchResult> {
  const out = o.out ?? ((s: string): void => void process.stdout.write(s));
  const runner = o.runner ?? defaultRunner;
  const { repoRoot } = o;
  const configPath = o.configPath ?? "aicek.yml";
  const loaded = loadConfig(join(repoRoot, configPath));
  // loadConfig reports paths as given; the config's repo-relative name is what the protected set needs.
  const outDir = outputDir(loaded.config).replace(/\/+$/, "");
  const reportPath = join(repoRoot, outDir, REPORT_JSON);
  if (!existsSync(reportPath)) throw new ConfigError(`no ${outDir}/${REPORT_JSON}: run \`aicek verify\` first`);
  let report = JSON.parse(readFileSync(reportPath, "utf8")) as Report;
  const scoreBefore = report.score.head;
  const view: PatchView = { dryRun: o.dryRun, nothingSelected: false, entries: [], reruns: [], verdict: report.verdict, scoreBefore, scoreAfter: scoreBefore };

  // Safety: current branch only, clean tree.
  const dirty = await porcelain(repoRoot, outDir);
  if (dirty.tracked.length + dirty.untracked.length > 0) {
    throw new ConfigError(`working tree is not clean (${[...dirty.tracked, ...dirty.untracked].slice(0, 3).join(", ")}…): commit or stash first`);
  }
  const branch = (await git(repoRoot, ["rev-parse", "--abbrev-ref", "HEAD"])).trim();
  if (branch === "HEAD") throw new ConfigError("detached HEAD: check out a branch before patching");

  let selected = selectFindings(report, o.threshold, o.numbers);
  // The hash the report used for its mode: the working tree's for `verify` without a range, else HEAD's tree.
  const treeNow = report.input.mode === "tree"
    ? (await materialize(repoRoot, "worktree", { excludeDirs: [outDir], ...(o.cacheRoot ? { cacheRoot: o.cacheRoot } : {}) })).treeHash
    : await treeOf(repoRoot, "HEAD");
  const stale = treeNow !== report.input.treeHash;
  const anyEdits = selected.some((s) => (s.finding.edits?.length ?? 0) > 0);
  if (stale && (o.numbers.length > 0 || anyEdits)) {
    throw new ConfigError(`the code changed since the last verify (tree ${short(treeNow)} ≠ report ${short(report.input.treeHash)}): rerun \`aicek verify\` before patch`);
  }
  if (selected.length === 0) {
    out("aicek patch: no findings selected\n");
    view.nothingSelected = true;
    return { log: { agent: o.agent ?? "none", selected: [], iterations: [] }, view, exit: report.verdict === "PASS" ? EXIT.PASS : EXIT.FAIL };
  }
  const agent: AgentName = o.agent ?? (selected.every((s) => (s.finding.edits?.length ?? 0) > 0 || OWNER_RULES.has(s.finding.rule)) ? "none" : "claude");

  const patterns: ProtectedPattern[] = [
    ...protectedPatterns(loaded.raw, configPath),
    ...loaded.config.tests.map((t) => ({ pattern: canonicalRepoPath(t, "tests", configPath), source: "tests" })),
  ];
  const isProtected = protectionMatcher(patterns);
  const protectedList = [...new Set(patterns.map((p) => p.pattern))].sort();

  const wanted = new Set(selected.map((s) => s.finding.fingerprint));
  const log: PatchLog = {
    agent,
    selected: selected.map((s) => ({ fingerprint: s.finding.fingerprint, rule: s.finding.rule, file: s.finding.file })),
    iterations: [],
  };

  for (let iter = 1; iter <= o.maxIter; iter++) {
    const active: Selected[] = report.findings
      .map((finding, i) => ({ number: i + 1, finding }))
      .filter((s) => wanted.has(s.finding.fingerprint));
    if (active.length === 0) break;
    const rec: PatchLogIteration = { n: iter, findings: [] };
    const applied = new Map<string, FixEdit[]>();   // per file: edits already in the tree this pass
    const originals = new Map<string, string>();
    const written = new Map<string, string>();      // file -> content we last wrote
    const agentTouched = new Set<string>();         // files changed by an agent fix this pass
    let commits = 0;

    for (const { number, finding } of active) {
      const base: Omit<PatchLogFinding, "method" | "status"> = { fingerprint: finding.fingerprint, rule: finding.rule, file: finding.file, line: finding.line };
      const add = (method: PatchMethod | null, status: PatchLogFinding["status"], extra: { commit?: string; reason?: string } = {}): void => {
        rec.findings.push({ ...base, method, status, ...extra });
      };
      const note = (e: Pick<PatchEntry, "action"> & Partial<PatchEntry>): void => {
        const entry: PatchEntry = {
          iter, n: number, rule: finding.rule, file: finding.file, line: finding.line, fp: short(finding.fingerprint),
          ...(finding.symbol ? { symbol: finding.symbol.slice(finding.symbol.indexOf("#") + 1) } : {}), ...e,
        };
        view.entries.push(entry);
        const text = entry.quiet ? "" : plainEntry(entry);
        if (text !== "") out(text);
      };

      if (OWNER_RULES.has(finding.rule)) {
        add(null, "skipped", { reason: "needs an owner decision (config and tests are protected)" });
        note({ action: "skip", reason: "needs an owner decision (config and tests are protected)", plainReason: "owner decision" });
        continue;
      }

      // 1. Deterministic edits, no LLM.
      if (finding.edits && finding.edits.length > 0) {
        // Group by canonical path, so `./a.ts` and `a.ts` are one file (not two that overwrite each other).
        const byFile = new Map<string, FixEdit[]>();
        let badPath: string | null = null;
        for (const e of finding.edits) {
          let key: string;
          try {
            key = canonicalRepoPath(e.file, "edit path");
          } catch {
            badPath = e.file;
            break;
          }
          byFile.set(key, [...(byFile.get(key) ?? []), e]);
        }
        if (badPath !== null) {
          add("edits", "rejected", { reason: `edit outside the repo: ${badPath}` });
          note({ action: "reject", method: "edits", reason: `edit outside the repo: ${badPath}`, plainReason: "edit outside the repo" });
          continue;
        }
        if (o.dryRun) {
          const diff = dryDiff(repoRoot, byFile);
          note({ action: "edits", method: "edits", edits: finding.edits.map((e) => ({ file: e.file, line: e.line, column: e.column, endLine: e.endLine, endColumn: e.endColumn, replacement: e.replacement })), ...(diff ? { diff } : {}) });
          add("edits", "skipped", { reason: "dry run" });
          continue;
        }
        const next = new Map<string, string>();
        const nextEdits = new Map<string, FixEdit[]>();
        let failure: string | null = null;
        let stale = false;
        for (const [rawFile, edits] of [...byFile].sort(([a], [b]) => (a < b ? -1 : 1))) {
          let file: string;
          try {
            file = canonicalRepoPath(rawFile, "edit path");
          } catch {
            failure = `edit outside the repo: ${rawFile}`;
            break;
          }
          if (!safeRel(file)) { failure = `edit outside the repo: ${rawFile}`; break; }
          if (isProtected(file).length > 0) { failure = `edit touches protected file ${file}`; break; }
          const abs = join(repoRoot, file);
          if (!existsSync(abs)) { failure = `file not found: ${file}`; break; }
          // Edit positions belong to the file as verify saw it; an earlier agent fix invalidates them.
          const current = readFileSync(abs, "utf8");
          if (agentTouched.has(file) || (written.has(file) && written.get(file) !== current)) { stale = true; break; }
          if (!originals.has(file)) originals.set(file, current);
          const res = applyEdits(originals.get(file) as string, [...(applied.get(file) ?? []), ...edits]);
          if (!res.ok) { failure = res.reason; break; }
          next.set(file, res.text);
          nextEdits.set(file, edits);
        }
        if (stale) {
          add("edits", "skipped", { reason: "stale after earlier fix" });
          note({ action: "skip", method: "edits", reason: "stale after earlier fix", plainReason: "stale after earlier fix" });
          continue;
        }
        if (failure !== null) {
          add("edits", "rejected", { reason: failure });
          note({ action: "reject", method: "edits", reason: failure, plainReason: failure });
          continue;
        }
        const files: string[] = [];
        for (const [file, text] of next) {
          if (text !== readFileSync(join(repoRoot, file), "utf8")) {
            writeFileSync(join(repoRoot, file), text);
            written.set(file, text);
            files.push(file);
          }
          applied.set(file, [...(applied.get(file) ?? []), ...(nextEdits.get(file) ?? [])]);
        }
        if (files.length === 0) {
          add("edits", "skipped", { reason: "already applied" });
          note({ action: "skip", method: "edits", reason: "already applied", plainReason: "already applied", quiet: true });
          continue;
        }
        const sha = await commitFiles(repoRoot, files, msg(number, finding));
        commits++;
        add("edits", "committed", { commit: sha });
        note({ action: "fixed", method: "edits", commit: sha, message: msg(number, finding) });
        continue;
      }

      // 2. Agent task.
      if (agent === "none") {
        add(null, "skipped", { reason: "no machine-applicable edits and --agent none" });
        note({ action: "skip", reason: "no machine-applicable edits and --agent none", plainReason: "no edits (--agent none)" });
        continue;
      }
      const task = buildTask(number, finding, protectedList);
      if (o.dryRun) {
        note({ action: "task", method: agent, agent, prompt: task.prompt });
        add(agent, "skipped", { reason: "dry run" });
        continue;
      }
      o.onProgress?.(`asking ${agent} to fix #${number} ${finding.rule} ${finding.file}:${finding.line}`);
      const before = await headSha(repoRoot);
      const preUntracked = new Set((await porcelain(repoRoot, outDir)).untracked);
      const outcome = await runner(agent, task, repoRoot);
      const now = await porcelain(repoRoot, outDir);
      const newUntracked = now.untracked.filter((p) => !preUntracked.has(p));
      const moved = (await git(repoRoot, ["diff", "--name-only", "-z", "--no-renames", before])).split("\0").filter((s) => s !== "");
      const changed = [...new Set([...moved, ...now.tracked, ...newUntracked])].filter((p) => p !== outDir && !p.startsWith(`${outDir}/`)).sort();
      const touched = changed.filter((p) => isProtected(p).length > 0);
      let reason: string | null = null;
      if (!outcome.ok) reason = `agent failed: ${outcome.detail ?? "unknown"}`;
      else if (touched.length > 0) reason = `agent touched protected file(s): ${touched.join(", ")}`;
      else if (changed.length === 0) reason = "agent made no change";
      if (reason !== null) {
        await revert(repoRoot, before, newUntracked);
        add(agent, "rejected", { reason });
        note({ action: "reject", method: agent, reason, plainReason: reason });
        continue;
      }
      for (const c of changed) agentTouched.add(c);
      await revert(repoRoot, before, [], true);   // drop any commit the agent made itself, keep its edits staged below
      const sha = await commitFiles(repoRoot, changed, msg(number, finding));
      commits++;
      add(agent, "committed", { commit: sha });
      note({ action: "fixed", method: agent, commit: sha, message: msg(number, finding) });
    }

    if (o.dryRun) {
      log.iterations.push(rec);
      out("dry run: nothing changed\n");
      return { log, view, exit: EXIT.PASS };
    }

    const res = await verify({
      repoRoot,
      target: rerunTarget(report),
      configPath,
      tests: o.tests ?? true,
      ...(o.cacheRoot ? { cacheRoot: o.cacheRoot } : {}),
    });
    report = res.report;
    const remaining = report.findings.filter((f) => wanted.has(f.fingerprint)).map((f) => f.fingerprint);
    rec.after = { verdict: report.verdict, score: report.score.head, remaining: [...new Set(remaining)].sort() };
    log.iterations.push(rec);
    view.reruns.push({ iter, verdict: report.verdict, score: report.score.head, remaining: remaining.length, selected: wanted.size });
    out(`verify  ${report.verdict}  score ${report.score.head}  ${remaining.length} selected finding(s) remain\n`);
    if (remaining.length === 0 || commits === 0) break;
  }

  const remaining = new Set(report.findings.filter((f) => wanted.has(f.fingerprint)).map((f) => f.fingerprint));
  log.result = {
    verdict: report.verdict,
    scoreBefore,
    scoreAfter: report.score.head,
    resolved: [...wanted].filter((f) => !remaining.has(f)).sort(),
    remaining: [...remaining].sort(),
  };
  const logPath = join(repoRoot, outDir, PATCH_LOG_JSON);
  mkdirSync(dirname(logPath), { recursive: true });
  writeFileSync(logPath, canonicalJson(log) + "\n");
  view.verdict = report.verdict;
  view.scoreAfter = report.score.head;
  return { log, view, exit: report.verdict === "PASS" ? EXIT.PASS : EXIT.FAIL };
}

/** The diff a dry run would make per file (best effort: a file that cannot be read or edited just has no diff). */
function dryDiff(repoRoot: string, byFile: ReadonlyMap<string, FixEdit[]>): PatchEntry["diff"] | undefined {
  const files: NonNullable<PatchEntry["diff"]> = [];
  for (const [file, edits] of [...byFile].sort(([a], [b]) => (a < b ? -1 : 1))) {
    if (!safeRel(file)) return undefined;
    const abs = join(repoRoot, file);
    if (!existsSync(abs)) return undefined;
    const before = readFileSync(abs, "utf8");
    const res = applyEdits(before, edits);
    if (!res.ok) return undefined;
    files.push({ file, diff: lineDiff(before, res.text) });
  }
  return files;
}

async function commitFiles(repoRoot: string, files: readonly string[], message: string): Promise<string> {
  await git(repoRoot, ["add", "--", ...files]);
  const r = await gitRaw(repoRoot, ["-c", "commit.gpgsign=false", "commit", "-q", "-m", message]);
  if (r.exitCode !== 0) throw new ToolError(`git commit failed: ${(r.stderr || r.stdout).trim()}`);
  return headSha(repoRoot);
}

/** Back to `before`: tracked files restored, files the agent created removed. `soft` keeps the working tree (only HEAD moves). */
async function revert(repoRoot: string, before: string, newUntracked: readonly string[], soft = false): Promise<void> {
  await git(repoRoot, ["reset", soft ? "--soft" : "--hard", before]);
  for (const p of newUntracked) rmSync(join(repoRoot, p), { force: true, recursive: true });
}
