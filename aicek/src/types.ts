/**
 * Frozen contracts shared by every aicek module.
 * Source of truth: knowledge-base/architecture.md#contracts. Change the doc first, then this file.
 *
 * Conventions for every type here:
 * - Paths are repo-relative, `/`-separated, never absolute.
 * - Lines and columns are 1-based and come from AST node positions.
 * - Arrays that end up in the report are sorted by the producer (byte-wise, see util/sort.ts).
 */
import type { ZodType } from "zod";
import type { AicekConfig } from "./config/schema.js";

// ---------------------------------------------------------------------------
// Severities and rule codes
// ---------------------------------------------------------------------------

/** Gate severities, highest first. `info` is for tool notes and never fails. */
export type Severity = "blocker" | "high" | "medium" | "low" | "info";

/** Highest first; index = rank (lower index = more severe). */
export const SEVERITY_ORDER: readonly Severity[] = ["blocker", "high", "medium", "low", "info"];

/** Built-in check codes a policy entry switches on (config-format.md#policiesname). */
export type PolicyCheckCode = "CHG-002" | "DUP-001" | "DUP-002" | "CHG-003";

// ---------------------------------------------------------------------------
// Source
// ---------------------------------------------------------------------------

export type ChangeStatus = "added" | "modified" | "deleted" | "renamed";

/** One entry of `git diff --name-status -z base head`. */
export interface ChangedFile {
  path: string;                 // head path (base path for `deleted`)
  status: ChangeStatus;
  oldPath?: string;             // only for `renamed`
  addedLines?: [number, number][];   // diff mode: head-side changed line ranges (inclusive, 1-based) from `git diff -U0` hunks
}

/** A materialised snapshot of one git tree on disk (architecture.md#what-verify-mainhead-does step 2). */
export interface Snapshot {
  ref: string;                  // the ref as given ("main", "HEAD", a sha, or "WORKTREE")
  commit: string | null;        // resolved commit sha; null for the working tree
  treeHash: string;             // git tree hash, or a content hash for the working tree
  dir: string;                  // absolute path of the snapshot directory (never written into the report)
}

// ---------------------------------------------------------------------------
// Facts (produced by src/facts/, consumed by rules, probe and score)
// ---------------------------------------------------------------------------

/** The part of parsed LCOV that rules read (score/lcov.ts LcovData satisfies it): DA hits per line, per file. */
export interface CoverageLines {
  files: ReadonlyMap<string, { lines: ReadonlyMap<number, number> }>;
}

/** A position in a file. */
export interface Loc {
  file: string;
  line: number;
  column: number;
}

/** A span in one file (inclusive lines). */
export interface Span {
  file: string;
  startLine: number;
  endLine: number;
}

/** Normalised boolean expression tree (rules.md, DUP-001 normalisation). */
export type CondNode =
  | { op: "atom"; atom: string }            // canonical atom text, e.g. "Order.ready", "Order.status === \"READY\""
  | { op: "not"; arg: CondNode }
  | { op: "and"; args: CondNode[] }         // args sorted by canonical text
  | { op: "or"; args: CondNode[] }
  | { op: "const"; value: boolean };

/** Where a condition sits, which decides how the probe reads its direction. */
export type CondContext = "if" | "return" | "ternary" | "callback" | "while" | "other";

export interface ConditionFact {
  id: string;                   // stable within one Facts object: `${file}:${line}:${column}`
  loc: Loc;
  span: Span;
  text: string;                 // source text of the expression as written
  context: CondContext;
  inFunction: string | null;    // FunctionFact.id of the enclosing function
  subject: string | null;       // receiver expression the field reads hang off ("o", "job.order"); null if none/ambiguous
  fieldReads: string[];         // typed field paths read, sorted ("Order.hold", "Order.ready")
  normalized: CondNode | null;  // null when the expression could not be normalised (reason in `unsupported`)
  atoms: string[];              // distinct canonical atoms, sorted
  unsupported?: string;         // why normalisation failed, for notChecked
}

export interface FunctionFact {
  id: string;                   // symbol path: `${file}#${name}`, nested as `${file}#outer.inner`
  name: string;
  file: string;
  loc: Loc;                     // position of the name (or of the function keyword when anonymous)
  span: Span;
  exported: boolean;
  params: string[];             // parameter names as written; destructured params appear as "{…}"
  complexity: number;           // McCabe: 1 + branches (if, ?:, case, loops, catch, &&, ||, ??)
  bodyHash: string;             // sha256 of the normalised body text (whitespace/comment-insensitive)
}

export interface CallFact {
  from: string;                 // FunctionFact.id of the caller; "<module>" for top level: `${file}#<module>`
  callee: string;               // resolved FunctionFact.id when known, else the callee text as written
  resolved: boolean;            // true when `callee` is a resolved FunctionFact.id
  loc: Loc;
}

export interface ImportFact {
  file: string;                 // importing file
  specifier: string;            // as written in the source
  resolved: string | null;      // repo-relative target file, null for packages / unresolved
  typeOnly: boolean;
  names: string[];              // imported binding names, sorted ("default" for default imports)
}

export type TestModifier = "skip" | "only" | "todo" | "fails" | null;

export interface TestFact {
  file: string;
  id: string;                   // `${file}#${describe path joined with " > "} > ${test name}`
  describePath: string[];       // enclosing describe() titles, outermost first
  name: string;
  loc: Loc;
  modifier: TestModifier;
  assertions: AssertionFact[];  // written directly in the test body, in source order
  asserts: boolean | null;      // any assertion in the body or in local helpers it calls (<= 2 hops); null = no function body
}

export interface AssertionFact {
  loc: Loc;
  text: string;                 // normalised source text, e.g. "expect(r.status).toBe(\"rejected\")"
  matcher: string;              // last matcher in the chain, e.g. "toBe", "toBeDefined"
  negated: boolean;             // `.not.` in the chain
}

/** Everything extracted from one snapshot. All arrays sorted by (file, line, column, id). */
export interface Facts {
  snapshot: { ref: string; treeHash: string };
  files: string[];              // files that were parsed (source ∪ tests), sorted
  functions: FunctionFact[];
  conditions: ConditionFact[];
  calls: CallFact[];
  imports: ImportFact[];
  tests: TestFact[];
}

// ---------------------------------------------------------------------------
// Findings
// ---------------------------------------------------------------------------

export type EvidenceKind =
  | "location"                  // another place involved (an inline copy, the policy body)
  | "equivalence"               // "`!o.ready || o.hold` ≡ ¬canDispatch"
  | "probe"                     // a probe row / behavioural failure
  | "path"                      // a call path, e.g. handler → helper → policy
  | "note";

export interface Evidence {
  kind: EvidenceKind;
  message: string;
  loc?: Loc;
  snippet?: string;             // exact source text, when useful to a reader
}

/** One text edit: positions are 1-based from AST nodes, end exclusive; an insertion has start = end. */
export interface FixEdit {
  file: string;
  line: number;
  column: number;
  endLine: number;
  endColumn: number;
  replacement: string;
}

export interface Finding {
  rule: string;                 // check code ("CHG-002") or convention key ("no-raw-sql")
  subject?: string;             // what the rule instance is about, e.g. the policy name "canDispatch"
  severity: Severity;
  file: string;
  line: number;
  symbol?: string;              // FunctionFact.id or name shown in parentheses
  message: string;
  evidence: Evidence[];
  cost?: { sites: number };
  fix?: string;                 // generated: the fixed source line(s), or a message-only fallback
  edits?: FixEdit[];            // structured form of `fix`, sorted by (file, line, column); absent without a code fix
  fingerprint: string;          // sha256(rule + symbolPath + normCode + ordinal); never contains the line
}

// ---------------------------------------------------------------------------
// Rules
// ---------------------------------------------------------------------------

export interface RuleInstance<C> {
  id: string;                   // the rule ID shown in findings
  severity: Severity;           // resolved default/override
  config: C;
}

export interface RuleContext<C> {
  rule: RuleInstance<C>;
  config: AicekConfig;          // the whole (head) config, for cross-references
  base: Facts;                  // empty Facts for full scans
  head: Facts;
  baseDir?: string;             // snapshot directories (absolute); baseDir absent for full scans
  headDir: string;
  diff: ChangedFile[];          // sorted by path
  checked: string[];            // sorted checked set (architecture.md step 5)
  coverage?: CoverageLines | null;   // head LCOV when coverage was measured; absent/null = not measured or the run failed
}

export interface RuleKind<C> {
  kind: string;                 // "delegation", "condition-clone", "ast-grep", …
  version: string;              // goes into the report
  configSchema: ZodType<C>;     // validates the config entry (zod 4)
  check(ctx: RuleContext<C>): Promise<Finding[]>;
}

// ---------------------------------------------------------------------------
// Probe (CHG-003)
// ---------------------------------------------------------------------------

export type ProbeOutcome = "PASS" | "FAIL";

export interface ProbeSiteRow {
  site: string;                 // "src/api.ts:12"
  direction: "allow" | "reject";
  injected: string;             // the exact rewritten condition
  results: Record<string, ProbeOutcome>;   // keyed by used_by label
}

export interface ProbeFailure {
  column: string;               // used_by label
  test: string;                 // `${file}#${label} > ${title}`, from vitest's ancestorTitles (describes may be built in a loop)
  input: string;                // the failing test's title, e.g. "rejects a ready order without a label"
  expected: string;             // the failed assertion's expected value, e.g. "rejected"
  actual: string;               // the failed assertion's actual value, e.g. "dispatched"
}

export interface ProbeResult {
  policy: string;
  canonicalSite: string;        // "src/orders/policy.ts:3"
  columns: string[];            // used_by labels, config order
  oneEdit: Record<string, ProbeOutcome>;
  matrix: ProbeSiteRow[];       // sorted by site (file, line)
  sitesNeeded: number;
  approximate: boolean;         // greedy set cover above 12 sites
  failures: ProbeFailure[];     // from the one-edit run, sorted by column order then test id
}

// ---------------------------------------------------------------------------
// Report (.aicek/report.json)
// ---------------------------------------------------------------------------

export type InputMode = "diff" | "at" | "tree";

export interface NotChecked {
  site: string;                 // "src/api.ts:12" or a file / rule id
  reason: string;               // "unknown direction", "more than 12 atoms", …
}

/** One scored head function (score.md#breakdown). All numbers are rounded to 4 decimals. */
export interface ScoreTerm {
  fn: string;                   // FunctionFact.id
  file: string;
  line: number;                 // line of the function name (AST)
  symbol: string;               // the id after `#` (nested: `outer.inner`)
  complexity: number;
  coverage: number | null;      // percent 0–100; null when coverage was not measured
  crap: number;
  dup: 0 | 1;
  copies?: string;              // policy name; present only when dup = 1 and the policy is known
  sites: number;
  risk: number;                 // crap × (1 + dup) × sites
}

export interface Score {
  base: number;                 // single number: the base side has no breakdown
  head: number;                 // = round(Σ terms[].risk)
  delta: number;
  formula: string;
  coverage: "measured" | "not-measured";   // not-measured: every function counts cov = 100 %. Not part of decisionHash
  terms: ScoreTerm[];           // head side, sorted by fn (byte-wise). Not part of decisionHash
}

export interface Report {
  tool: { name: "aicek"; version: string; deps: Record<string, string> };   // the analysers verify ran, exact versions
  config: { path: string; hash: string; approved?: string };   // approved = --approve hash
  input: { mode: InputMode; base?: string; head: string; treeHash: string };   // base/head: resolved commit SHAs (base = merge-base)
  coverage: { base?: { lcovHash: string | null }; head: { lcovHash: string | null } };   // diff mode: both snapshots
  verdict: "PASS" | "FAIL";
  score: Score;
  findings: Finding[];          // sorted (severity → file → line → rule); index + 1 = finding number
  probes: ProbeResult[];        // printed even when there are no findings
  notChecked: NotChecked[];
  decisionHash: string;         // sha256 over verdict, score and sorted (rule, severity, fingerprint); see determinism.md
}

/** Exit codes (cli.md#exit-codes). */
export const EXIT = { PASS: 0, FAIL: 1, ERROR: 2, CANCELLED: 130 } as const;
export type ExitCode = (typeof EXIT)[keyof typeof EXIT];

/** Facts for a side that doesn't exist (full scans have no base). */
export function emptyFacts(ref = "EMPTY", treeHash = ""): Facts {
  return { snapshot: { ref, treeHash }, files: [], functions: [], conditions: [], calls: [], imports: [], tests: [] };
}
