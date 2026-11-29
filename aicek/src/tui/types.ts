/**
 * What the interactive view needs from the rest of aicek. cli.ts builds these from the engine and the patch
 * module and passes them in, so src/tui/ imports neither (dependency-cruiser: tui-no-llm-modules).
 */
import type { Report } from "../types.js";
import type { RulesDeps } from "../ui/rules-model.js";

export type { RuleItem, RulesDeps, RulesModel, RulesProgress, RulesResult } from "../ui/rules-model.js";

/** Stage names as the engine reports them (engine.ts STAGES). */
export type StageName = "snapshot" | "coverage" | "facts" | "rules" | "probe" | "witness" | "score" | "write";
export interface Progress {
  stage: StageName;
  /** start / done change the stage; update reports a loop point inside the running stage. */
  status: "start" | "update" | "done";
  /** Repo-derived text (file paths, rule ids, commands): the UI sanitises it. On `done`, the stage's count ("412 files"). */
  detail?: string;
  current?: number;
  total?: number;
}

export interface Outcome {
  report: Report;
  /** sha256 of the written report.json. */
  reportSha: string;
  /** Repo-relative path of the written report.json (display only). */
  reportPath: string;
}

export interface DiffLine {
  kind: "hunk" | "ctx" | "add" | "del";
  text: string;
}
export interface Preview {
  /** edits: a deterministic fix exists; none: nothing to apply (see `reason`). */
  method: "edits" | "none";
  files: { file: string; diff: DiffLine[] }[];
  reason?: string;
}

/** What one run checks; the same shape as the CLI's VerifyTarget. The picker only chooses these arguments. */
export type UiTarget = { mode: "tree" } | { mode: "at"; commit: string } | { mode: "diff"; base: string; head: string };

export interface UiDeps {
  /** One verify run. Rejects with a CancelledError (name "CancelledError") when `signal` aborts. `target` absent: the one the session was started with. */
  verify(run: { signal: AbortSignal; onProgress: (p: Progress) => void; target?: UiTarget }): Promise<Outcome>;
  /** The diff `aicek patch -n<n>` would commit. Changes nothing. */
  preview(report: Report, n: number): Preview;
  /** `aicek patch -n<n> --agent none`: edits, commit, verify again. Returns the new outcome on success. */
  apply(n: number): Promise<{ ok: boolean; message: string; outcome?: Outcome }>;
  /** Opens file:line in $VISUAL/$EDITOR (blocking) and returns a status message; without an editor it just names the path. */
  openEditor(file: string, line: number): { message: string; spawned: boolean };
  /** The Rules panel. Absent: the panel says reconfig is not available. */
  rules?: RulesDeps;
}

export interface UiOptions {
  deps: UiDeps;
  /** false with NO_COLOR, TERM=dumb or --no-color. */
  color: boolean;
  /** aicek's version, shown under the logo of the start screen. */
  version?: string;
  /** Free-form label of what is being checked, for the progress screen ("main..patch-b"). */
  target: string;
  /** The repository, for the range picker (`r`). Absent: no picker. */
  repoRoot?: string;
  /** The range the session starts on (also what `target` labels). Absent: verify() is called without a target. */
  startTarget?: UiTarget;
  /** The start range did not resolve: the picker opens on it with this error and, when given, the corrected range for Enter. */
  startProblem?: { message: string; suggestion?: UiTarget };
  /** Open the range picker first instead of running (`aicek ui` with no target). Needs `repoRoot`. */
  pick?: boolean;
  stdin?: NodeJS.ReadStream;
  stdout?: NodeJS.WriteStream;
  /** Fixed terminal size for tests; otherwise stdout.columns/rows. */
  size?: { columns: number; rows: number };
}

export interface UiResult {
  /** 0 PASS, 1 FAIL (the verdict at quit), 130 cancelled, 2 verify failed. */
  exitCode: 0 | 1 | 2 | 130;
  /** Plain-mode blocks queued with `c`, printed to stdout after the UI is gone. */
  printAfter: string;
  /** Message for stderr, when verify failed. */
  error?: string;
}
