/**
 * `aicek reconfig`: propose rules (deterministic mining + optional LLM drafting), write the proposals under
 * `<output.dir>/reconfig/`, and with --accept write chosen ones into the repo's aicek.yml.
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { canonicalRepoPath } from "../config/protected.js";
import { loadConfig } from "../config/load.js";
import { ConfigError } from "../errors.js";
import { analysedFiles, outputDir } from "../engine.js";
import { extractFacts } from "../facts/index.js";
import { writeCanonical } from "../report/canonical.js";
import { readSnapshotFile, resolveInput, type InputSpec } from "../source/index.js";
import { draftRule, type LlmClient } from "./draft.js";
import { mine } from "./mine.js";
import { applyProposals } from "./render.js";
import type { NotProposed, Proposal, ProposalsFile } from "./types.js";

export { renderProposals } from "./render.js";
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
  /** Proposal ids to write into aicek.yml. */
  accept?: readonly string[];
  acceptAll?: boolean;
}

export interface ReconfigResult {
  file: ProposalsFile;
  outDirRel: string;
  rejectedDrafts: NotProposed[];
  /** Ids written into the config (--accept). */
  accepted: string[];
  unknownIds: string[];
}

export async function reconfig(opts: ReconfigOptions): Promise<ReconfigResult> {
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
    const taken = p.kind === "policy" ? p.name in loaded.config.policies : p.name in loaded.config.conventions;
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

  const file: ProposalsFile = {
    version: 1,
    input: { mode: input.mode as "tree" | "at", ref: input.head.commit ?? "WORKTREE", treeHash: input.head.treeHash },
    proposals,
    notProposed: [...notProposed, ...rejectedDrafts],
  };
  writeOutputs(outDir, file, configText);

  const result: ReconfigResult = { file, outDirRel: outRel, rejectedDrafts, accepted: [], unknownIds: [] };
  const wanted = opts.acceptAll ? proposals.map((p) => p.id) : [...(opts.accept ?? [])];
  result.unknownIds = wanted.filter((id) => !proposals.some((p) => p.id === id));
  const chosen = proposals.filter((p) => wanted.includes(p.id));
  if (chosen.length > 0 && result.unknownIds.length === 0) {
    acceptInto(opts.repoRoot, cfgPath, chosen);
    result.accepted = chosen.map((p) => p.id);
  }
  return result;
}

function outDirOf(repoRoot: string, cfgPath: string): string {
  try {
    return outputDir(loadConfig(cfgPath, { content: readFileSync(join(repoRoot, cfgPath), "utf8") }).config);
  } catch {
    return ".aicek";
  }
}

function readPreviousDrafts(path: string): Proposal[] {
  try {
    const f = JSON.parse(readFileSync(path, "utf8")) as ProposalsFile;
    return f.proposals.filter((p) => p.source === "drafted");
  } catch {
    return [];
  }
}

function writeOutputs(outDir: string, file: ProposalsFile, configText: string): void {
  rmSync(join(outDir, "rules"), { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });
  writeCanonical(join(outDir, PROPOSALS_JSON), file);
  writeFileSync(join(outDir, PROPOSED_YML), applyProposals(configText, file.proposals, { comments: true }));
  for (const p of file.proposals) {
    for (const rf of p.ruleFiles) {
      const dest = join(outDir, rf.path);
      mkdirSync(dirname(dest), { recursive: true });
      writeFileSync(dest, rf.content);
    }
  }
}

/** Writes the entries and their rule files into the working tree. A normal file change: GATE-001 holds it for review. */
function acceptInto(repoRoot: string, cfgPath: string, chosen: readonly Proposal[]): void {
  const abs = join(repoRoot, cfgPath);
  const next = applyProposals(readFileSync(abs, "utf8"), chosen, { comments: false });
  loadConfig(cfgPath, { content: next });   // must still be a valid config before anything is written
  for (const p of chosen) {
    for (const rf of p.ruleFiles) {
      const dest = join(repoRoot, canonicalRepoPath(rf.path, "rule file"));
      if (existsSync(dest) && readFileSync(dest, "utf8") !== rf.content) throw new ConfigError(`${rf.path} already exists with other content; not overwritten`);
    }
  }
  for (const p of chosen) {
    for (const rf of p.ruleFiles) {
      const dest = join(repoRoot, rf.path);
      mkdirSync(dirname(dest), { recursive: true });
      writeFileSync(dest, rf.content);
    }
  }
  writeFileSync(abs, next);
}
