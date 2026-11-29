/**
 * What the interactive Rules panel shows: a flat list built from `proposals.json` by `reconfig/ui-model.ts`.
 * Types only, so the TUI can use them without importing reconfig/ (dependency-cruiser: tui-no-llm-modules).
 */
export interface RuleItem {
  /** `policy:<name>`, `convention:<key>`, `experiment:<policy>`, `near-miss:<hex>`; empty for a rejected draft (not actionable). */
  id: string;
  kind: "proposal" | "near-miss" | "dismissed" | "stale" | "rejected";
  /** 0..1, proposals only. */
  confidence?: number;
  /** `3/4` support of opportunities, or "drafted by LLM". */
  basis?: string;
  summary: string;
  evidence: { loc: string; note?: string }[];
  /** Dismissed / stale: the stored reason. */
  reason?: string;
  /** The config entry as YAML, shown when expanded. */
  yaml?: string;
}

export interface RulesModel {
  items: RuleItem[];
  /** Repo-relative folder of the written files (`.aicek/reconfig`). */
  outDir: string;
}

/** A loop point of reconfig mining or drafting (one line in the Rules panel). */
export interface RulesProgress {
  detail?: string;
  current?: number;
  total?: number;
}

/** The result of one Rules action; `model` is the refreshed list (absent when the action failed before mining). */
export interface RulesResult {
  ok: boolean;
  message: string;
  model?: RulesModel;
}

export interface RulesRun {
  onProgress: (p: RulesProgress) => void;
}

/** `aicek reconfig` as the Rules panel uses it. Mining is deterministic and LLM-free; only `draft` calls the network. */
export interface RulesDeps {
  /** True when the LLM key that `reconfig --draft` needs is in the environment. */
  canDraft: boolean;
  /** Shown when drafting is unavailable. */
  draftHint: string;
  /** Mines the working tree (writes `.aicek/reconfig/`, nothing else). */
  mine(run: RulesRun): Promise<RulesModel>;
  /** `reconfig --accept <id>`, then mines again. */
  accept(id: string, run: RulesRun): Promise<RulesResult>;
  /** `reconfig --dismiss <id> --reason <reason>`, then mines again. */
  dismiss(id: string, reason: string, run: RulesRun): Promise<RulesResult>;
  /** `reconfig --draft <prose>` (LLM, network), then lists again. */
  draft(prose: string, run: RulesRun): Promise<RulesResult>;
}
