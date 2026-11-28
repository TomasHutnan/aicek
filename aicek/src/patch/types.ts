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
