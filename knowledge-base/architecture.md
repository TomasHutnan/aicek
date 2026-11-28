# Architecture

TypeScript end to end: the owner's examples use `api.ts`, ts-morph gives an AST with symbol resolution and node positions, and dependency-cruiser, ast-grep, jscpd and Stryker all support TypeScript.
A visual version of this page (diagram, tables) is published as a private artifact: https://claude.ai/artifact/QqrFPP2RarNj6AhxSr9YcA. This file is the source; the artifact may lag behind.

## Overview
```mermaid
flowchart LR
  subgraph IN[Inputs]
    git[git repo<br/>base..head]
    cfg[aicek.yml]
    req[requirement tests]
    cov[lcov coverage]
  end
  subgraph V[verify: deterministic]
    src[source resolver] --> facts[fact extractor<br/>ts-morph + cache] --> eng[rule engine]
    eng --> own[own checks<br/>CHG DUP TST GATE]
    eng --> ad[adapters<br/>dependency-cruiser, ast-grep]
    eng --> pr[probe CHG-003<br/>vitest per site]
    own & ad & pr --> sc[score] --> rep[report]
  end
  git --> src
  cfg --> eng
  req --> pr
  cov --> sc
  rep --> json[.aicek/report.json] --> term[terminal / SARIF / HTML]
  rep --> exit[exit code 0/1/2] --> ci[CI: GitHub Actions]
  json --> patch[patch: agents, commit per fix]
  patch -. reruns .-> src
  recon[reconfig: mine, draft, owner accepts] -. writes .-> cfg
```

## What `verify main..HEAD` does
1. **Load config.** Parse `aicek.yml`, validate it, compute its hash over the canonical form. Errors exit 2.
2. **Resolve sources.** `git rev-parse` both refs, `git diff --name-status -z` for changed files, read blobs with `git cat-file --batch` into in-memory snapshots. No checkout, so the working tree is untouched.
3. **Build facts** for base and head with ts-morph: functions and spans, conditions as normalised trees, call edges, imports, test blocks and assertions, complexity. Cached per blob hash.
4. **Affected set:** changed files plus files that import them, so a handler that loses its `canDispatch` call is checked even if only `policy.ts` changed.
5. **Run rules** in config order: look up each kind in the registry, call `check(ctx)`. Third-party kinds run pinned tools and parse their JSON. Each finding gets a fingerprint.
6. **Probe (CHG-003)**, see [probe.md](probe.md).
7. **Score** base and head ([score.md](score.md)).
8. **Verdict:** sort and number findings, apply `gate.fail_on`, `gate.only_new` and the optional score limit.
9. **Emit** canonical JSON, print its sha256, render terminal and SARIF from that JSON only, exit 0, 1 or 2.

## Modules
| Module | Responsibility | Depends on | Priority |
| :--- | :--- | :--- | :--- |
| `src/cli.ts` | Command tree, flags, exit codes | commander | MVP |
| `src/config/` | Load, validate and hash `aicek.yml`; typed entries; derived protected set | yaml, zod | MVP |
| `src/source/` | Refs, changed files, blob snapshots, tree hash, affected set | git via execa | MVP |
| `src/facts/` | AST facts, condition normaliser, complexity, cache | ts-morph | MVP |
| `src/engine.ts` | Rule registry, loop, merge, sort, number, fingerprint | picomatch | MVP |
| `src/rules/own/` | CHG-001/002, DUP-001, TST-001, GATE-001, convention vocabulary | facts | MVP |
| `src/rules/adapters/` | dependency-cruiser, ast-grep; later jscpd, Stryker | the tools | MVP (first two) |
| `src/probe/` | CHG-003 injection, isolated runs, matrix, minimal set | ts-morph, vitest | MVP |
| `src/score.ts` | CRAP × dup × sites, base/head/delta | lcov | MVP |
| `src/report/` | Canonical JSON, terminal, SARIF, HTML | canonicalize, picocolors | MVP (HTML stretch) |
| `src/patch/` | Selection, tasks, agent drivers, commit per fix, iterate | Claude Code CLI / opencode | Should |
| `src/reconfig/` | Miners, drafter, self-test, accept prompts | openai SDK, @inquirer/prompts | Stretch |

## Contracts
```ts
interface RuleKind<C> {
  kind: string;                 // "delegation", "ast-grep", …
  version: string;              // part of the cache key and the report
  configSchema: ZodType<C>;     // validates the config entry
  check(ctx: RuleContext<C>): Promise<Finding[]>;
}
interface RuleContext<C> {
  rule: { id: string; severity: Severity; config: C };
  base: Facts; head: Facts;     // base = empty for full scans
  diff: ChangedFile[];          // sorted by path
  affected: string[];           // sorted
  snapshot: Snapshot;           // file bytes at head
}
interface Finding {
  rule: string; severity: "blocker" | "high" | "medium" | "low" | "info";
  file: string; line: number; symbol?: string;
  message: string; evidence: Evidence[];
  cost?: { sites: number; probe?: ProbeRow[] };
  fix?: string;
  fingerprint: string;          // sha256(rule + symbolPath + normCode)
}
interface Report {
  tool: { name: "aicek"; version: string; deps: Record<string, string> };
  config: { path: string; hash: string };
  input: { mode: "diff" | "at" | "tree"; base?: string; head: string; treeHash: string };
  verdict: "PASS" | "FAIL";
  score: { base: number; head: number; delta: number; formula: string };
  findings: Finding[];          // sorted; index + 1 = finding number
  notChecked: string[];         // declared limits hit in this run
}
```
The report records the tree hash, so `patch -nX` can refuse a stale report, and every tool version that ran.

## Dependencies
Versions are npm `latest` on 2026-11-28. Pin exact versions (no `^`), commit the lockfile, install with `npm ci`. Pin releases younger than two weeks one release back (e.g. `@ast-grep/napi 0.51.3`, 2026-11-16).

| Package / tool | Version | Used for |
| :--- | :--- | :--- |
| Node.js | 24 LTS | Runtime (local machine has 24.16; all tools accept 22 and 24) |
| typescript | 7.0.2 | Building the CLI. ts-morph bundles its own compiler API, so this doesn't affect analysis |
| tsx | 4.23.15 | Running TS directly in development |
| commander | 15.1.0 | Subcommands and flags |
| ts-morph | 28.0.0 | AST, symbols, node positions; also the probe's rewrites |
| yaml | 2.9.1 | Config parsing with source positions |
| zod | 4.6.7 | Config schema; can emit JSON Schema for editor completion |
| execa | 10.2.1 | git, vitest and tool runs with a fixed environment |
| picomatch | 4.0.7 | Globs |
| canonicalize | 5.1.0 | RFC 8785 canonical JSON for hashes |
| picocolors | 1.1.1 | Terminal colours |
| @types/sarif | 2.1.7 | SARIF 2.1.0 types |
| vitest, @vitest/coverage-v8 | 5.1.2 | Demo tests, requirement tests, lcov; aicek's own tests |
| dependency-cruiser | 18.9.0 | ARC-001 / layers |
| @ast-grep/napi | 0.51.x | PAT-* rules, in-process |
| jscpd | 5.4.3 | DUP-002 (next) |
| @stryker-mutator/core | 10.1.1 | TST-002 (next) |
| Claude Code CLI / opencode | — | `patch` agents |
| openai SDK | 7.65.0 | PERUN client for `reconfig` drafting |
| Docker, GitHub Actions | by digest / SHA | Pinned CI toolchain, SARIF upload, PR comment |
| SonarQube Community | Docker | Baseline for the comparison slide only |

## Repository layout
```
aicek                        # wrapper: exec node "$(dirname "$0")/aicek/dist/cli.js" "$@"
aicek/
  package.json  package-lock.json  tsconfig.json
  src/
    cli.ts
    config/  load.ts schema.ts hash.ts protected.ts
    source/  git.ts snapshot.ts affected.ts
    facts/   extract.ts conditions.ts complexity.ts cache.ts
    engine.ts
    rules/own/       delegation.ts condition-clone.ts sites.ts conventions.ts test-tamper.ts gate.ts
    rules/adapters/  dependency-cruiser.ts ast-grep.ts jscpd.ts stryker.ts
    probe/   inject.ts run.ts matrix.ts
    score.ts
    report/  canonical.ts terminal.ts sarif.ts html.ts
    patch/   select.ts task.ts agents/{claude,opencode}.ts loop.ts
    reconfig/ mine.ts draft.ts selftest.ts review.ts
  test/                      # incl. perturbation golden hashes
demo/
  src/{portal,api,batch}.ts  src/orders/policy.ts (canDispatch)
  patches/A.diff  patches/B.diff
  tests/requirements/label.req.ts
  aicek.yml  .dependency-cruiser.cjs  rules/*.yml
templates/feature/           # reference package for reconfig (stretch)
Dockerfile
.github/workflows/aicek.yml
```

## Open architecture decisions
- **Snapshots:** in-memory blobs suffice for ts-morph and ast-grep; dependency-cruiser, jscpd and vitest need real files, so they get a temp directory written from the snapshot.
- **Judges' environment:** if they can't run Docker, the wrapper must work with plain `npm ci`, which the layout allows.
