# Architecture

TypeScript end to end: the owner's examples use `api.ts`, ts-morph gives an AST with symbol resolution and node positions, and dependency-cruiser, ast-grep, jscpd and Stryker all support TypeScript.
A visual version of this page is published as a private artifact: https://claude.ai/artifact/QqrFPP2RarNj6AhxSr9YcA. This file is the source; the artifact may lag behind.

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
    eng --> ad[adapters<br/>dependency-cruiser, sg scan]
    eng --> pr[probe CHG-003<br/>vitest per site]
    own & ad & pr --> sc[score] --> rep[report]
  end
  git --> src
  cfg --> eng
  req --> pr
  rep --> json[.aicek/report.json] --> term[terminal / SARIF / HTML]
  rep --> exit[exit code 0/1/2] --> ci[CI in the demo repo]
  json --> patch[patch: agents, commit per fix]
  patch -. reruns .-> src
  recon[reconfig: mine, draft, owner accepts] -. writes .-> cfg
```

## What `verify main..HEAD` does
1. **Load config** from head (and base, for GATE-001). Validate, hash the canonical form. Errors or a different `requires` version exit 2.
2. **Snapshots.** `git rev-parse` both refs; `git diff --name-status -z` for changed files; `git archive <ref>` into `$TMPDIR/aicek/snap-<treeHash>` (reused if it exists). Working-tree mode copies `git ls-files -co --exclude-standard`. The repo's `node_modules` is symlinked in. Every later step reads these directories, so there is one code path. `base..head` diffs **merge-base(base, head)** against head (what a PR shows); `...` is rejected. Full scans (`at`, working tree) have no base and list every head file as `added`. The working-tree tree hash is a real git tree hash built in a throwaway index, so a clean tree equals `HEAD^{tree}`. A snapshot is built in a temp dir and renamed into place; it is complete when the sibling marker `snap-<treeHash>.ok` exists (written after the rename, outside the tree). Stale dirs are renamed aside before deletion; trees with unsafe paths are refused, and working-tree paths through a symlinked dir are skipped and reported. `Report.input.base`/`head` hold the resolved SHAs (base = the merge base; head = `WORKTREE` for the working tree), never ref names, so local `main..patch-b` and CI `origin/main..HEAD` give byte-identical reports.
3. **Coverage:** run `metrics.coverage.command` in each snapshot that needs a score; parse its LCOV. Skipped (not measured) when `metrics.coverage` is absent or with `--no-tests`.
4. **Facts** for base and head with ts-morph (cached as `$TMPDIR/aicek/<treeHash>/facts-<key>.json`, base coverage as `coverage-<key>.json`; keys and safety in [determinism.md](determinism.md#mechanisms); `VerifyOptions.factsCache=false` bypasses both): functions and spans, conditions as normalised trees, call edges, imports, test blocks and assertions, complexity.
5. **Checked set:** changed files, their reverse importers, and **always** every policy file and every `used_by` handler file, so a delegation broken 3 hops away is still seen.
6. **Run rules** in config order: look up each kind in the registry, call `check(ctx)`. Third-party kinds run pinned binaries on the snapshot and parse their JSON. Each finding gets a fingerprint.
7. **Probe (CHG-003)**, see [probe.md](probe.md). Results go to `Report.probes`.
8. **Score** base and head ([score.md](score.md)).
9. **Verdict:** sort and number findings, apply `gate.fail_on`, `gate.only_new` (multiset) and the optional score limit.
10. **Emit** canonical JSON with the report and decision hashes ([determinism.md](determinism.md#two-hashes)), render terminal and SARIF from that JSON only, exit 0, 1 or 2.

## Modules
| Module | Responsibility | Depends on |
| :--- | :--- | :--- |
| `src/cli.ts` | Command tree, flags, exit codes | commander |
| `src/config/` | Load, validate and hash `aicek.yml`; typed entries; derived protected set (base ∪ head); `resolved.ts` (`aicek config` output and `$GITHUB_OUTPUT` lines). `output.*` / `ci.*` feed renderers only (`src/report/`: terminal, markdown, sarif, `annotations.ts`), never the Report contract | yaml, zod |
| `src/source/` | Refs, changed files, snapshot directories, tree hash, checked set | git via execa |
| `src/facts/` | AST facts, condition normaliser, complexity | ts-morph |
| `src/engine.ts` | Rule registry, pipeline steps 1–10, merge of findings / probes / notChecked from every stage. Slots: `DEFAULT_REGISTRY` (kinds `policy-delegation` CHG-002, `condition-clone` DUP-001, `ast-grep`, `dependency-cruiser`), `POLICY_STAGE` (dup/sites for the score, policy notChecked; `notChecked(config, facts, dir?)` takes the head directory for the CHG-002 guard limits), `PROBE_STAGE` (CHG-003). A planned rule without a kind goes to `notChecked`. `state` rules also run on base for `only_new` | picomatch |
| `src/rules/own/` | CHG-002, DUP-001, TST-001, GATE-001, CHG-005 | facts |
| `src/rules/conventions/` | `ast-grep.ts`, `dependency-cruiser.ts` (+ `common.ts`): run the pinned CLIs on the snapshot, map output to findings (fingerprint never has a line). A run that can't happen (missing or invalid rule file, tool failure, unparseable output) throws `NotCheckedError`; the engine records one `notChecked` entry for `conventions.<key>` and the verdict is unaffected. Later: jscpd, Stryker, styling linters | the tools' CLIs |
| `src/probe/` | CHG-003 injection, isolated runs, matrix, minimal set | ts-morph, vitest |
| `src/score.ts` | Coverage join, CRAP × dup × sites, base/head/delta | LCOV |
| `src/report/` | Canonical JSON, hashes, terminal, SARIF, HTML | canonicalize, picocolors |
| `src/patch/` | Selection, tasks, agent drivers, commit per fix, iterate; `previewFix` + `diff.ts` (the diff a deterministic fix would commit, nothing written) | Claude Code CLI / opencode |
| `src/tui/` | `aicek ui`: Ink session (progress, findings, probe, not checked, score, fix preview). `screens.ts` builds styled lines from the view model (pure), `components.tsx` paints them, `app.tsx` holds state and keys, `index.tsx` is the entry. Verify, preview, apply and the editor arrive as injected `UiDeps` from `cli.ts`; it imports `src/ui/` only. Loaded with `await import()` from `cli.ts` and nowhere else (dependency-cruiser `verify-path-no-tui`, `tui-lazy-import-only`, `tui-no-llm-modules`), so `verify`, `patch` and CI never load React. JSX via `"jsx": "react-jsx"` in `tsconfig.json` | ink, react, `src/ui/` |
| `src/reconfig/` | Miners, drafter, self-test, accept prompts | openai SDK, @inquirer/prompts |

Priorities and order are in [roadmap.md](roadmap.md).

## Contracts
Frozen before parallel work starts; every workstream codes against them. The code is `aicek/src/types.ts` (with the config types in `aicek/src/config/schema.ts`), and this section mirrors it. Change both together.

Conventions: paths are repo-relative with `/`; lines and columns are 1-based and come from AST nodes; arrays that reach the report are sorted byte-wise by their producer.

```ts
type Severity = "blocker" | "high" | "medium" | "low" | "info";   // SEVERITY_ORDER, highest first
type PolicyCheckCode = "CHG-002" | "DUP-001" | "DUP-002" | "CHG-003";
const EXIT = { PASS: 0, FAIL: 1, ERROR: 2 } as const;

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
interface Report {
  tool: { name: "aicek"; version: string; deps: Record<string, string> };   // deps: the analysers verify ran (ts-morph, typescript, dependency-cruiser, @ast-grep/cli, the repo's vitest)
  config: { path: string; hash: string; approved?: string };
  input: { mode: "diff" | "at" | "tree"; base?: string; head: string; treeHash: string };   // base/head: resolved commit SHAs (base = merge-base), never the refs as typed
  coverage: { base?: { lcovHash: string | null }; head: { lcovHash: string | null } };   // diff mode runs coverage in both snapshots
  verdict: "PASS" | "FAIL";
  score: { base: number; head: number; delta: number; formula: string; coverage: "measured" | "not-measured"; terms: ScoreTerm[] };   // not-measured: no metrics.coverage or --no-tests; every function counts cov = 100 % (score.md). `terms` = head side, sorted by fn, and round(Σ terms.risk) = head (asserted in code). base is a single number (no baseTerms). `coverage` and `terms` are not part of decisionHash (it covers verdict, base, head, delta, formula and findings)
  findings: Finding[];           // sorted severity → file → line → rule; index + 1 = finding number
  probes: ProbeResult[];         // printed even when there are no findings
  notChecked: NotChecked[];
  decisionHash: string;          // see determinism.md; the report hash is sha256 of the file
}
```
The report records the tree hash, so `patch -nX` can refuse a stale report, and every tool version that ran.

Shared helpers already in place: `ConfigError` / `ToolError` (exit 2), `canonicalJson` / `canonicalHash` / `writeCanonical` (RFC 8785 + sha256), `byteCompare` / `compareFindings`, `run()` (fixed env, local bins, refuses npx), `splitCommand()` (POSIX-style, no shell), `loadConfig()`, `usedByEntries()`, `policySeverity()`.

### Progress events (interactive mode only)
Observation, never input: `VerifyOptions.onProgress` / `signal` (`engine.ts`), detail reporting in `util/progress.ts`. No stage reads anything back, no event carries a clock value; the report is byte-identical with and without the hooks (tested on the demo).

```ts
interface ProgressEvent {
  stage: "snapshot" | "coverage" | "facts" | "rules" | "probe" | "witness" | "score" | "write";
  status: "start" | "update" | "done";   // update: a loop point inside the running stage
  detail?: string;                        // repo-derived text: the UI sanitises it. On `done`: the stage's count ("412 files")
  current?: number; total?: number;       // i of n, when the loop knows n
}
```
Loop points (`reportDetail({detail, current, total})` from an AsyncLocalStorage scope, like `cancelScope`; a no-op without a listener; the engine labels nested work with `withDetailPrefix`):
| Stage | detail | counts |
| :--- | :--- | :--- |
| snapshot | none while running; done: `N files` | none |
| coverage | `head <command>` / `base <command>` (the repo's test command; its output is not streamed, so no test counts) | none |
| facts | `head <file>` / `base <file>`, one per parsed file; done: `N files` | file i of n |
| rules | `<rule id>`; nested per-file or analyser work adds `<rule id> diff coverage of <file>`, `<rule id> ast-grep running` | rule i of n (nested loops add detail, not counts) |
| probe | `sanity run of <tests>`, then `<file:line>… (<tests>)` per site, then `confirming k sites together`; done: `N policies` | site i of n |
| witness | the witness file; done: `N witnesses` | witness i of n |
| score, write | done only: `N findings` | none |
The TUI throttles (one 50 ms timer, at most 20 repaints a second), not the engine. A facts cache hit is not reported yet (the cache is on `feat/speed`).

## Dependencies
Pin exact versions (no `^`), commit the lockfile, install with `npm ci`. `aicek/package.json` sets `"type": "module"` (execa is ESM-only).
Versions checked on 2026-11-28; the compatibility notes were tested in a scratch install.

| Package / tool | Version | Used for | Note |
| :--- | :--- | :--- | :--- |
| Node.js | 24 (in the image) | Runtime | |
| typescript | **6.0.2** | Building the CLI | **Not 7.x.** TS 7.0 ships no JS compiler API; dependency-cruiser 18.9 lists TS 7.0 as unsupported (`>=2 <7 \|\| >=7.1`). 6.0.2 is the version ts-morph 28 bundles, so build, analysis and probe share one compiler |
| tsx | 4.23.15 | Running TS in development | |
| commander | 15.1.0 | Subcommands and flags | |
| ts-morph | 28.0.0 | AST, symbols, positions; probe rewrites; in-memory diagnostics | |
| yaml | 2.9.1 | Config parsing with source positions | |
| zod | 4.6.7 | Config schema | Zod 4 API: `z.toJSONSchema()` built in; no `zod-to-json-schema`, no `_def` internals |
| execa | 10.2.1 | Child processes with a fixed environment | ESM-only |
| picomatch | 4.0.7 | Globs | |
| canonicalize | 5.1.0 | RFC 8785 canonical JSON | |
| picocolors | 1.1.1 | Terminal colours | |
| ink | 8.0.0 | `aicek ui` | Needs React >= 19.3. A runtime dependency (the Docker image prunes devDependencies and `ui` must work in it). Imported only from `src/tui/` |
| react | 19.3.1 | Ink's renderer | Runtime dependency, same reason |
| ink-testing-library, @types/react | 4.0.0, 19.3.3 | Tests / types for `src/tui/` | Dev only. ink-testing-library 4.0.0 (2024) works with Ink 8 in our tests |
| @types/sarif | 2.1.7 | SARIF 2.1.0 types | |
| vitest, @vitest/coverage-v8 | 5.1.2 | Demo tests, requirement tests, LCOV; aicek's own tests | `poolOptions` is gone (the flag errors). Use `--pool=forks --maxWorkers=1 --no-file-parallelism`, JSON via `--outputFile` |
| dependency-cruiser | 18.9.0 | ARC-001 / layers; `depcruise --config <rule> --output-type json <roots>` | A runtime dependency (not dev), so the Docker image keeps it after `npm prune --omit=dev`. Comments come from `summary.ruleSetUsed` |
| @ast-grep/cli | 0.51.1 | `sg scan --rule <file> --json=stream` on the snapshot | Not `@ast-grep/napi`: napi takes only the inner matcher, not full rule files (`files`, `message`, `fix`). 0.51.1 because 0.51.2+ is under two weeks old |
| jscpd | 5.4.3 | DUP-002 (later) | |
| @stryker-mutator/core | 10.1.1 | TST-002 (later) | |
| Claude Code CLI / opencode | — | `patch` agents | |
| openai SDK | 7.65.0 | PERUN client for `reconfig` drafting | Bare model IDs (`gpt-oss-120b`) |

## Delivery: Docker and the demo repo
The judges watch the demo; they don't run the tool. So the tool ships as **one Docker image**, and the demo shows it working in CI on a separate repo.

- **Image** `ghcr.io/tomashutnan/aicek:0.1.0`, built by this repo's `.github/workflows/image.yml` on a `v*` tag (the tag must equal `aicek/package.json` version; the run summary prints the pushed digest). Multi-stage `Dockerfile` at the repo root: `node:24-slim@sha256:873f586f…b34530` (Node 24.22.3), `npm ci` with install scripts on, `tsc`, `npm prune --omit=dev`, then a runtime stage with git, ca-certificates, `aicek/dist`, its `node_modules` and `aicek` on PATH. About 500 MB on disk, 120 MB compressed. The image digest is printed in every report.
  - **No ENTRYPOINT**: GitHub `container:` jobs need a shell; call `aicek …` explicitly.
  - **User** `node` (uid 1000) by default. The demo job sets `options: --user root`, since the runner's workspace mounts are not writable by uid 1000.
  - `git config --system safe.directory '*'`, because CI checkouts are owned by another uid.
  - `scripts/demo-local.sh` builds the image and runs the gate steps (clone, `npm ci`, `aicek`) per demo branch locally.
- **npm tarball** `ai-cek-<version>.tgz` (package `ai-cek`; the command stays `aicek`; `aicek` on npm is an unrelated project, and nothing is published to npm). `.github/workflows/release.yml` runs on the same `v*` tag, separate from `image.yml`: `npm ci`, `npm run build`, `npm pack` in `aicek/`, checks that the tarball version equals the tag and that it holds `dist/cli.js` and `bin/aicek` but no `src/` or `test/`, then `gh release create` with the tarball (rerun: `gh release upload --clobber`). Only that job has `contents: write`. `package.json` `files` is `bin`, `dist` (with `dist/bundled-skills`, no source maps). The report's `tool.name` stays `aicek`; the package name is read nowhere. Install: `npm i -D https://github.com/TomasHutnan/telit-4-ae/releases/download/v<version>/ai-cek-<version>.tgz`, or `npx --package <url> aicek …`. The analysers resolve through npm's hoisting (the `.bin` of the analysed repo's `node_modules`), tested by `npx aicek verify` on the generated demo.
- **Demo repo** `aicek-demo` (public, separate). It is **generated** from `demo/` in this repo by `scripts/make-demo-repo.sh`: a `main` commit with the base app, branches `patch-a`, `patch-b`, `patch-c`, `edit-config`, `tests-weakened`, `guard-bypass` and `architecture-drift` from the patch files, and a PR for each. The generated `main` also gets `ai-cek` as a devDependency (the release URL above, or `--local-tarball <file>` before a release exists; `--skip-lock` is for tests), the scripts `gate` and `gate:ui`, a regenerated lockfile and `demo/README.md` (rows for branches whose patch exists). None of these are in `source`, so no verdict changes (all 7 branches rechecked against the goldens' scores). `demo/base` itself never depends on aicek: aicek's tests link its `node_modules`. Rerunning the script resets the demo before every rehearsal.
- **Its workflow** (`.github/workflows/aicek.yml`) runs in the image, pinned by digest:
  ```yaml
  jobs:
    gate:
      runs-on: ubuntu-latest
      container:
        image: ghcr.io/tomashutnan/aicek@sha256:…
        options: --user root
      steps:
        - uses: actions/checkout@<sha>
          with: { fetch-depth: 0 }
        - run: npm ci                       # network here, never inside verify
        - run: aicek verify origin/${{ github.base_ref }}..HEAD ${{ contains(github.event.pull_request.labels.*.name, 'aicek-approved') && '--approve-head' || '' }}
        - uses: github/codeql-action/upload-sarif@<sha>
          if: always()
          with: { sarif_file: .aicek/report.sarif }
  ```
  `--approve-head` is shorthand for `--approve <head config hash>`, set only when a reviewer added the label.
- **On stage:** PR A shows a green check; PR B a red check with inline annotations at `src/api.ts` and `src/batch.ts`; PR `edit-config` is held by GATE-001 until the label is added. Local and CI runs print the same decision hash.

## Repository layout
```
aicek/
  package.json  package-lock.json  tsconfig.json
  bin/aicek                  # entrypoint: exec node "$(dirname "$0")/../dist/cli.js" "$@"
  src/
    cli.ts
    config/  load.ts schema.ts hash.ts protected.ts
    source/  git.ts snapshot.ts checked.ts
    facts/   extract.ts conditions.ts complexity.ts
    engine.ts
    rules/own/       delegation.ts condition-clone.ts test-tamper.ts gate.ts crap.ts
    rules/conventions/  dependency-cruiser.ts ast-grep.ts common.ts
    probe/   inject.ts run.ts matrix.ts
    score.ts
    report/  canonical.ts assemble.ts write.ts terminal.ts sarif.ts html.ts
    patch/   select.ts task.ts agents/{claude,opencode}.ts loop.ts
    reconfig/ mine.ts draft.ts selftest.ts review.ts
  test/                      # unit tests + golden reports for the demo
demo/                        # source of the aicek-demo repo
  base/                      # main: src/orders/policy.ts, src/portal.ts, tests, aicek.yml
  patches/A.diff  B.diff  edit-config.diff
  workflow.yml
scripts/make-demo-repo.sh
Dockerfile
.github/workflows/image.yml  # builds and pushes the image
```
