/**
 * `aicek reconfig`: propose rules (deterministic mining + optional LLM drafting), write the proposals under
 * `<output.dir>/reconfig/`, and with --accept write chosen ones into the repo's aicek.yml.
 */
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, sep } from "node:path";
import { canonicalRepoPath } from "../config/protected.js";
import { loadConfig } from "../config/load.js";
import { ConfigError } from "../errors.js";
import { analysedFiles, outputDir } from "../engine.js";
import { extractFacts } from "../facts/index.js";
import { writeCanonical } from "../report/canonical.js";
import { readSnapshotFile, resolveInput, type InputSpec } from "../source/index.js";
import { draftRule, type LlmClient } from "./draft.js";
import { draftExperiment } from "./experiment.js";
import { mine } from "./mine.js";
import { byteCompare } from "../util/sort.js";
import { applyDismissals, applyProposals } from "./render.js";
import type { NotProposed, Proposal, ProposalsFile } from "./types.js";

export { renderProposals } from "./render.js";
export { rulesModel } from "./ui-model.js";
export { perunClient, type LlmClient } from "./draft.js";
export type { Proposal, ProposalsFile } from "./types.js";

export const RECONFIG_DIR = "reconfig";
export const PROPOSALS_JSON = "proposals.json";
export const PROPOSED_YML = "proposed-aicek.yml";

export interface ReconfigOptions {
  repoRoot: string;
  target: Extract<InputSpec, { mode: "tree" | "at" }>;
  configPath?: string;
  cacheRoot?: string;
  /** Prose rules to draft; needs `client`. */
  drafts?: readonly string[];
  client?: LlmClient;
  /** Experiment drafts: policy name + prose of the next requirement; needs `client`. */
  experimentDrafts?: readonly { policy: string; prose: string }[];
  /** Per-run time limit of the requirement tests in an experiment draft. */
  timeoutMs?: number;
  /** Proposal ids to write into aicek.yml. */
  accept?: readonly string[];
  acceptAll?: boolean;
  /** Proposal / near-miss ids to dismiss into aicek.yml (reconfig.dismissed); needs `reason`. */
  dismiss?: readonly string[];
  reason?: string;
}

export interface ReconfigResult {
  file: ProposalsFile;
  outDirRel: string;
  rejectedDrafts: NotProposed[];
  /** Ids written into the config (--accept). */
  accepted: string[];
  unknownIds: string[];
  /** Ids written into reconfig.dismissed (--dismiss). */
  dismissedNow: string[];
  /** --dismiss ids that were already dismissed (no-op). */
  alreadyDismissed: string[];
  unknownDismissIds: string[];
}

export async function reconfig(opts: ReconfigOptions): Promise<ReconfigResult> {
  if ((opts.dismiss?.length ?? 0) > 0) {
    if (opts.reason === undefined || opts.reason.trim() === "") throw new ConfigError("--dismiss needs a non-empty --reason");
    const both = opts.acceptAll ? opts.dismiss! : opts.dismiss!.filter((id) => opts.accept?.includes(id));
    if (both.length > 0) throw new ConfigError(`cannot both accept and dismiss ${both.join(", ")}`);
  }
  const cfgPath = canonicalRepoPath(opts.configPath ?? "aicek.yml", "--config");
  const outRel = outDirOf(opts.repoRoot, cfgPath);
  const cacheOpt = opts.cacheRoot !== undefined ? { cacheRoot: opts.cacheRoot } : {};
  const input = await resolveInput(opts.repoRoot, opts.target, { ...cacheOpt, excludeDirs: [outRel] });
  const configText = await readSnapshotFile(input.head, cfgPath);
  if (configText === null) throw new ConfigError(`config file not found at ${input.head.commit ?? "the working tree"}`, cfgPath);
  const loaded = loadConfig(cfgPath, { content: configText });
  const facts = extractFacts(input.head.dir, analysedFiles(loaded.config, input.headFiles), { ref: input.head.ref, treeHash: input.head.treeHash });

  const mined = mine({ facts, config: loaded.config, dir: input.head.dir });
  const proposals: Proposal[] = [...mined.proposals];
  const notProposed = [...mined.notProposed];

  // Drafts from earlier runs stay until accepted or deleted; mined ones are always recomputed.
  const outDir = join(opts.repoRoot, outRel, RECONFIG_DIR);
  for (const p of readPreviousDrafts(join(outDir, PROPOSALS_JSON))) {
    const taken =
      p.kind === "policy" ? p.name in loaded.config.policies : p.kind === "experiment" ? loaded.config.policies[p.name] === undefined || loaded.config.policies[p.name]!.experiment !== undefined : p.name in loaded.config.conventions;
    if (!taken && !proposals.some((q) => q.id === p.id)) proposals.push(p);
  }
  const rejectedDrafts: NotProposed[] = [];
  for (const prose of opts.drafts ?? []) {
    if (!opts.client) throw new ConfigError("--draft needs an LLM client");
    const r = await draftRule(prose, { facts, loaded, configText, dir: input.head.dir }, opts.client);
    if (!r.ok) rejectedDrafts.push({ site: `draft: ${prose}`, reason: r.reason });
    else if (proposals.some((q) => q.id === r.proposal.id)) rejectedDrafts.push({ site: `draft: ${prose}`, reason: `${r.proposal.id} is already proposed` });
    else proposals.push(r.proposal);
  }
  for (const { policy, prose } of opts.experimentDrafts ?? []) {
    const site = `draft-experiment: ${policy}: ${prose}`;
    if (!opts.client) throw new ConfigError("--draft-experiment needs an LLM client");
    const ectx = { facts, loaded, configText, dir: input.head.dir, snapshot: input.head, ...(opts.cacheRoot !== undefined ? { cacheRoot: opts.cacheRoot } : {}), ...(opts.timeoutMs !== undefined ? { timeoutMs: opts.timeoutMs } : {}) };
    const r = await draftExperiment(policy, prose, ectx, opts.client);
    if (!r.ok) rejectedDrafts.push({ site, reason: r.reason });
    else {
      const at = proposals.findIndex((q) => q.id === r.proposal.id);
      if (at >= 0) proposals[at] = r.proposal;      // a newer draft replaces the stored one
      else proposals.push(r.proposal);
    }
  }

  // Dismissals: everything this run found, before filtering, is what an id may refer to.
  const allNotProposed = [...notProposed, ...rejectedDrafts];
  const known = new Set([...proposals.map((p) => p.id), ...allNotProposed.flatMap((n) => (n.id !== undefined ? [n.id] : []))]);
  const dismissedCfg = new Map((loaded.config.reconfig?.dismissed ?? []).map((d) => [d.id, d.reason] as const));
  const result: ReconfigResult = { file: undefined as unknown as ProposalsFile, outDirRel: outRel, rejectedDrafts, accepted: [], unknownIds: [], dismissedNow: [], alreadyDismissed: [], unknownDismissIds: [] };
  if (opts.dismiss && opts.dismiss.length > 0) {
    const ids = [...new Set(opts.dismiss)];
    result.unknownDismissIds = ids.filter((id) => !known.has(id) && !dismissedCfg.has(id));
    if (result.unknownDismissIds.length === 0) {
      const onDisk = dismissedOnDisk(opts.repoRoot, cfgPath);
      result.alreadyDismissed = ids.filter((id) => dismissedCfg.has(id) || onDisk.has(id)).sort(byteCompare);
      const fresh = ids.filter((id) => !result.alreadyDismissed.includes(id)).sort(byteCompare);
      if (fresh.length > 0) {
        dismissInto(opts.repoRoot, cfgPath, fresh.map((id) => ({ id, reason: opts.reason!.trim() })));
        result.dismissedNow = fresh;
        for (const id of fresh) dismissedCfg.set(id, opts.reason!.trim());
      }
    }
  }
  const muted = (id: string): boolean => dismissedCfg.has(id);
  const kept = proposals.filter((p) => !muted(p.id));
  const file: ProposalsFile = {
    version: 1,
    input: { mode: input.mode as "tree" | "at", ref: input.head.commit ?? "WORKTREE", treeHash: input.head.treeHash },
    proposals: kept,
    notProposed: allNotProposed.filter((n) => n.id === undefined || !muted(n.id)),
    dismissed: [...dismissedCfg].map(([id, reason]) => ({ id, reason, present: known.has(id) })).sort((a, b) => byteCompare(a.id, b.id)),
  };
  result.file = file;
  writeOutputs(outDir, file, configText);

  const wanted = opts.acceptAll ? kept.map((p) => p.id) : [...(opts.accept ?? [])];
  result.unknownIds = wanted.filter((id) => !kept.some((p) => p.id === id));
  const chosen = kept.filter((p) => wanted.includes(p.id));
  if (chosen.length > 0 && result.unknownIds.length === 0) {
    acceptInto(opts.repoRoot, cfgPath, chosen);
    result.accepted = chosen.map((p) => p.id);
  }
  return result;
}

function dismissedOnDisk(repoRoot: string, cfgPath: string): Set<string> {
  try {
    return new Set((loadConfig(cfgPath, { content: readFileSync(join(repoRoot, cfgPath), "utf8") }).config.reconfig?.dismissed ?? []).map((d) => d.id));
  } catch {
    return new Set();
  }
}

/** Appends the entries to `reconfig.dismissed` of the working-tree config (comments kept, list sorted by id). */
function dismissInto(repoRoot: string, cfgPath: string, entries: readonly { id: string; reason: string }[]): void {
  const realRoot = realpathSync(repoRoot);
  const abs = safeTarget(realRoot, cfgPath);
  const next = applyDismissals(readFileSync(abs, "utf8"), entries);
  loadConfig(cfgPath, { content: next });   // must still be a valid config before anything is written
  writeFileSync(abs, next);
}

function outDirOf(repoRoot: string, cfgPath: string): string {
  try {
    return outputDir(loadConfig(cfgPath, { content: readFileSync(join(repoRoot, cfgPath), "utf8") }).config);
  } catch {
    return ".aicek";
  }
}

/** A rule file path must be repo-relative, canonical and under `rules/`; anything else throws. */
export function safeRulePath(p: string): string {
  const c = canonicalRepoPath(p, "rule file");
  if (!c.startsWith("rules/") || c.includes("\\") || c.includes("\0")) throw new ConfigError(`rule file ${JSON.stringify(p)} must be under rules/`);
  return c;
}

/** A stored or accepted test file path: repo-relative, canonical, `.req.ts`. */
export function safeTestPath(p: string): string {
  const c = canonicalRepoPath(p, "test file");
  if (c !== p || !c.endsWith(".req.ts") || c.includes("\\") || c.includes("\0")) throw new ConfigError(`test file ${JSON.stringify(p)} must be a canonical repo-relative .req.ts path`);
  return c;
}

function validRuleFiles(p: Proposal): boolean {
  try {
    p.ruleFiles.forEach((rf) => safeRulePath(rf.path));
    if (p.kind === "experiment") safeTestPath(p.testFile?.path ?? "");
    else if (p.testFile !== undefined) return false;
    return true;
  } catch {
    return false;
  }
}

function readPreviousDrafts(path: string): Proposal[] {
  try {
    const f = JSON.parse(readFileSync(path, "utf8")) as ProposalsFile;
    return f.proposals.filter((p) => p.source === "drafted" && Array.isArray(p.ruleFiles) && validRuleFiles(p));
  } catch {
    return [];
  }
}

function writeOutputs(outDir: string, file: ProposalsFile, configText: string): void {
  rmSync(join(outDir, "rules"), { recursive: true, force: true });
  rmSync(join(outDir, "files"), { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });
  writeCanonical(join(outDir, PROPOSALS_JSON), file);
  writeFileSync(join(outDir, PROPOSED_YML), applyProposals(configText, file.proposals, { comments: true }));
  for (const p of file.proposals) {
    for (const rf of p.ruleFiles) {
      const dest = join(outDir, safeRulePath(rf.path));
      mkdirSync(dirname(dest), { recursive: true });
      writeFileSync(dest, rf.content);
    }
    if (p.testFile) {
      const dest = join(outDir, "files", safeTestPath(p.testFile.path));
      mkdirSync(dirname(dest), { recursive: true });
      writeFileSync(dest, p.testFile.content);
    }
  }
}

/** Resolves `rel` under the real repo root; every existing parent must stay inside and no link may be written through. */
function safeTarget(realRoot: string, rel: string): string {
  const parts = rel.split("/");
  let cur = realRoot;
  for (let i = 0; i < parts.length; i++) {
    cur = join(cur, parts[i]!);
    let st;
    try {
      st = lstatSync(cur);
    } catch {
      continue;                                   // does not exist yet: created below
    }
    if (st.isSymbolicLink()) throw new ConfigError(`${rel}: ${parts.slice(0, i + 1).join("/")} is a symlink; not written`);
    const real = realpathSync(cur);
    if (real !== realRoot && !real.startsWith(realRoot + sep)) throw new ConfigError(`${rel}: resolves outside the repo; not written`);
  }
  return cur;
}

/** Writes the entries and their rule files into the working tree. A normal file change: GATE-001 holds it for review. */
function acceptInto(repoRoot: string, cfgPath: string, chosen: readonly Proposal[]): void {
  const realRoot = realpathSync(repoRoot);
  const abs = safeTarget(realRoot, cfgPath);
  const next = applyProposals(readFileSync(abs, "utf8"), chosen, { comments: false });
  loadConfig(cfgPath, { content: next });   // must still be a valid config before anything is written
  const writes: { dest: string; content: string }[] = [];
  for (const p of chosen) {
    for (const rf of p.ruleFiles) {
      const dest = safeTarget(realRoot, safeRulePath(rf.path));
      if (existsSync(dest) && readFileSync(dest, "utf8") !== rf.content) throw new ConfigError(`${rf.path} already exists with other content; not overwritten`);
      writes.push({ dest, content: rf.content });
    }
  }
  for (const p of chosen) {
    if (!p.testFile) continue;
    const dest = safeTarget(realRoot, safeTestPath(p.testFile.path));
    if (existsSync(dest)) throw new ConfigError(`${p.testFile.path} already exists; not overwritten`);
    writes.push({ dest, content: p.testFile.content });
  }
  for (const w of writes) {
    mkdirSync(dirname(w.dest), { recursive: true });
    writeFileSync(w.dest, w.content);
  }
  writeFileSync(abs, next);
}
