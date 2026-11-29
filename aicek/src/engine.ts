/**
 * The verify pipeline and the rule registry (architecture.md "What verify does" steps 1–10).
 *
 *  1. config at head (+ base, for GATE-001)          6. rules in config order (registry lookup)
 *  2. snapshots + diff (source/)                      7. probe stage (CHG-003)
 *  3. coverage per snapshot                           8. score base → head
 *  4. facts for base and head                         9. verdict: sort, only_new, gate (report/assemble)
 *  5. checked set                                    10. canonical report.json + SARIF (report/write)
 *
 * Every step reads the snapshot directories, never the working tree. Nothing here reads the clock or
 * the network; child processes (coverage, probe) run through util/exec with a fixed environment.
 *
 * Extension points (search for "SLOT"):
 * - REGISTRY: rule kinds by name. Policy checks (CHG-002, DUP-001) and the convention adapters
 *   (ast-grep, dependency-cruiser) are planned from the config but have no kind yet; a planned rule
 *   without a kind is reported in `notChecked` with PENDING_REASON, never silently passed.
 * - POLICY_STAGE: the policy helpers the score needs (dup/sites per function) and the policy notChecked.
 * - PROBE_STAGE: CHG-003, run after the rules; its results go to Report.probes.
 * Tests inject stubs through `VerifyOptions.stages`.
 */
import { readFile } from "node:fs/promises";
import { basename, join } from "node:path";
import picomatch from "picomatch";
import { ts } from "ts-morph";
import { loadConfig, type LoadedConfig } from "./config/load.js";
import { canonicalRepoPath, CONFIG_PATH } from "./config/protected.js";
import { policySeverity, type AicekConfig, type ConventionConfig } from "./config/schema.js";
import { CancelledError, ConfigError, NotCheckedError, ToolError } from "./errors.js";
import { extractFactsCached } from "./facts/cache.js";
import { finalizeReport, fingerprint, gateFromConfig, type PartialReport } from "./report/assemble.js";
import { canonicalJson, sha256Hex } from "./report/canonical.js";
import { writeOutputs, type WrittenOutputs } from "./report/write.js";
import { gateIntegrity, gateSeverity, approvedHash, GATE_RULE, type GateRuleConfig } from "./rules/own/gate.js";
import { delegationRule } from "./rules/own/delegation.js";
import { conditionCloneRule } from "./rules/own/condition-clone.js";
import { driftRule, dupPolicyWithDrift, dupSitesWithDrift } from "./rules/own/drift.js";
import { policyNotChecked, policySitesIn, within } from "./rules/own/policy.js";
import { runWitnesses, writeWitnessFiles, type WitnessFile, type WitnessStageInput, type WitnessStageOutput } from "./probe/witness.js";
import { replaySite, runProbe, type ProbeSite, type ReplayOutput } from "./probe/index.js";
import { testTamper, TST_RULE } from "./rules/own/test-tamper.js";
import { emptyTest, EMPTY_TEST_RULE } from "./rules/own/empty-test.js";
import { diffCoverage, DIFF_COVERAGE_RULE } from "./rules/own/diff-coverage.js";
import { astGrep } from "./rules/conventions/ast-grep.js";
import { depCruise } from "./rules/conventions/dependency-cruiser.js";
import { depsOf } from "./rules/conventions/common.js";
import { runCoverage, scoreDetail, scoreFindingOptions, scoreFindings, type CoverageResult } from "./score/index.js";
import { defaultCacheRoot } from "./source/snapshot.js";
import { checkedSet, readSnapshotFile, reportInput, resolveInput, type InputSpec, type ResolvedInput } from "./source/index.js";
import {
  emptyFacts, type CoverageLines, type Facts, type Finding, type NotChecked, type ProbeResult, type Report, type RuleContext, type RuleInstance,
  type RuleKind, type Severity, type Snapshot,
} from "./types.js";
import { cancelScope, splitCommand } from "./util/exec.js";
import { progressScope, withDetailPrefix, type Detail } from "./util/progress.js";
import { byteCompare, sortBytes } from "./util/sort.js";
import { TOOL_VERSION } from "./version.js";

// ---------------------------------------------------------------------------
// Registry
// ---------------------------------------------------------------------------

/** What the engine needs to know about a rule kind beyond the frozen RuleKind contract. */
export interface RegistryEntry {
  // RuleKind is invariant in its config type; entries are validated through configSchema at run time.
  rule: RuleKind<any>;
  /**
   * "diff": compares base with head (GATE-001, TST-001); runs once, in diff mode only.
   * "state": a property of one snapshot (policies, conventions); in diff mode it also runs on base,
   * so `gate.only_new` can drop findings that already exist there.
   */
  scope: "diff" | "state";
  /** Analyser versions this kind runs (e.g. {"@ast-grep/cli": "0.51.1"}), added to Report.tool.deps when it ran. */
  deps?: Readonly<Record<string, string>>;
}
export type Registry = ReadonlyMap<string, RegistryEntry>;

/** Kind names. Policy and convention kinds are planned from the config even before they are registered. */
export const KIND = {
  gate: "gate-integrity",                 // GATE-001
  testTamper: "test-tamper",              // TST-001
  emptyTest: "empty-test",                // TST-006
  diffCoverage: "diff-coverage",          // TST-005
  delegation: "policy-delegation",        // CHG-002, one instance per policy
  conditionClone: "condition-clone",      // DUP-001, one instance per policy
  drift: "drift",                         // DUP-002, one instance per policy
  astGrep: "ast-grep",                    // conventions.<name> with `uses: ast-grep`
  dependencyCruiser: "dependency-cruiser",// conventions.<name> with `uses: dependency-cruiser`
} as const;

/** Config of a CHG-002 / DUP-001 instance: the policy key. The rule reads the rest from ctx.config. */
export interface PolicyRuleConfig { policy: string }
/** Config of a convention instance: its key plus the config entry (rule file, severity). */
export interface ConventionRuleConfig extends ConventionConfig { name: string }

export const DEFAULT_REGISTRY: Registry = new Map<string, RegistryEntry>([
  [KIND.gate, { rule: gateIntegrity, scope: "diff" }],
  [KIND.testTamper, { rule: testTamper, scope: "diff" }],
  [KIND.emptyTest, { rule: emptyTest, scope: "diff" }],
  [KIND.diffCoverage, { rule: diffCoverage, scope: "diff" }],
  [KIND.delegation, { rule: delegationRule, scope: "state" }],         // CHG-002
  [KIND.conditionClone, { rule: conditionCloneRule, scope: "state" }], // DUP-001
  [KIND.drift, { rule: driftRule, scope: "state" }],                   // DUP-002
  // Convention adapters: the pinned binaries run on the snapshot; their installed versions go into tool.deps.
  [KIND.astGrep, { rule: astGrep, scope: "state", deps: depsOf("@ast-grep/cli") }],
  [KIND.dependencyCruiser, { rule: depCruise, scope: "state", deps: depsOf("dependency-cruiser") }],
]);

/** notChecked reason for a planned rule or stage that this build doesn't have yet. */
export const PENDING_REASON = "not available in this build; not checked";

// ---------------------------------------------------------------------------
// Stages (slots)
// ---------------------------------------------------------------------------

/** Policy helpers outside the RuleKind contract: what the score and the notChecked list need. */
export interface PolicyStage {
  /** FunctionFact id → edit sites of the policy whose condition it copies (score.md dup/sites). */
  dupSites(config: AicekConfig, facts: Facts, dir?: string): ReadonlyMap<string, number>;
  /** FunctionFact id → name of the policy it copies (score breakdown); optional. */
  dupPolicies?(config: AicekConfig, facts: Facts, dir?: string): ReadonlyMap<string, string>;
  /** Limits of policy resolution (missing handler, unsupported condition, …), sorted. */
  notChecked(config: AicekConfig, facts: Facts, dir?: string): NotChecked[];
}

export interface ProbeStageInput {
  config: AicekConfig;
  head: Facts;
  headSnapshot: Snapshot;
  checked: string[];
  /** Static head findings after the rules ran (CHG-002, DUP-001, …), sorted. CHG-003 fires only where none explains a FAIL. */
  findings: readonly Finding[];
  cacheRoot?: string;
}

export interface ProbeStageOutput {
  probes: ProbeResult[];
  /** New findings only (CHG-003). The engine adds the one-edit probe row to CHG-002 findings itself. */
  findings: Finding[];
  notChecked: NotChecked[];
  /** Analysers the probe ran, e.g. the repo's vitest. */
  deps?: Record<string, string>;
}

export type ProbeStage = (input: ProbeStageInput) => Promise<ProbeStageOutput>;

export const POLICY_STAGE: PolicyStage | null = { dupSites: dupSitesWithDrift, dupPolicies: dupPolicyWithDrift, notChecked: policyNotChecked };

/** CHG-003 severity when the config doesn't override it (config-format.md). */
const CHG_003 = "CHG-003";

/**
 * The change experiment per policy with an `experiment` (probe.md). CHG-003 findings only for an entry
 * point the canonical one-edit doesn't reach that no CHG-002 / DUP-001 finding of the policy explains.
 */
export const PROBE_STAGE: ProbeStage | null = async (input) => {
  const probes: ProbeResult[] = [];
  const findings: Finding[] = [];
  const notChecked: NotChecked[] = [];
  const deps: Record<string, string> = {};
  for (const name of Object.keys(input.config.policies)) {
    const policy = input.config.policies[name]!;
    if (!policy.experiment) continue;
    const ps = policySitesIn(input.config, input.head, name);
    const sites: ProbeSite[] = ps.sites.map((s) => ({
      file: s.cond.loc.file,
      line: s.cond.loc.line,
      column: s.cond.loc.column,
      conditionId: s.cond.id,
      ...(s.handler !== undefined ? { inHandler: s.handler } : {}),
    }));
    const out = await runProbe({ policyName: name, config: input.config, headSnapshot: input.headSnapshot, headFacts: input.head, sites, ...(input.cacheRoot !== undefined ? { cacheRoot: input.cacheRoot } : {}) });
    notChecked.push(...out.notChecked);
    if (!out.probe) continue;
    probes.push(out.probe);
    const pv = await packageVersion(input.headSnapshot.dir, "vitest");
    if (pv) deps["vitest"] = pv;
    for (const col of out.probe.columns) {
      if (out.probe.oneEdit[col] !== "FAIL") continue;
      const handler = ps.handlers.find((h) => h.label === col);
      if (!handler) {
        notChecked.push({ site: name, reason: `CHG-003 ${name}: probe column ${col} matches no used_by handler; not checked` });
        continue;
      }
      const explained = input.findings.some(
        (f) => (f.rule === "CHG-002" || f.rule === "DUP-001" || f.rule === "DUP-002") && f.subject === name && f.symbol !== undefined && within(f.symbol, handler.fn.id),
      );
      if (explained) continue;
      const failure = out.probe.failures.find((f) => f.column === col);
      findings.push({
        rule: CHG_003,
        subject: name,
        severity: policySeverity(policy, CHG_003),
        file: handler.fn.file,
        line: handler.fn.loc.line,
        symbol: handler.fn.id,
        message: `${col} is not reached by an edit at ${name}, and no static finding explains it`,
        evidence: [
          { kind: "probe", message: probeRowMessage(out.probe) },
          ...(policy.hint !== undefined ? [{ kind: "note" as const, message: policy.hint }] : []),
          ...(failure ? [{ kind: "note" as const, message: `${failure.input}: expected ${failure.expected}, actual ${failure.actual}` }] : []),
        ],
        cost: { sites: ps.editSites },
        fix: `call ${name}(…) in ${handler.label}`,
        fingerprint: fingerprint(CHG_003, handler.fn.id, `${name}:unreached`, 0),
      });
    }
  }
  return { probes, findings, notChecked, deps };
};

/** DUP-002 witnesses: run the generated tests, confirm or drop (probe/witness.ts). */
export type WitnessStage = (input: WitnessStageInput) => Promise<WitnessStageOutput>;

export interface Stages {
  registry: Registry;
  policy: PolicyStage | null;
  probe: ProbeStage | null;
  witness: WitnessStage | null;
}

export const DEFAULT_STAGES: Stages = { registry: DEFAULT_REGISTRY, policy: POLICY_STAGE, probe: PROBE_STAGE, witness: runWitnesses };

// ---------------------------------------------------------------------------
// Options and results
// ---------------------------------------------------------------------------

/** Stages in pipeline order, as reported to `VerifyOptions.onProgress` (cli.md#ui). */
export const STAGES = ["snapshot", "coverage", "facts", "rules", "probe", "witness", "score", "write"] as const;
export type Stage = (typeof STAGES)[number];
export interface ProgressEvent {
  stage: Stage;
  /** `update`: the running stage reached a loop point (detail / current / total). `done` carries the stage's count as `detail`. */
  status: "start" | "update" | "done";
  /** What the stage is on (`rules`: the rule id; `facts`: `head src/a.ts`; `probe`: `src/api.ts:5 handler`). Repo-derived: sanitise before showing. */
  detail?: string;
  current?: number;
  total?: number;
}

export interface VerifyOptions {
  /**
   * Progress for the interactive UI. Observation only: no stage reads anything back from it, so the report is
   * byte-identical with and without it. Never called with timings or the clock.
   */
  onProgress?: (e: ProgressEvent) => void;
  /**
   * Cancels the run: child processes are killed (util/exec cancelScope), snapshot/coverage/probe temp dirs are
   * removed by their own `finally` blocks, and the call rejects with CancelledError. Checked at every stage boundary.
   */
  signal?: AbortSignal;
  repoRoot: string;
  target: InputSpec;
  /** Repo-relative config path (`--config`); default aicek.yml. */
  configPath?: string;
  failOn?: "blocker" | "high";
  approve?: string;
  approveHead?: boolean;
  /** false with --no-probe. Default true. */
  probe?: boolean;
  /** false with --no-tests: coverage is not measured and the probe is skipped. Default true. */
  tests?: boolean;
  /** Snapshot cache; default `$TMPDIR/aicek`. */
  cacheRoot?: string;
  /** false: facts and base coverage are computed fresh, the caches are neither read nor written (the `--verify` second run). Default true. */
  factsCache?: boolean;
  /** Override registry and stages (tests). Missing keys fall back to DEFAULT_STAGES. */
  stages?: Partial<Stages>;
}

export interface BuiltReport {
  report: Report;
  /** sha256 of report.json's bytes (canonical JSON + "\n"). */
  reportSha: string;
  config: LoadedConfig;
  /** Confirmed DUP-002 witness files (repo-relative path + text), written by `verify`. */
  witnesses: WitnessFile[];
}

export interface VerifyResult extends BuiltReport {
  outDir: string;               // absolute directory report.json was written to
  outDirRel: string;            // the same, repo-relative (for display)
  written: WrittenOutputs;
  /** Report hashes of both runs, with selfCheck. */
  selfCheck?: [string, string];
}

/** The bytes of report.json for a report. */
export function reportText(report: Report): string {
  return canonicalJson(report) + "\n";
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Files facts are extracted from: (source − exclude) ∪ tests, sorted. */
export function analysedFiles(config: AicekConfig, files: readonly string[]): string[] {
  const source = picomatch(config.source, { dot: true });
  const tests = picomatch(config.tests, { dot: true });
  const exclude = config.exclude.length > 0 ? picomatch(config.exclude, { dot: true }) : () => false;
  return sortBytes(files.filter((f) => (source(f) && !exclude(f)) || tests(f)));
}

/** A planned rule instance: which kind, the instance, and where in the config it comes from. */
export interface PlannedRule {
  kind: string;
  instance: RuleInstance<unknown>;
  source: string;               // "policies.canDispatch", "conventions.layers", "builtins.test_tampering"
}

const CONVENTION_KIND: Record<ConventionConfig["uses"], string> = {
  "ast-grep": KIND.astGrep,
  "dependency-cruiser": KIND.dependencyCruiser,
};

/**
 * Rule instances in config order: policies (CHG-002, DUP-001 each), conventions, then builtins
 * (TST-001, TST-006, TST-005, GATE-001). GATE-001 is planned in diff mode with `gateSev` even when the head config
 * switches it off, because only the base config may do that (gate.ts gateSeverity).
 */
export function planRules(config: AicekConfig, opts: { mode: ResolvedInput["mode"]; gateSev: Severity | null; gate: GateRuleConfig }): PlannedRule[] {
  const out: PlannedRule[] = [];
  for (const name of Object.keys(config.policies)) {
    const p = config.policies[name]!;
    const cfg: PolicyRuleConfig = { policy: name };
    out.push({ kind: KIND.delegation, instance: { id: "CHG-002", severity: policySeverity(p, "CHG-002"), config: cfg }, source: `policies.${name}` });
    out.push({ kind: KIND.conditionClone, instance: { id: "DUP-001", severity: policySeverity(p, "DUP-001"), config: cfg }, source: `policies.${name}` });
    out.push({ kind: KIND.drift, instance: { id: "DUP-002", severity: policySeverity(p, "DUP-002"), config: cfg }, source: `policies.${name}` });
  }
  for (const name of Object.keys(config.conventions)) {
    const c = config.conventions[name]!;
    const cfg: ConventionRuleConfig = { name, ...c };
    out.push({ kind: CONVENTION_KIND[c.uses], instance: { id: name, severity: c.severity, config: cfg }, source: `conventions.${name}` });
  }
  const tst = config.builtins.test_tampering;
  if (opts.mode === "diff" && tst !== false) {
    out.push({ kind: KIND.testTamper, instance: { id: TST_RULE, severity: tst, config: {} }, source: "builtins.test_tampering" });
  }
  const empty = config.builtins.empty_tests;
  if (opts.mode === "diff" && empty !== false) {
    out.push({ kind: KIND.emptyTest, instance: { id: EMPTY_TEST_RULE, severity: empty, config: {} }, source: "builtins.empty_tests" });
  }
  const dcov = config.builtins.diff_coverage;
  if (opts.mode === "diff" && dcov !== false) {
    out.push({ kind: KIND.diffCoverage, instance: { id: DIFF_COVERAGE_RULE, severity: dcov, config: {} }, source: "builtins.diff_coverage" });
  }
  if (opts.mode === "diff" && opts.gateSev !== null) {
    out.push({ kind: KIND.gate, instance: { id: GATE_RULE, severity: opts.gateSev, config: opts.gate }, source: "builtins.gate_integrity" });
  }
  return out;
}

/** "after 1 edit at src/orders/policy.ts:3: portal PASS, api FAIL, batch FAIL" */
export function probeRowMessage(p: ProbeResult): string {
  return `after 1 edit at ${p.canonicalSite}: ${p.columns.map((c) => `${c} ${p.oneEdit[c] ?? "-"}`).join(", ")}`;
}

/** Rules whose findings get the policy's one-edit probe row as evidence. */
export const PROBE_EVIDENCE_RULES: readonly string[] = ["CHG-002"];

/** Copies of the findings with the one-edit probe row appended where the finding's subject has a probe. */
export function attachProbeEvidence(findings: readonly Finding[], probes: readonly ProbeResult[]): Finding[] {
  const byPolicy = new Map(probes.map((p) => [p.policy, p]));
  return findings.map((f) => {
    const p = f.subject !== undefined && PROBE_EVIDENCE_RULES.includes(f.rule) ? byPolicy.get(f.subject) : undefined;
    return p ? { ...f, evidence: [...f.evidence, { kind: "probe", message: probeRowMessage(p) }] } : f;
  });
}

function dedupeNotChecked(items: readonly NotChecked[]): NotChecked[] {
  const m = new Map<string, NotChecked>();
  for (const n of items) m.set(`${n.site}\u0000${n.reason}`, { site: n.site, reason: n.reason });
  return [...m.values()].sort((a, b) => byteCompare(a.site, b.site) || byteCompare(a.reason, b.reason));
}

async function packageVersion(dir: string, name: string): Promise<string | null> {
  try {
    const pkg = JSON.parse(await readFile(join(dir, "node_modules", name, "package.json"), "utf8")) as { version?: unknown };
    return typeof pkg.version === "string" ? pkg.version : null;
  } catch {
    return null;
  }
}

/** aicek's own pinned dependency versions (exact pins; the lockfile is committed). */
async function ownPins(): Promise<Record<string, string>> {
  const pkg = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8")) as {
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
  };
  return { ...pkg.devDependencies, ...pkg.dependencies };
}

/** The coverage command's binary, when it is a package the repo installs (vitest, jest, c8 …). */
function coverageTool(config: AicekConfig): string | null {
  const cmd = config.metrics.coverage?.command;
  if (!cmd) return null;
  const bin = splitCommand(cmd)[0];
  return bin === undefined ? null : basename(bin);
}

// ---------------------------------------------------------------------------
// Pipeline
// ---------------------------------------------------------------------------

interface Side {
  dir: string;
  facts: Facts;
  checked: string[];
}

async function runRule(
  entry: RegistryEntry,
  planned: PlannedRule,
  config: AicekConfig,
  base: Facts,
  head: Side,
  baseDir: string | undefined,
  diff: ResolvedInput["diff"],
  coverage?: CoverageLines | null,
): Promise<Finding[]> {
  const parsed = entry.rule.configSchema.safeParse(planned.instance.config);
  if (!parsed.success) throw new ToolError(`${planned.source}: rule ${entry.rule.kind} rejected its config: ${parsed.error.issues[0]?.message ?? "invalid"}`);
  const ctx: RuleContext<unknown> = {
    rule: { ...planned.instance, config: parsed.data },
    config,
    base,
    head: head.facts,
    ...(baseDir !== undefined ? { baseDir } : {}),
    headDir: head.dir,
    diff,
    checked: head.checked,
    ...(coverage ? { coverage } : {}),
  };
  return entry.rule.check(ctx);
}

/** `aicek probe --site <file:line>`: replay one injection at head of the target and rerun the requirement tests. */
export async function replayProbe(opts: { repoRoot: string; target: InputSpec; configPath?: string; cacheRoot?: string; site: string }): Promise<ReplayOutput & { policy: string | null }> {
  const cfgPath = canonicalRepoPath(opts.configPath ?? CONFIG_PATH, "--config");
  const cacheOpt = opts.cacheRoot !== undefined ? { cacheRoot: opts.cacheRoot } : {};
  const input = await resolveInput(opts.repoRoot, opts.target, { ...cacheOpt, excludeDirs: await worktreeExcludes(opts.repoRoot, cfgPath) });
  const text = await readSnapshotFile(input.head, cfgPath);
  if (text === null) throw new ConfigError(`config file not found at ${input.head.commit ?? "the working tree"}`, cfgPath);
  const config = loadConfig(cfgPath, { content: text }).config;
  const facts = extractFactsCached(input.head.dir, analysedFiles(config, input.headFiles), { ref: input.head.ref, treeHash: input.head.treeHash }, opts.cacheRoot ?? defaultCacheRoot());
  const notChecked: NotChecked[] = [];
  for (const name of Object.keys(config.policies)) {
    if (!config.policies[name]!.experiment) continue;
    const ps = policySitesIn(config, facts, name);
    const sites: ProbeSite[] = ps.sites.map((s) => ({
      file: s.cond.loc.file, line: s.cond.loc.line, column: s.cond.loc.column, conditionId: s.cond.id,
      ...(s.handler !== undefined ? { inHandler: s.handler } : {}),
    }));
    if (!sites.some((s) => `${s.file}:${s.line}` === opts.site || `${s.file}:${s.line}:${s.column}` === opts.site)) continue;
    const out = await replaySite({ policyName: name, config, headSnapshot: input.head, headFacts: facts, sites, site: opts.site, ...cacheOpt });
    return { ...out, policy: name };
  }
  notChecked.push({ site: opts.site, reason: "not a decision site of any policy with an experiment" });
  return { row: null, failures: [], notChecked, policy: null };
}

/**
 * Working-tree mode snapshots the files on disk before the config is read from them, so the output
 * directory comes from the working-tree config (best effort; ".aicek" when it can't be read).
 */
async function worktreeExcludes(repoRoot: string, cfgPath: string): Promise<string[]> {
  try {
    return [outputDir(loadConfig(cfgPath, { content: await readFile(join(repoRoot, cfgPath), "utf8") }).config)];
  } catch {
    return [".aicek"];
  }
}

/** Steps 1–9: everything except writing the outputs. Deterministic for the same input. */
export function buildReport(opts: VerifyOptions): Promise<BuiltReport> {
  const live = { stage: "snapshot" as Stage };
  const emit = safeListener(opts.onProgress);
  const sink = emit ? (d: Detail): void => emit({ stage: live.stage, status: "update", ...d }) : undefined;
  return cancelScope(opts.signal, () => progressScope(sink, () => buildReportScoped(opts, live)));
}

/** A progress listener that cannot hurt the run: a throw is dropped (one note on stderr, never in the report). */
function safeListener(fn: VerifyOptions["onProgress"]): ((e: ProgressEvent) => void) | undefined {
  if (!fn) return undefined;
  let noted = false;
  return (e) => {
    try {
      fn(e);
    } catch (err) {
      if (!noted) {
        noted = true;
        process.stderr.write(`aicek: progress listener threw (ignored): ${err instanceof Error ? err.message : String(err)}\n`);
      }
    }
  };
}

/** Progress and cancellation hooks: observe and stop, never alter. */
function tracker(opts: VerifyOptions, live?: { stage: Stage }): (stage: Stage, status: ProgressEvent["status"], detail?: string, current?: number, total?: number) => void {
  const emit = safeListener(opts.onProgress);
  return (stage, status, detail, current, total) => {
    if (opts.signal?.aborted) throw new CancelledError();
    if (live && status === "start") live.stage = stage;
    emit?.({ stage, status, ...(detail !== undefined ? { detail } : {}), ...(current !== undefined ? { current } : {}), ...(total !== undefined ? { total } : {}) });
  };
}

async function buildReportScoped(opts: VerifyOptions, live: { stage: Stage }): Promise<BuiltReport> {
  const mark = tracker(opts, live);
  const stages: Stages = { ...DEFAULT_STAGES, ...opts.stages };
  const cfgPath = canonicalRepoPath(opts.configPath ?? CONFIG_PATH, "--config");
  const cacheOpt = opts.cacheRoot !== undefined ? { cacheRoot: opts.cacheRoot } : {};

  // 2. Snapshots first: the config is read from the head snapshot, never the working tree.
  mark("snapshot", "start");
  const input = await resolveInput(opts.repoRoot, opts.target, { ...cacheOpt, excludeDirs: await worktreeExcludes(opts.repoRoot, cfgPath) });
  const notChecked: NotChecked[] = [...input.skipped];

  // 1. Config at head (+ base for GATE-001).
  const headText = await readSnapshotFile(input.head, cfgPath);
  if (headText === null) throw new ConfigError(`config file not found at ${input.head.commit ?? "the working tree"}`, cfgPath);
  const loaded = loadConfig(cfgPath, { content: headText });
  const config = loaded.config;
  let baseText: string | null = null;
  let baseConfig: AicekConfig | null = null;
  if (input.base) {
    baseText = await readSnapshotFile(input.base, cfgPath);
    if (baseText !== null) {
      try {
        baseConfig = loadConfig(cfgPath, { content: baseText }).config;
      } catch (e) {
        if (!(e instanceof ConfigError)) throw e;   // an invalid base config is GATE-001's business
      }
    }
  }
  const approve = opts.approveHead ? loaded.hash : opts.approve;
  mark("snapshot", "done", `${input.headFiles.length} files`);

  // 3. Coverage per snapshot (sequential: both copies share the repo's node_modules).
  // Not measured (no metrics.coverage, or --no-tests): the command never runs and cov counts as 100 %.
  // A configured command that fails is different: it stays 0 % + COV-001 (score.md).
  const measured = opts.tests !== false && config.metrics.coverage !== undefined;
  mark("coverage", "start");
  const noCoverage: CoverageResult = { lcovPath: null, lcovHash: null, lcov: null, notes: [] };
  const covHead = measured ? await withDetailPrefix("head", () => runCoverage(input.head, config, { side: "head", ...cacheOpt })) : noCoverage;
  const covBase: CoverageResult | null = input.base ? (measured ? await withDetailPrefix("base", () => runCoverage(input.base!, config, { side: "base", cache: opts.factsCache !== false, ...cacheOpt })) : noCoverage) : null;

  mark("coverage", "done", measured ? (input.base ? "head + base" : "head") : "not measured");

  // 4. Facts.
  mark("facts", "start");
  const factsMode = opts.factsCache === false ? "off" : "use";
  const factsRoot = opts.cacheRoot ?? defaultCacheRoot();
  const headFacts = withDetailPrefix("head", () => extractFactsCached(input.head.dir, analysedFiles(config, input.headFiles), { ref: input.head.ref, treeHash: input.head.treeHash }, factsRoot, factsMode));
  const baseFacts = input.base
    ? withDetailPrefix("base", () => extractFactsCached(input.base!.dir, analysedFiles(config, input.baseFiles ?? []), { ref: input.base!.ref, treeHash: input.base!.treeHash }, factsRoot, factsMode))
    : emptyFacts();

  mark("facts", "done", `${headFacts.files.length} files`);

  // 5. Checked sets. Base's is used only when state rules run on base for only_new.
  const head: Side = {
    dir: input.head.dir,
    facts: headFacts,
    checked: checkedSet({ diff: input.diff, imports: headFacts.imports, baseImports: baseFacts.imports, config, files: input.headFiles }),
  };
  const baseSide: Side | null = input.base
    ? {
        dir: input.base.dir,
        facts: baseFacts,
        checked: checkedSet({ diff: input.diff, imports: baseFacts.imports, config, files: input.baseFiles ?? [] }),
      }
    : null;

  // 6. Rules in config order.
  const gateSev = gateSeverity({ exists: baseText !== null, config: baseConfig }, config);
  const gateCfg: GateRuleConfig = {
    configPath: cfgPath,
    ...(approve !== undefined ? { approve } : {}),
    baseConfigText: baseText,
    headConfigText: headText,
  };
  const deps: Record<string, string> = {};
  const findings: Finding[] = [];
  const baseFindings: Finding[] = [];
  mark("rules", "start");
  const plannedRules = planRules(config, { mode: input.mode, gateSev, gate: gateCfg });
  let ruleNo = 0;
  for (const planned of plannedRules) {
    mark("rules", "update", planned.instance.id, ++ruleNo, plannedRules.length);
    const entry = stages.registry.get(planned.kind);
    if (!entry) {
      notChecked.push({ site: planned.source, reason: `${planned.instance.id} (${planned.kind}) ${PENDING_REASON}` });
      continue;
    }
    try {
      findings.push(...(await withDetailPrefix(planned.instance.id, () => runRule(entry, planned, config, baseFacts, head, input.base?.dir, input.diff, covHead.lcov), { counts: false })));
    } catch (e) {
      // A rule that can't run on this input is declared, not guessed: no findings, verdict unaffected.
      if (!(e instanceof NotCheckedError)) throw e;
      notChecked.push({ site: planned.source, reason: e.message });
      continue;
    }
    if (entry.scope === "state" && baseSide) {
      // The same rule on base alone, for only_new: base plays both sides, so nothing in it is "changed".
      try {
        baseFindings.push(...(await withDetailPrefix(`${planned.instance.id} base`, () => runRule(entry, planned, config, baseFacts, baseSide, baseSide.dir, []), { counts: false })));
      } catch (e) {
        if (!(e instanceof NotCheckedError)) throw e;
        notChecked.push({ site: planned.source, reason: `at base: ${e.message}` });
      }
    }
    Object.assign(deps, entry.deps);
  }

  // Policy stage: notChecked at head and the score's dup/sites.
  const hasPolicies = Object.keys(config.policies).length > 0;
  let dupSites: ReadonlyMap<string, number> = new Map();
  let dupSitesBase: ReadonlyMap<string, number> = new Map();
  let dupPolicies: ReadonlyMap<string, string> = new Map();
  if (stages.policy) {
    notChecked.push(...stages.policy.notChecked(config, headFacts, input.head.dir));
    dupSites = stages.policy.dupSites(config, headFacts, input.head.dir);
    dupPolicies = stages.policy.dupPolicies?.(config, headFacts, input.head.dir) ?? new Map();
    if (input.base) dupSitesBase = stages.policy.dupSites(config, baseFacts, input.base.dir);
  } else if (hasPolicies) {
    notChecked.push({ site: "policies", reason: `policy sites for the score (dup, sites) ${PENDING_REASON}` });
  }

  mark("rules", "done", `${plannedRules.length} rules`);

  // 7. Probe (CHG-003), after the static rules so it can tell which FAILs they explain.
  let probes: ProbeResult[] = [];
  let staticFindings = findings;
  const experiments = Object.keys(config.policies).filter((n) => config.policies[n]!.experiment);
  if (experiments.length > 0) {
    if (opts.tests === false) {
      for (const n of experiments) notChecked.push({ site: `policies.${n}.experiment`, reason: "CHG-003 skipped (--no-tests)" });
    } else if (opts.probe === false) {
      for (const n of experiments) notChecked.push({ site: `policies.${n}.experiment`, reason: "CHG-003 skipped (--no-probe)" });
    } else if (!stages.probe) {
      for (const n of experiments) notChecked.push({ site: `policies.${n}.experiment`, reason: `CHG-003 ${PENDING_REASON}` });
    } else {
      mark("probe", "start");
      const out = await stages.probe({
        config,
        head: headFacts,
        headSnapshot: input.head,
        checked: head.checked,
        findings: [...findings].sort((a, b) => byteCompare(a.file, b.file) || a.line - b.line || byteCompare(a.rule, b.rule)),
        ...cacheOpt,
      });
      probes = [...out.probes].sort((a, b) => byteCompare(a.policy, b.policy));
      staticFindings = [...attachProbeEvidence(findings, probes), ...out.findings];
      notChecked.push(...out.notChecked);
      Object.assign(deps, out.deps);
      mark("probe", "done", `${probes.length} ${probes.length === 1 ? "policy" : "policies"}`);
    }
  }

  // 7b. DUP-002 witnesses: run the generated counterexample tests (skipped with --no-tests).
  let witnesses: WitnessFile[] = [];
  if (stages.witness) {
    mark("witness", "start");
    const w = await stages.witness({
      config,
      head: headFacts,
      headSnapshot: input.head,
      findings: staticFindings,
      outDir: outputDir(config),
      tests: opts.tests !== false,
      ...cacheOpt,
    });
    staticFindings = w.findings;
    witnesses = w.files;
    notChecked.push(...w.notChecked);
    if (w.ran) {
      const pv = await packageVersion(input.head.dir, "vitest");
      if (pv) deps["vitest"] = pv;
    }
    mark("witness", "done", `${witnesses.length} ${witnesses.length === 1 ? "witness" : "witnesses"}`);
  }

  // 8. Score.
  mark("score", "start");
  const detail = scoreDetail({
    baseFns: baseFacts.functions,
    headFns: headFacts.functions,
    diff: input.diff,
    mode: input.mode,
    coverageBase: covBase?.lcov ?? null,
    coverageHead: covHead.lcov,
    dupSites,
    dupSitesBase,
    dupPolicies,
    formula: config.metrics.score.formula,
    coverageMeasured: measured,
  });
  const allFindings = [...staticFindings, ...scoreFindings(detail.head, scoreFindingOptions(config, covHead.notes))];
  if (input.base) baseFindings.push(...scoreFindings(detail.base, scoreFindingOptions(config, covBase?.notes ?? [])));

  // Analysers that ran: the fact extractor always; the repo's coverage tool when it is installed there.
  const pins = await ownPins();
  if (pins["ts-morph"]) deps["ts-morph"] = pins["ts-morph"];
  deps["typescript"] = ts.version;
  const covTool = measured ? coverageTool(config) : null;
  if (covTool) {
    const v = await packageVersion(input.head.dir, covTool);
    if (v) deps[covTool] = v;
  }

  mark("score", "done", `${allFindings.length} ${allFindings.length === 1 ? "finding" : "findings"}`);

  // 9. Verdict.
  const approved = approvedHash(approve, loaded.hash);
  const partial: PartialReport = {
    tool: { name: "aicek", version: TOOL_VERSION, deps: Object.fromEntries(Object.entries(deps).sort(([a], [b]) => byteCompare(a, b))) },
    config: { path: cfgPath, hash: loaded.hash, ...(approved !== undefined ? { approved } : {}) },
    input: reportInput(input),
    coverage: { ...(covBase ? { base: { lcovHash: covBase.lcovHash } } : {}), head: { lcovHash: covHead.lcovHash } },
    score: detail.score,
    findings: allFindings,
    probes,
    notChecked: dedupeNotChecked(notChecked),
  };
  const report = finalizeReport(partial, {
    gate: gateFromConfig(config, opts.failOn),
    ...(input.mode === "diff" ? { baseFindings } : {}),
  });
  return { report, reportSha: sha256Hex(reportText(report)), config: loaded, witnesses };
}

/** Output directory from the config, repo-relative and canonical. */
export function outputDir(config: AicekConfig): string {
  return canonicalRepoPath(config.output.dir, "output.dir");
}

/**
 * The whole verify: build the report (twice with `selfCheck`, comparing report hashes), then write
 * report.json and SARIF. A hash mismatch between the two runs is a ToolError (exit 2) and writes nothing.
 */
export async function verify(opts: VerifyOptions & { selfCheck?: boolean; formats?: readonly string[] }): Promise<VerifyResult> {
  const first = await buildReport(opts);
  let selfCheck: [string, string] | undefined;
  if (opts.selfCheck) {
    const second = await buildReport({ ...opts, factsCache: false });
    selfCheck = [first.reportSha, second.reportSha];
    if (second.reportSha !== first.reportSha) {
      throw new ToolError(`--verify: report hash differs between two runs (${first.reportSha} vs ${second.reportSha}); verify is not deterministic here`);
    }
  }
  const mark = tracker(opts);
  mark("write", "start");
  const outDirRel = outputDir(first.config.config);
  const outDir = join(opts.repoRoot, outDirRel);
  const out = first.config.config.output;
  const written = writeOutputs(outDir, first.report, opts.formats ?? out.formats, {
    sarif: { minSeverity: out.sarif.min_severity },
    markdown: { maxFindings: out.markdown.max_findings, maxEvidenceBlocks: out.markdown.max_evidence_blocks, ownerTable: out.markdown.owner_table, notChecked: out.markdown.not_checked },
  });
  await writeWitnessFiles(opts.repoRoot, outDirRel, out.witness ? first.witnesses : []);
  if (written.reportSha !== first.reportSha) throw new ToolError("report.json hash differs from the built report");
  mark("write", "done");
  return { ...first, outDir, outDirRel, written, ...(selfCheck ? { selfCheck } : {}) };
}
