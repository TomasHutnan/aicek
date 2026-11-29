import type { Finding } from "../types.js";

export type AgentName = "claude" | "opencode" | "none";

/** What an agent gets for one finding (cli.md#patch). */
export interface AgentTask {
  number: number;                 // finding number in the report this pass started from
  finding: Finding;
  protectedPatterns: string[];    // files and globs the agent must not touch, sorted
  prompt: string;
}

export interface AgentOutcome {
  ok: boolean;
  detail?: string;
}

/** Runs one task in `repoRoot` (changes files in place). Injected in tests so no LLM is ever called. */
export type AgentRunner = (agent: "claude" | "opencode", task: AgentTask, repoRoot: string) => Promise<AgentOutcome>;

export type PatchMethod = "edits" | "claude" | "opencode";
export type PatchStatus = "committed" | "rejected" | "skipped";

export interface PatchLogFinding {
  fingerprint: string;
  rule: string;
  file: string;
  line: number;
  method: PatchMethod | null;     // null when nothing was tried
  status: PatchStatus;
  commit?: string;                // sha, when committed
  reason?: string;                // when rejected or skipped
}

export interface PatchLogIteration {
  n: number;
  findings: PatchLogFinding[];
  after?: { verdict: "PASS" | "FAIL"; score: number; remaining: string[] };   // selected fingerprints still reported
}

export interface PatchLog {
  agent: AgentName;
  selected: { fingerprint: string; rule: string; file: string }[];
  iterations: PatchLogIteration[];
  result?: { verdict: "PASS" | "FAIL"; scoreBefore: number; scoreAfter: number; resolved: string[]; remaining: string[] };
}

/** What the terminal shows for one finding of one pass; `plain` is the stable plain-mode text, the rest feeds the pretty view. */
export interface PatchEntry {
  iter: number;
  n: number;
  rule: string;
  file: string;
  line: number;
  symbol?: string;
  fp: string;                     // 8 hex
  /** fixed: committed; skip / reject: not applied; edits / task: dry run. */
  action: "fixed" | "skip" | "reject" | "edits" | "task";
  method?: PatchMethod;
  commit?: string;                // full sha
  message?: string;               // the commit message
  reason?: string;                // full reason (skip / reject)
  plainReason?: string;           // short reason of the plain line
  edits?: { file: string; line: number; column: number; endLine: number; endColumn: number; replacement: string }[];
  diff?: { file: string; diff: { kind: "hunk" | "ctx" | "add" | "del"; text: string }[] }[];
  agent?: string;
  prompt?: string;
  /** No plain line (an already-applied fix prints nothing in plain mode). */
  quiet?: boolean;
}

export interface PatchRerun {
  iter: number;
  verdict: "PASS" | "FAIL";
  score: number;
  remaining: number;              // selected findings still reported
  selected: number;
}

export interface PatchView {
  dryRun: boolean;
  nothingSelected: boolean;
  entries: PatchEntry[];
  reruns: PatchRerun[];
  /** The verdict of the last report (the stored one when nothing was rerun). */
  verdict: "PASS" | "FAIL";
  scoreBefore: number;
  scoreAfter: number;
  /** The command that applies a dry run for real. */
  applyCommand?: string;
}
