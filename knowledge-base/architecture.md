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
2. **Snapshots.** `git rev-parse` both refs; `git diff --name-status -z` for changed files; `git archive <ref>` into `$TMPDIR/aicek/snap-<treeHash>` (reused if it exists). Working-tree mode copies `git ls-files -co --exclude-standard`. The repo's `node_modules` is symlinked in. Every later step reads these directories, so there is one code path.
3. **Coverage:** run `metrics.coverage.command` in each snapshot that needs a score; parse its LCOV.
4. **Facts** for base and head with ts-morph: functions and spans, conditions as normalised trees, call edges, imports, test blocks and assertions, complexity.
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
| `src/config/` | Load, validate and hash `aicek.yml`; typed entries; derived protected set (base ∪ head) | yaml, zod |
| `src/source/` | Refs, changed files, snapshot directories, tree hash, checked set | git via execa |
| `src/facts/` | AST facts, condition normaliser, complexity | ts-morph |
| `src/engine.ts` | Rule registry, loop, merge, sort, number, fingerprint | picomatch |
| `src/rules/own/` | CHG-002, DUP-001, TST-001, GATE-001, CHG-005 | facts |
| `src/rules/adapters/` | dependency-cruiser, ast-grep; later jscpd, Stryker | the tools' CLIs |
| `src/probe/` | CHG-003 injection, isolated runs, matrix, minimal set | ts-morph, vitest |
| `src/score.ts` | Coverage join, CRAP × dup × sites, base/head/delta | LCOV |
| `src/report/` | Canonical JSON, hashes, terminal, SARIF, HTML | canonicalize, picocolors |
| `src/patch/` | Selection, tasks, agent drivers, commit per fix, iterate | Claude Code CLI / opencode |
| `src/reconfig/` | Miners, drafter, self-test, accept prompts | openai SDK, @inquirer/prompts |

Priorities and order are in [roadmap.md](roadmap.md).

## Contracts
These are frozen first, before parallel work starts. Every workstream codes against them.
```ts
interface RuleKind<C> {
  kind: string;                 // "delegation", "ast-grep", …
  version: string;              // goes into the report
  configSchema: ZodType<C>;     // validates the config entry (zod 4)
  check(ctx: RuleContext<C>): Promise<Finding[]>;
}
interface RuleContext<C> {
  rule: { id: string; severity: Severity; config: C };
  base: Facts; head: Facts;     // base = empty for full scans
  baseDir?: string; headDir: string;   // snapshot directories
  diff: ChangedFile[];          // sorted by path
  checked: string[];            // sorted
}
interface Finding {
  rule: string; severity: "blocker" | "high" | "medium" | "low" | "info";
  file: string; line: number; symbol?: string;
  message: string; evidence: Evidence[];
  cost?: { sites: number };
  fix?: string;
  fingerprint: string;          // sha256(rule + symbolPath + normCode + ordinal)
}
interface ProbeResult {
  policy: string;
  canonicalSite: string;        // "src/orders/policy.ts:3"
  columns: string[];            // used_by labels, config order
  oneEdit: Record<string, "PASS" | "FAIL">;
  matrix: { site: string; direction: "allow" | "reject"; injected: string; results: Record<string, "PASS" | "FAIL"> }[];
  sitesNeeded: number; approximate: boolean;
  failures: { column: string; test: string; input: string; expected: string; actual: string }[];
}
interface Report {
  tool: { name: "aicek"; version: string; deps: Record<string, string> };
  config: { path: string; hash: string; approved?: string };   // approved = --approve hash
  input: { mode: "diff" | "at" | "tree"; base?: string; head: string; treeHash: string };
  coverage: { base?: { lcovHash: string | null }; head: { lcovHash: string | null } };
  verdict: "PASS" | "FAIL";
  score: { base: number; head: number; delta: number; formula: string };
  findings: Finding[];          // sorted; index + 1 = finding number
  probes: ProbeResult[];        // printed even when there are no findings
  notChecked: { site: string; reason: string }[];
  decisionHash: string;         // see determinism.md; the report hash is sha256 of this file
}
```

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
| @types/sarif | 2.1.7 | SARIF 2.1.0 types | |
| vitest, @vitest/coverage-v8 | 5.1.2 | Demo tests, requirement tests, LCOV; aicek's own tests | `poolOptions` is gone (the flag errors). Use `--pool=forks --maxWorkers=1 --no-file-parallelism`, JSON via `--outputFile` |
| dependency-cruiser | 18.9.0 | ARC-001 / layers | |
| @ast-grep/cli | 0.51.1 | `sg scan --rule <file> --json=stream` on the snapshot | Not `@ast-grep/napi`: napi takes only the inner matcher, not full rule files (`files`, `message`, `fix`). 0.51.1 because 0.51.2+ is under two weeks old |
| jscpd | 5.4.3 | DUP-002 (later) | |
| @stryker-mutator/core | 10.1.1 | TST-002 (later) | |
| Claude Code CLI / opencode | — | `patch` agents | |
| openai SDK | 7.65.0 | PERUN client for `reconfig` drafting | Bare model IDs (`gpt-oss-120b`) |

## Delivery: Docker and the demo repo
The judges watch the demo; they don't run the tool. So the tool ships as **one Docker image**, and the demo shows it working in CI on a separate repo.

- **Image** `ghcr.io/<team>/aicek:0.1.0`, built by this repo's workflow on a tag. Multi-stage: `node:24-slim` pinned by digest, `npm ci`, `tsc`, then a runtime stage with git, `aicek/dist`, its `node_modules` and the `aicek` entrypoint. The image digest is printed in every report.
- **Demo repo** `aicek-demo` (public, separate). It is **generated** from `demo/` in this repo by `scripts/make-demo-repo.sh`: a `main` commit with the base app, branches `patch-a`, `patch-b` and `edit-config` from the patch files, and a PR for each. Rerunning the script resets the demo before every rehearsal.
- **Its workflow** (`.github/workflows/aicek.yml`) runs in the image, pinned by digest:
  ```yaml
  jobs:
    gate:
      runs-on: ubuntu-latest
      container: ghcr.io/<team>/aicek@sha256:…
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
    rules/adapters/  dependency-cruiser.ts ast-grep.ts
    probe/   inject.ts run.ts matrix.ts
    score.ts
    report/  canonical.ts hashes.ts terminal.ts sarif.ts html.ts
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
