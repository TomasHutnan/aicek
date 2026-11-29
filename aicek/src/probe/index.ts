/**
 * The change experiment (CHG-003), probe.md. Public API:
 * - `runProbe`: sanity run, one injection per decision site, matrix, minimal set, confirm step.
 * - `replaySite`: one site's edit and test run, for `aicek probe --site`.
 *
 * Everything that can't be checked goes to `notChecked` with a `CHG-003 <policy>: …` reason; the
 * probe never guesses a row. Sites are processed in sorted order, each in a fresh copy.
 */
import { lstat, rm } from "node:fs/promises";
import { join } from "node:path";
import picomatch from "picomatch";
import { policySymbol, usedByEntries, type AicekConfig, type PolicyConfig } from "../config/schema.js";
import { ConfigError, ToolError } from "../errors.js";
import type { Facts, NotChecked, ProbeFailure, ProbeOutcome, ProbeResult, ProbeSiteRow, Snapshot } from "../types.js";
import { isForbiddenCommand, run, splitCommand } from "../util/exec.js";
import { byteCompare } from "../util/sort.js";
import { compareSites, Injector, siteKey, type PreparedSite, type ProbeSite } from "./inject.js";
import { canonicalSite, minimalCover, orderedResults, type CanonicalCandidate } from "./matrix.js";
import { runInCopy, runRequirementTests, Workspace, type TestRun } from "./run.js";
import { reportDetail } from "../util/progress.js";

export type { ProbeSite } from "./inject.js";
export { bindRequirement, detectDirection, injectedText, siteKey } from "./inject.js";
export { minimalCover, EXACT_COVER_LIMIT } from "./matrix.js";

export interface ProbeInput {
  policyName: string;
  config: AicekConfig;
  headSnapshot: Snapshot;
  headFacts: Facts;
  sites: ProbeSite[];
  cacheRoot?: string;           // default `$TMPDIR/aicek`
  timeoutMs?: number;           // per vitest run
}

/** The confirm step (probe.md step 7): evidence only, it never changes the table. */
export interface ProbeConfirm {
  sites: string[];              // the minimal set that was applied together
  passed: boolean;              // all requirement tests passed
  regression?: { command: string; exitCode: number; passed: boolean };
}

export interface ProbeOutput {
  probe: ProbeResult | null;
  notChecked: NotChecked[];     // sorted by (site, reason)
  confirm?: ProbeConfirm;
}

interface Ctx {
  name: string;
  policy: PolicyConfig;
  experiment: NonNullable<PolicyConfig["experiment"]>;
  symbol: string;
  columns: string[];
  handlers: { label: string; file: string; symbol: string }[];
}

const nc = (ctx: Pick<Ctx, "name">, site: string, reason: string): NotChecked => ({ site, reason: `CHG-003 ${ctx.name}: ${reason}` });

function sortNotChecked(items: NotChecked[]): NotChecked[] {
  return [...items].sort((a, b) => byteCompare(a.site, b.site) || byteCompare(a.reason, b.reason));
}

/** used_by entries as (label, file, symbol); list-form globs expand to the matched function names. */
function handlersOf(policy: PolicyConfig, facts: Facts): Ctx["handlers"] {
  const out: Ctx["handlers"] = [];
  for (const e of usedByEntries(policy)) {
    if (e.label !== null) {
      out.push({ label: e.label, file: e.file, symbol: e.symbol });
      continue;
    }
    const fileMatch = picomatch(e.file);
    const symMatch = picomatch(e.symbol);
    for (const fn of facts.functions) {
      // Same label and match rule as rules/own/policy.ts (the symbol path after `file#`), so columns line up with handlers.
      const path = fn.id.slice(fn.file.length + 1);
      if (fileMatch(fn.file) && symMatch(path) && !out.some((h) => h.label === path)) out.push({ label: path, file: fn.file, symbol: fn.name });
    }
  }
  return out;
}

function context(input: Pick<ProbeInput, "policyName" | "config" | "headFacts">): Ctx | null {
  const policy = input.config.policies[input.policyName];
  if (!policy?.experiment) return null;
  const handlers = handlersOf(policy, input.headFacts);
  return {
    name: input.policyName,
    policy,
    experiment: policy.experiment,
    symbol: policySymbol(input.policyName, policy),
    columns: handlers.map((h) => h.label),
    handlers,
  };
}

const lastName = (path: string | null): string | null => (path === null ? null : (path.split(".").pop() ?? null));

/** Steps 1–4 for every site: prepared (injectable) sites in sorted order, plus the rejected ones. */
function prepareSites(ctx: Ctx, input: ProbeInput): { prepared: { p: PreparedSite; files: Map<string, string> }[]; notChecked: NotChecked[] } {
  const injector = new Injector(input.headSnapshot.dir);
  const seen = new Set<string>();
  const keys = new Set<string>();
  const sites = [...input.sites].sort(compareSites).filter((s) => !seen.has(s.conditionId) && (seen.add(s.conditionId), true));
  const prepared: { p: PreparedSite; files: Map<string, string> }[] = [];
  const notChecked: NotChecked[] = [];
  for (const site of sites) {
    const a = injector.analyse(site, ctx.experiment.requirement, site.file === ctx.policy.file ? ctx.symbol : null);
    let key = a.key;
    if (keys.has(key)) key = `${site.file}:${site.line}:${site.column}`;
    keys.add(key);
    if (!a.ok) {
      notChecked.push(nc(ctx, key, a.reason));
      continue;
    }
    const p: PreparedSite = { site: a.site, key, direction: a.direction, subject: a.subject, original: a.original, injected: a.injected, inFunction: a.inFunction };
    const r = injector.render([p]);
    if (!r.ok) {
      notChecked.push(nc(ctx, key, r.reason));
      continue;
    }
    prepared.push({ p, files: r.files });
  }
  return { prepared, notChecked };
}

function candidateOf(ctx: Ctx, p: PreparedSite): CanonicalCandidate {
  const fn = lastName(p.inFunction);
  const inPolicy = p.site.file === ctx.policy.file && fn === ctx.symbol;
  const handler =
    (p.site.inHandler !== undefined && ctx.columns.includes(p.site.inHandler) ? p.site.inHandler : undefined) ??
    ctx.handlers.find((h) => h.file === p.site.file && fn !== null && picomatch(h.symbol)(fn))?.label ??
    null;
  return { key: p.key, inPolicy, handlerLabel: handler };
}

async function testsExist(snapshot: Snapshot, tests: string): Promise<boolean> {
  if (picomatch.scan(tests).isGlob) return true;
  const st = await lstat(join(snapshot.dir, tests)).catch(() => null);
  return st?.isFile() ?? false;
}

/** Sanity run on the unmodified head: notChecked entries when the experiment is invalid. */
function sanityProblems(ctx: Ctx, sanity: TestRun): NotChecked[] {
  const tests = ctx.experiment.tests;
  if (sanity.status === "load-error") return [nc(ctx, tests, "requirement tests failed to load; experiment not run")];
  if (sanity.status === "error") return [nc(ctx, tests, `${sanity.reason}; experiment not run`)];
  const out: NotChecked[] = [];
  for (const c of ctx.columns) {
    if (sanity.testsPerColumn[c] === 0) out.push(nc(ctx, tests, `no requirement tests for ${c} (one top-level describe per used_by label); experiment not run`));
    else if (sanity.results[c] === "PASS") out.push(nc(ctx, tests, `requirement tests already pass for ${c} on unmodified code; experiment invalid`));
  }
  return out;
}

/** The change experiment for one policy (probe.md#algorithm). */
export async function runProbe(input: ProbeInput): Promise<ProbeOutput> {
  const ctx = context(input);
  if (!ctx) return { probe: null, notChecked: [] };
  const tests = ctx.experiment.tests;
  const opts = { tests, columns: ctx.columns, ...(input.timeoutMs !== undefined ? { timeoutMs: input.timeoutMs } : {}) };
  if (ctx.columns.length === 0) return { probe: null, notChecked: [nc(ctx, ctx.policy.file, "no used_by handlers; experiment not run")] };
  if (!(await testsExist(input.headSnapshot, tests))) {
    return { probe: null, notChecked: [nc(ctx, tests, "requirement tests not found; experiment not run")] };
  }

  const ws = await Workspace.open(input.headSnapshot, input.cacheRoot);
  try {
    // 0. Sanity run.
    reportDetail({ detail: `sanity run of ${tests}` });
    const sanity = await runRequirementTests(ws, "sanity", new Map(), opts);
    const invalid = sanityProblems(ctx, sanity);
    if (invalid.length > 0) return { probe: null, notChecked: sortNotChecked(invalid) };

    // 1–4. Subject, direction, rewrite, in-memory diagnostics.
    const { prepared, notChecked } = prepareSites(ctx, input);
    if (input.sites.length === 0) notChecked.push(nc(ctx, ctx.policy.file, "no decision sites; experiment not run"));

    // 5. One isolated run per site.
    const rows: { p: PreparedSite; files: Map<string, string>; results: Record<string, ProbeOutcome>; failures: ProbeFailure[] }[] = [];
    for (const [i, s] of prepared.entries()) {
      reportDetail({ detail: `${s.p.key} (${tests})`, current: i + 1, total: prepared.length });
      const r = await runRequirementTests(ws, `site-${i + 1}`, s.files, opts);
      if (r.status !== "ran") {
        notChecked.push(nc(ctx, s.p.key, r.status === "load-error" ? "requirement tests failed to load after the injection" : r.reason));
        continue;
      }
      rows.push({ ...s, results: orderedResults(r.results, ctx.columns), failures: r.failures });
    }

    // 6. Matrix, canonical site, minimal set.
    const canonical = canonicalSite(rows.map((r) => candidateOf(ctx, r.p)), ctx.columns);
    const oneEdit = rows.find((r) => r.p.key === canonical);
    if (!oneEdit) {
      if (rows.length > 0 || prepared.length > 0) notChecked.push(nc(ctx, ctx.policy.file, "no checkable site in the policy or a used_by handler; experiment not run"));
      return { probe: null, notChecked: sortNotChecked(notChecked) };
    }
    const matrix: ProbeSiteRow[] = rows.map((r) => ({ site: r.p.key, direction: r.p.direction, injected: r.p.injected, results: r.results }));
    const cover = minimalCover(rows.map((r) => r.results), ctx.columns);
    for (const c of cover.uncovered) notChecked.push(nc(ctx, tests, `no single-site edit makes ${c} pass; not counted in sites needed`));

    // 7. Confirm: the minimal set together, plus the regression command once.
    const chosen = cover.indices.map((i) => rows[i]!);
    reportDetail({ detail: `confirming ${chosen.length} ${chosen.length === 1 ? "site" : "sites"} together` });
    const confirm = await confirmSet(ctx, ws, input, chosen.map((r) => r.p), opts);
    if (!confirm.passed && chosen.length > 0) {
      notChecked.push(nc(ctx, tests, "the minimal set applied together did not pass all requirement tests"));
    }

    const probe: ProbeResult = {
      policy: ctx.name,
      canonicalSite: oneEdit.p.key,
      columns: ctx.columns,
      oneEdit: oneEdit.results,
      matrix,
      sitesNeeded: cover.indices.length,
      approximate: cover.approximate,
      failures: oneEdit.failures.filter((f) => oneEdit.results[f.column] === "FAIL"),
    };
    return { probe, notChecked: sortNotChecked(notChecked), confirm };
  } finally {
    await ws.close();
  }
}

async function confirmSet(
  ctx: Ctx,
  ws: Workspace,
  input: ProbeInput,
  set: PreparedSite[],
  opts: { tests: string; columns: string[]; timeoutMs?: number },
): Promise<ProbeConfirm> {
  const sites = set.map((p) => p.key);
  if (set.length === 0) return { sites, passed: false };
  const rendered = new Injector(input.headSnapshot.dir).render(set);
  if (!rendered.ok) return { sites, passed: false };
  const dir = await ws.copy("confirm", rendered.files);
  try {
    const r = await runInCopy(dir, opts);
    const passed = r.status === "ran" && ctx.columns.every((c) => r.results[c] === "PASS");
    const out: ProbeConfirm = { sites, passed };
    const command = ctx.experiment.regression;
    if (command) {
      const [cmd, ...args] = splitCommand(command);
      if (cmd === undefined) throw new ConfigError(`policies.${ctx.name}.experiment.regression is empty`);
      if (isForbiddenCommand(cmd)) throw new ConfigError(`policies.${ctx.name}.experiment.regression must not use ${cmd}: verify must not fetch packages`);
      let exitCode: number;
      try {
        exitCode = (await run(cmd, args, { cwd: dir, timeoutMs: opts.timeoutMs ?? 10 * 60 * 1000 })).exitCode;
      } catch (e) {
        if (!(e instanceof ToolError)) throw e;
        exitCode = -1;
      }
      out.regression = { command, exitCode, passed: exitCode === 0 };
    }
    return out;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export interface ReplayInput extends ProbeInput {
  site: string;                 // "src/api.ts:5" (or "src/api.ts:5:7" to pick one of several on a line)
}

export interface ReplayOutput {
  row: ProbeSiteRow | null;
  failures: ProbeFailure[];
  notChecked: NotChecked[];
}

/** `aicek probe --site <file:line>`: reapply that one edit in a fresh copy and rerun the requirement tests. */
export async function replaySite(input: ReplayInput): Promise<ReplayOutput> {
  const ctx = context(input);
  if (!ctx) return { row: null, failures: [], notChecked: [] };
  const matches = input.sites.filter((s) => siteKey(s) === input.site || `${siteKey(s)}:${s.column}` === input.site);
  if (matches.length === 0) return { row: null, failures: [], notChecked: [nc(ctx, input.site, "not a decision site of this policy")] };
  const { prepared, notChecked } = prepareSites(ctx, { ...input, sites: matches.slice(0, 1) });
  const s = prepared[0];
  if (!s) return { row: null, failures: [], notChecked: sortNotChecked(notChecked) };
  const ws = await Workspace.open(input.headSnapshot, input.cacheRoot);
  try {
    const opts = { tests: ctx.experiment.tests, columns: ctx.columns, ...(input.timeoutMs !== undefined ? { timeoutMs: input.timeoutMs } : {}) };
    const r = await runRequirementTests(ws, "site-1", s.files, opts);
    if (r.status !== "ran") return { row: null, failures: [], notChecked: [nc(ctx, s.p.key, r.reason)] };
    const results = orderedResults(r.results, ctx.columns);
    return {
      row: { site: s.p.key, direction: s.p.direction, injected: s.p.injected, results },
      failures: r.failures.filter((f) => results[f.column] === "FAIL"),
      notChecked: [],
    };
  } finally {
    await ws.close();
  }
}

/** The owner's-table columns runProbe would use (used_by labels, config order); empty without an experiment. */
export function probeColumns(input: Pick<ProbeInput, "policyName" | "config" | "headFacts">): string[] {
  return context(input)?.columns ?? [];
}
