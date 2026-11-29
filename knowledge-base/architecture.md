# Architecture

TypeScript end to end: the owner's examples use `api.ts`, ts-morph gives an AST with symbol resolution and node positions, and dependency-cruiser and ast-grep support TypeScript. Which tool does which check, and why: [tools.md](tools.md).

## Overview
```mermaid
flowchart LR
  subgraph IN[Inputs]
    git[git repo<br/>base..head]
    cfg[aicek.yml at head]
    req[requirement tests]
  end
  subgraph V[verify: deterministic]
    src[snapshots on disk<br/>git archive] --> facts[fact extractor<br/>ts-morph] --> eng[rule engine]
    src --> cov[coverage command<br/>per snapshot] --> sc
    eng --> own[own checks<br/>CHG DUP TST GATE]
    eng --> ad[adapters<br/>dependency-cruiser, ast-grep]
    eng --> pr[probe CHG-003<br/>vitest per site]
    own & ad & pr --> sc[score] --> rep[report]
  end
  git --> src
  cfg --> eng
  req --> pr
  rep --> json[.aicek/report.json] --> term[terminal / SARIF / Markdown]
  rep --> exit[exit code 0/1/2] --> ci[CI in the demo repo]
  json --> patch[patch: edits, then agents]
  patch -. reruns .-> src
  recon[reconfig: mine, draft, owner accepts] -. writes .-> cfg
```

## What `verify main..HEAD` does
1. **Load config** from head (and base, for GATE-001); validate; hash the canonical form. Errors, or a `requires` that differs from the running version, exit 2.
2. **Snapshots.** `git diff --name-status -z` lists changed files; `git archive <ref>` extracts each side into `$TMPDIR/aicek/snap-<treeHash>` (reused if complete; the `.ok` marker is written after the rename). Working-tree mode copies `git ls-files -co --exclude-standard`. The repo's `node_modules` is symlinked in. Every later step reads these directories, so there is one code path.
   - `base..head` diffs **merge-base(base, head)** against head, as a PR does; `...` is rejected. Full scans (`at`, working tree) have no base: every head file is `added`.
   - `Report.input.base/head` hold resolved SHAs (head = `WORKTREE` for the working tree), never ref names, so local `main..patch-b` and CI `origin/main..HEAD` give byte-identical reports.
   - Unsafe paths are refused; working-tree paths through a symlinked directory are skipped and reported.
3. **Coverage:** run `metrics.coverage.command` in a copy of each snapshot that needs a score; parse its LCOV. Not measured without `metrics.coverage` or with `--no-tests`.
4. **Facts** for base and head with ts-morph (cached per snapshot, [determinism.md](determinism.md#mechanisms)): functions, normalised conditions, call edges, imports, test blocks and assertions, complexity.
5. **Checked set:** changed files, their reverse importers, and always every policy file and `used_by` handler file, so a delegation broken three hops away is still seen.
6. **Rules** in config order, through the registry; third-party kinds run pinned binaries on the snapshot. Each finding gets a fingerprint.
7. **Probe (CHG-003):** [probe.md](probe.md). Results go to `Report.probes`.
8. **Score** base and head ([score.md](score.md)).
9. **Verdict:** sort and number findings, apply `gate.fail_on`, `gate.only_new` (multiset) and the optional score limit.
10. **Emit** canonical JSON with the report and decision hashes, render terminal, SARIF and Markdown from that JSON only, exit 0, 1 or 2.

## Modules
All paths under `aicek/src/`.

| Module | Responsibility |
| :--- | :--- |
| `cli.ts` | Command tree, flags, exit codes (commander) |
| `config/` | Load, validate (`schema.ts`, zod 4), hash `aicek.yml`; derived protected set (base ∪ head); `resolved.ts` for `aicek config`. `output.*` / `ci.*` only feed renderers, never the Report |
| `source/` | Refs, changed files, snapshots, tree hash, checked set (git via execa) |
| `facts/` | AST facts, condition normaliser, complexity, per-snapshot facts cache |
| `engine.ts` | Rule registry and the pipeline above; merges findings, probes and `notChecked` from every stage; reports stage progress and honours cancellation for `ui`. Kinds: `policy-delegation` (CHG-002), `condition-clone` (DUP-001), `ast-grep`, `dependency-cruiser`. A planned rule without a kind goes to `notChecked` |
| `rules/own/` | CHG-002 (`delegation.ts`, `guard.ts`), DUP-001 (`condition-clone.ts`), DUP-002 (`drift.ts`), TST-001 (`test-tamper.ts`), TST-005 (`diff-coverage.ts`), TST-006 (`empty-test.ts`), GATE-001 (`gate.ts`, `config-diff.ts`), `fix.ts` (generated edits) |
| `rules/conventions/` | `ast-grep.ts`, `dependency-cruiser.ts`: run the pinned CLIs on the snapshot, map output to findings. A run that can't happen (missing rule file, tool failure, unparseable output) becomes one `notChecked` entry and leaves the verdict alone |
| `probe/` | CHG-003 injection, isolated runs, matrix, minimal set, DUP-002 witness tests |
| `score/` | LCOV parsing, coverage runs and cache, CRAP × dup × sites, CHG-005, COV-001 |
| `report/` | Canonical JSON, hashes, terminal, Markdown, SARIF, annotations |
| `ui/` | View model and pretty / plain renderers shared by every command |
| `tui/` | `aicek ui`: Ink session on the same view model. Loaded only by `await import()` from `cli.ts`, so `verify`, `patch` and CI never load React (dependency-cruiser rules `verify-path-no-tui`, `tui-lazy-import-only`, `tui-no-llm-modules`) |
| `patch/` | Selection, tasks, agent drivers, commit per fix, fix preview |
| `reconfig/` | Miners, drafters, self-tests, accept and dismiss |
| `perturb/` | Variant repos for the reproducibility proof |
| `skills/` | `aicek skills install/list` (lazy import, rule `skills-cli-only`) |
| `mcp/` | `aicek mcp`: MCP stdio server; tools call `engine.verify` and `config/`, never `patch`/`reconfig` (rule `verify-path-no-llm-modules`). Loaded only by `await import()` from `cli.ts` |

`patch`, `reconfig` and the OpenAI client are kept out of the verify path by a dependency-cruiser rule (`verify-path-no-llm-modules`), which aicek also runs on its own repo.

## Contracts
Frozen before parallel work started; code against them. The code is `aicek/src/types.ts` (config types in `aicek/src/config/schema.ts`) and this section mirrors it; change both together. Conventions: paths are repo-relative with `/`; lines and columns are 1-based and come from AST nodes; arrays that reach the report are sorted byte-wise by their producer.

```ts
type Severity = "blocker" | "high" | "medium" | "low" | "info";   // SEVERITY_ORDER, highest first
type PolicyCheckCode = "CHG-002" | "DUP-001" | "DUP-002" | "CHG-003";
const EXIT = { PASS: 0, FAIL: 1, ERROR: 2, CANCELLED: 130 } as const;   // 130: `ui` cancelled while verify ran

// Source
interface ChangedFile {
  path: string; status: "added" | "modified" | "deleted" | "renamed"; oldPath?: string;
  addedLines?: [number, number][];   // diff mode: head-side changed line ranges (inclusive, 1-based) from `git diff -U0` hunks
}
interface Snapshot { ref: string; commit: string | null; treeHash: string; dir: string }   // dir is absolute, never in the report

// Facts (src/facts/ → rules, probe, score). All arrays sorted by (file, line, column, id).
interface Loc { file: string; line: number; column: number }
interface CoverageLines { files: ReadonlyMap<string, { lines: ReadonlyMap<number, number> }> }   // DA hits; LcovData satisfies it
interface Span { file: string; startLine: number; endLine: number }
type CondNode =
  | { op: "atom"; atom: string }            // canonical atom, e.g. "Order.ready"
  | { op: "not"; arg: CondNode }
  | { op: "and" | "or"; args: CondNode[] }  // args sorted by canonical text
  | { op: "const"; value: boolean };
interface ConditionFact {
  id: string;                    // `${file}:${line}:${column}`
  loc: Loc; span: Span; text: string;
  context: "if" | "return" | "ternary" | "callback" | "while" | "other";
  inFunction: string | null;     // FunctionFact.id
  subject: string | null;        // "o", "job.order"; null if none or ambiguous
  fieldReads: string[];          // sorted typed field paths ("Order.hold")
  normalized: CondNode | null;   // null when it couldn't be normalised
  atoms: string[];               // sorted distinct atoms
  unsupported?: string;          // why, for notChecked
}
interface FunctionFact {
  id: string;                    // symbol path `${file}#${name}`, nested `${file}#outer.inner`
  name: string; file: string; loc: Loc; span: Span; exported: boolean;
  params: string[];              // destructured params appear as "{…}"
  complexity: number;            // McCabe: 1 + if, ?:, case, loops, catch, &&, ||, ??
  bodyHash: string;              // sha256 of the normalised body
}
interface CallFact { from: string; callee: string; resolved: boolean; loc: Loc }   // from "<file>#<module>" at top level
interface ImportFact { file: string; specifier: string; resolved: string | null; typeOnly: boolean; names: string[] }
interface TestFact {
  file: string; id: string;      // `${file}#${describe path} > ${name}`
  describePath: string[]; name: string; loc: Loc;
  modifier: "skip" | "only" | "todo" | "fails" | null;
  assertions: { loc: Loc; text: string; matcher: string; negated: boolean }[];   // written directly in the test body
  asserts: boolean | null;       // any assertion in the body or in local helpers it calls (<= 2 hops); null = no function body
}
interface Facts {
  snapshot: { ref: string; treeHash: string };
  files: string[]; functions: FunctionFact[]; conditions: ConditionFact[];
  calls: CallFact[]; imports: ImportFact[]; tests: TestFact[];
}
// emptyFacts() gives the base side of a full scan.

// Findings
interface Evidence { kind: "location" | "equivalence" | "probe" | "path" | "note"; message: string; loc?: Loc; snippet?: string }
// 1-based, from AST node positions; endLine/endColumn exclusive (the position after the last replaced character).
// Sorted by (file, line, column). An insertion has start = end. Edits of one finding are self-contained: two
// findings in one file both carry the same import edit, and a consumer applies identical edits once.
interface FixEdit { file: string; line: number; column: number; endLine: number; endColumn: number; replacement: string }
interface Finding {
  rule: string;                  // check code or convention key
  subject?: string;              // what the instance is about, e.g. "canDispatch" (terminal: "CHG-002 canDispatch")
  severity: Severity;
  file: string; line: number; symbol?: string;
  message: string; evidence: Evidence[];
  cost?: { sites: number };
  fix?: string;                  // generated, never from config: the fixed source line(s), or a message-only fallback
  edits?: FixEdit[];             // structured form of `fix` (condition replacement + import insertion); absent when no code fix
  fingerprint: string;           // sha256(rule + symbolPath + normCode + ordinal); never the line
}

// Rules
interface RuleInstance<C> { id: string; severity: Severity; config: C }
interface RuleContext<C> {
  rule: RuleInstance<C>;
  config: AicekConfig;           // the whole head config, for cross-references
  base: Facts; head: Facts;      // base = emptyFacts() for full scans
  baseDir?: string; headDir: string;
  diff: ChangedFile[];           // sorted by path
  checked: string[];             // sorted checked set
  coverage?: CoverageLines | null;    // head LCOV when coverage was measured; absent/null = not measured or the run failed
}
interface RuleKind<C> {
  kind: string; version: string;
  configSchema: ZodType<C>;      // zod 4
  check(ctx: RuleContext<C>): Promise<Finding[]>;
}

// Probe (CHG-003)
interface ProbeSiteRow { site: string; direction: "allow" | "reject"; injected: string; results: Record<string, "PASS" | "FAIL"> }
interface ProbeFailure { column: string; test: string; input: string; expected: string; actual: string }
// test = `${file}#${label} > ${title}` from vitest's ancestorTitles; input = the test title;
// expected / actual = the failed assertion's values ("rejected" / "dispatched")
interface ProbeResult {
  policy: string;
  canonicalSite: string;         // "src/orders/policy.ts:3"
  columns: string[];             // used_by labels, config order
  oneEdit: Record<string, "PASS" | "FAIL">;
  matrix: ProbeSiteRow[];        // sorted by site
  sitesNeeded: number; approximate: boolean;
  failures: ProbeFailure[];
}

// Report (.aicek/report.json)
interface NotChecked { site: string; reason: string }
interface ScoreTerm {            // one scored head function; numbers rounded to 4 decimals (score.md#breakdown)
  fn: string;                    // FunctionFact.id
  file: string; line: number;    // line of the function name (AST)
  symbol: string;                // the id after `#`
  complexity: number;
  coverage: number | null;       // percent 0–100; null when coverage was not measured
  crap: number;
  dup: 0 | 1;
  copies?: string;               // policy name; only when dup = 1
  sites: number;
  risk: number;                  // crap × (1 + dup) × sites
}
interface Score {
  base: number; head: number; delta: number;   // base is one number (no baseTerms); head = round(Σ terms.risk), asserted in code
  formula: string;
  coverage: "measured" | "not-measured";       // not-measured: no metrics.coverage or --no-tests; every function counts cov = 100 %
  terms: ScoreTerm[];            // head side, sorted by fn. `coverage` and `terms` are not part of decisionHash
}
interface Report {
  tool: { name: "aicek"; version: string; deps: Record<string, string> };   // deps: the analysers verify ran (ts-morph, typescript, dependency-cruiser, @ast-grep/cli, the repo's vitest)
  config: { path: string; hash: string; approved?: string };
  input: { mode: "diff" | "at" | "tree"; base?: string; head: string; treeHash: string };   // base/head: resolved commit SHAs (base = merge-base), never the refs as typed
  coverage: { base?: { lcovHash: string | null }; head: { lcovHash: string | null } };   // diff mode runs coverage in both snapshots
  verdict: "PASS" | "FAIL";
  score: Score;
  findings: Finding[];           // sorted severity → file → line → rule; index + 1 = finding number
  probes: ProbeResult[];         // printed even when there are no findings
  notChecked: NotChecked[];
  decisionHash: string;          // determinism.md#two-hashes; the report hash is the sha256 of the file
}
```
The report records the tree hash (so `patch -nX` can refuse a stale report) and every tool version that ran.

### Progress events (interactive mode only)
Observation, never input: `VerifyOptions.onProgress` / `signal` (`engine.ts`), loop-point detail via `util/progress.ts`. No stage reads anything back and no event carries a clock value, so the report is byte-identical with and without the hooks (tested on the demo).
```ts
interface ProgressEvent {
  stage: "snapshot" | "coverage" | "facts" | "rules" | "probe" | "witness" | "score" | "write";
  status: "start" | "update" | "done";   // update: a loop point inside the running stage
  detail?: string;                        // repo-derived text (the UI sanitises it); on `done` the stage's count ("412 files")
  current?: number; total?: number;       // i of n, when the loop knows n
}
```
Loop points: facts (`head <file>` per parsed file; a facts-cache hit reports `cached`), rules (rule id, plus nested per-file or analyser work), coverage (the test command only), probe (sanity run, one per site, the confirm run), witness (one per file); snapshot, score and write report on `done` only. The TUI throttles repaints (20 a second), not the engine.

## Dependencies
Exact versions, no `^`; the lockfile is committed; install with `npm ci`; `"type": "module"` (execa is ESM-only). Node 24 in the image (`engines` `>=22`). Versions are those in `aicek/package.json`.

| Package | Version | Used for | Note |
| :--- | :--- | :--- | :--- |
| typescript | 6.0.2 | Build and analysis | **Not 7.x**: TS 7.0 has no JS compiler API and dependency-cruiser rejects it. 6.0.2 is the version ts-morph 28 bundles, so build, analysis and probe share one compiler |
| ts-morph | 28.0.0 | AST, symbols, positions, probe rewrites | |
| zod | 4.6.7 | Config schema | `z.toJSONSchema()` built in; no `_def` internals |
| yaml | 2.9.1 | Config parsing with positions | |
| commander, execa, picomatch, canonicalize, picocolors | 15.1.0, 10.2.1, 4.0.7, 5.1.0, 1.1.1 | CLI, child processes (fixed env), globs, RFC 8785 JSON, colours | |
| ink, react | 8.0.0, 19.3.1 | `aicek ui` | Runtime dependencies (the image prunes devDependencies). Ink 8 needs React >= 19.3 |
| @modelcontextprotocol/sdk | 1.32.2 | `aicek mcp` (stdio server) | Accepts zod `^3.25 \|\| ^4.0`, dedupes to our zod 4.6.7. Low-level `Server` with JSON-schema tool definitions; lazy-loaded |
| dependency-cruiser | 18.9.0 | Layer and cycle rules | Runtime dependency; resolved from aicek's own `node_modules/.bin` |
| @ast-grep/cli | 0.51.1 | Pattern conventions, `ast-grep scan` | Not `@ast-grep/napi` (it can't run rule files). 0.51.1 because 0.51.2+ was under two weeks old when pinned |
| openai | 7.65.0 | PERUN client for `reconfig` drafting | Bare model IDs (`gpt-oss-120b`) |
| vitest, @vitest/coverage-v8 | 5.1.2 | aicek's tests; the analysed repo's own vitest runs the probe and coverage | Vitest 5 has no `poolOptions`: use `--pool=forks --maxWorkers=1 --no-file-parallelism`, JSON via `--outputFile` |
| tsx, @types/\*, ink-testing-library | see `package.json` | Development | |

Not installed: jscpd, Stryker (planned rules only, [rules.md](rules.md#planned-not-implemented)). Claude Code CLI and opencode are external agents `patch` can call.

## Delivery: Docker and the demo repo
The judges watch the demo; they don't run the tool. So the tool ships as one Docker image, and the demo shows it in CI on a separate repo.

- **Image** `ghcr.io/tomashutnan/aicek:<version>`, built by `.github/workflows/image.yml` on a `v*` tag (the tag must equal `aicek/package.json` version; the run summary prints the digest). Multi-stage root `Dockerfile` on a digest-pinned `node:24-slim`: `npm ci`, build, `npm prune --omit=dev`, runtime with git. The demo workflow pins the image by digest (currently v0.2.2).
  - No `ENTRYPOINT` (GitHub `container:` jobs need a shell): call `aicek …`. Default user `node`; the demo job uses `--user root` because the runner's mounts aren't writable by uid 1000. `git safe.directory '*'` is set in the image.
  - `scripts/demo-local.sh` builds the image and runs the CI steps per demo branch locally.
- **Tarball** `ai-cek-<version>.tgz` (package `ai-cek`, command `aicek`; the name `aicek` on npm belongs to another project and nothing is published to npm). `.github/workflows/release.yml` packs it on the same tag, checks the version and contents (`dist/cli.js`, `bin/aicek`, no `src/` or `test/`), and attaches it to the GitHub Release. Install: `npm i -D https://github.com/TomasHutnan/telit-4-ae/releases/download/v<version>/ai-cek-<version>.tgz`.
- **Demo repo** `aicek-demo` is generated from `demo/` by `scripts/make-demo-repo.sh`: a `main` commit with the base app, the branches of the [demo table](roadmap.md#demo-setup) with a PR each, `ai-cek` as a devDependency (`--local-tarball <file>` before a release exists, `--skip-lock` for tests), `gate` and `gate:ui` scripts and `demo/README.md`. Rerunning resets the demo.
- **Its workflow** (`demo/workflow.yml`, installed as `.github/workflows/aicek.yml`), three jobs:
  - `gate`: in the image; `npm ci`; `aicek config --from origin/<base> --github-output` (so `ci.*` come from the base branch and a PR cannot switch off its own comment); `aicek verify origin/<base>..HEAD --format …`, with `--approve-head` only in the run triggered by a human adding the `aicek-approved` label; SARIF upload; `report.md` as an artifact.
  - `comment`: no PR code runs here; the ai-cek GitHub App edits or creates the one sticky comment (marker `<!-- aicek-report -->`).
  - `reset-approval`: removes the label after new commits, a reopen or a base change, so an approval covers exactly the head a human reviewed.
- **On stage:** PR A green; PR B red with annotations at `src/api.ts` and `src/batch.ts`; `edit-config` held by GATE-001 until the label. Local and CI runs print the same decision hash.
