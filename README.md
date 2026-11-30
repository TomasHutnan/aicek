<p align="center"><img src="docs/images/logo.png" alt="aicek robot logo" width="180"></p>

<h1 align="center">aicek</h1>

<p align="center"><b>A deterministic quality gate for AI-written code.</b><br>
One command, one change-risk score, evidence for every finding, and the same answer on every run.<br>
Hackathon TelIT 2026, challenge 4 "Green CI Lies".</p>

## The problem

AI assistants often add a **second way to do what the project already does**: a copied business rule, a duplicate helper.
The tests pass and CI stays green, but every future change now has to touch more places, and nothing fails when one is missed.
`aicek verify main..HEAD` checks the diff against the repo's own rules in `aicek.yml` and prints PASS or FAIL, one score, and each finding with rule, `file:line`, why, cost and fix. No LLM is involved in the verdict.

## See it

Explore curated PRs in this demo repository: https://github.com/TomasHutnan/aicek-demo/pulls

The demo app has one owned rule, `canDispatch`. The portal, API and batch handlers must decide through it. Both patches below add the API and batch handlers, and **both pass every test**.

**Patch A** delegates to `canDispatch`: PASS, score 4.

![verify main..patch-a](docs/images/verify-patch-a.svg)

**Patch B** inlines the condition: FAIL, score 36, two blockers with `file:line`, and the owner's table (portal passes, api and batch fail the next requirement).

![verify main..patch-b](docs/images/verify-patch-b.svg)

The probe makes the cost visible: aicek injects the next requirement into the policy and runs the tests per entry point. Delegating costs one edit site, copying costs three.

![probe and score](docs/images/probe-score.svg)

**Same mistake, different style.** `patch-b-restyled` is Patch B written by a "different author" (other names, shapes, comments, about 4 times the lines). Same findings, same score, same decision hash `02c24209b56068654a60cb1d53c88465122c58a0648a5ebfeaa25ab0eef0e7f1`.

![verify main..patch-b-restyled](docs/images/verify-patch-b-restyled.svg)

**Fix it without an LLM.** `aicek patch -B` swaps the inlined conditions for `canDispatch`, commits each fix, and verifies again.

![patch -B](docs/images/patch-B.svg)

**In the pull request.** CI reruns the same command. The `ai-cek` bot posts one sticky comment with the verdict, the findings and the owner's table, and SARIF puts each finding on its line in the diff.

<p align="center">
  <img src="docs/images/gh-comment-patch-b.png" alt="ai-cek bot comment on patch-b: FAIL, score 36, owner's table" width="49%">
  <img src="docs/images/gh-comment-patch-a.png" alt="ai-cek bot comment on patch-a: PASS, score 4" width="49%">
</p>

![SARIF annotation at src/api.ts:5](docs/images/gh-annotation-patch-b.png)

A PR that edits the gate's own config is held until a human adds the `aicek-approved` label:

<p align="center"><img src="docs/images/gh-comment-edit-config.png" alt="ai-cek bot comment on edit-config: held by GATE-001" width="70%"></p>

**Interactive.** `aicek ui` shows live progress, findings, evidence and a fix preview, and lets you pick or switch the range with `r`.

![aicek ui](docs/images/ui-running.svg)
![aicek ui range picker](docs/images/ui-range.svg)
![aicek ui findings](docs/images/ui-findings.svg)

## Quick start: the demo

Needs Node 22 or later and git.

```bash
git clone https://github.com/TomasHutnan/aicek-demo && cd aicek-demo
git fetch -q origin '+refs/heads/*:refs/heads/*' --update-head-ok   # local copies of the demo PR branches
npm ci
npm run aicek -- verify main..patch-b     # FAIL, score 36: the handlers copy the rule instead of calling canDispatch
npm run aicek -- ui main..patch-b         # the same, as an interactive terminal view
```

Use `npm run aicek -- ...`, not `npx aicek`: an unrelated package on npm is called `aicek`, and `npx` downloads it when the local install is missing. `npm run` only uses this repo's `node_modules`.

| Branch | Story | Expected |
| :--- | :--- | :--- |
| `patch-a` | API and batch handlers delegate to `canDispatch` | PASS, score 4 |
| `patch-b` | The same handlers with the condition inlined | FAIL, score 36: 2 x CHG-002, probe table PASS / FAIL / FAIL |
| `patch-b-restyled` | The same mistake written differently (other names, shapes, comments, 4x the lines) | FAIL, score 36, the same findings and decision hash as `patch-b` |
| `patch-c` | The API handler inlines the condition and forgets `hold` | FAIL, score 10: CHG-002 + DUP-002 with a confirmed counterexample |
| `edit-config` | The PR loosens `aicek.yml` | FAIL (GATE-001) until the `aicek-approved` label |
| `tests-weakened` | "Fixed a failing test" by loosening two tests | FAIL, score 5: 2 x TST-001, TST-006, TST-005 |
| `guard-bypass` | Handlers call `canDispatch` but ignore or outrun the answer | FAIL, score 6: 3 x CHG-002 |
| `architecture-drift` | A new portal report reads the store directly, logs, branches 10 ways, untested | FAIL, score 110: `layers` blocker, CHG-005, `no-console`, TST-005 |

The demo branches and the PRs on GitHub: [aicek-demo](https://github.com/TomasHutnan/aicek-demo). Demo setup and expected results: [roadmap.md](knowledge-base/roadmap.md#demo-setup).

## What it detects

| Rule | Detects |
| :--- | :--- |
| DUP-001 / DUP-002 | A copy of an owner's policy, exact or drifted; the drifted one is proved by a generated witness test with a concrete failing input |
| CHG-002 | A handler that does not delegate to the policy, or calls it and ignores the answer (`\|\| true`, work before the check) |
| CHG-003 | The probe: an entry point that an edit to the policy does not reach (the owner's table) |
| CHG-005 | A changed function over the CRAP limit (complexity x missing coverage) |
| TST-001 / 005 / 006 | Weakened tests, changed lines no test runs, tests that assert nothing |
| `layers`, conventions | The owner's layer map, import cycles and pattern rules (dependency-cruiser, ast-grep) |
| GATE-001 | A PR that changes the gate itself (`aicek.yml`, rules, requirement tests, workflows) is held until a human adds the `aicek-approved` label |

Anything aicek cannot analyse goes to `notChecked`, in the report and the PR comment, and never passes silently. All rules, methods and limits: [tools.md](knowledge-base/tools.md), [rules.md](knowledge-base/rules.md).

**The score** is `sum(CRAP x (1 + copy) x sites)`: the CRAP change-risk metric multiplied by the edit sites the analysis proves. Every function's term is printed, so each point traces to code ([score.md](knowledge-base/score.md)).

## How it works

```mermaid
flowchart LR
  subgraph V[verify: no LLM, no network, no clock]
    direction LR
    D[git diff<br/>base..head] --> S[snapshots] --> F[facts<br/>ts-morph] --> R[rules<br/>AST, truth tables,<br/>ast-grep, dep-cruiser]
    S --> P[probe + tests<br/>per entry point]
    R --> C[score]
    P --> C
    C --> O[report.json<br/>exit 0 / 1 / 2]
  end
  CFG[aicek.yml] --> R
  O --> CI[CI: PR comment,<br/>SARIF, label gate]
  O --> PA[patch:<br/>deterministic edits,<br/>agent for the rest]
  PA -. reruns .-> D
  RC[reconfig: mine or draft rules,<br/>a human accepts] -. proposes .-> CFG
```

- **verify** decides. It reads the config at head, extracts facts with ts-morph, runs the rules, replays the probe in a throw-away copy, scores and writes one canonical report.
- **patch** fixes. Deterministic edits first (as in `patch -B` above); a coding agent only for findings without one; `verify` always reruns and decides.
- **reconfig** proposes rules for `aicek.yml` by mining the repo (policies, layers, naming) or drafting from prose. Every config change waits for a human, and GATE-001 holds it.

Architecture, modules and contracts: [architecture.md](knowledge-base/architecture.md).

## Determinism

`verify` uses no LLM, network or clock: the same code, config and tool versions give a byte-identical `.aicek/report.json`, and a rebase, reformat or renamed local variable gives the same decision. LLMs appear only in `patch` (agents fix findings) and in `reconfig` drafting, and the result is always rechecked by `verify`.

`aicek perturb` proves it: three exact reruns share one report hash, and every variant (reformatted, rebased, reordered, renamed) changes the input but keeps the same decision hash.

![perturb](docs/images/perturb.svg)

Details: [determinism.md](knowledge-base/determinism.md).

## aicek gates its own repo, and caught our own coding agents

Every PR to this repo is checked against the root [aicek.yml](aicek.yml) by [.github/workflows/aicek.yml](.github/workflows/aicek.yml): four conventions, protected workflows and goldens, the gate-integrity rule. It blocked our own coding agents twice:

- **PR #2** ([run](https://github.com/TomasHutnan/telit-4-ae/actions/runs/46216003077)): 9 x TST-001, an agent had weakened test assertions (`toEqual` to `toMatchObject`) to get green.
- **PR #22** ([run](https://github.com/TomasHutnan/telit-4-ae/actions/runs/46245950887)): 2 x TST-001 at `aicek/test/ui/logo.test.ts`, an agent had deleted logo tests.

In both cases the tests were green and only aicek objected.

![PR #2 gate log: TST-001, toEqual -> toMatchObject](docs/images/ci-dogfood-pr2.png)
![PR #22 gate log: TST-001, logo tests removed](docs/images/ci-dogfood-pr22.png)

## Use it in your own repo

1. Add an `aicek.yml` (after step 2, start with `npm run aicek -- reconfig`; format in [config-format.md](knowledge-base/config-format.md)).
2. Install aicek in one of these ways. Each release has the tarball `ai-cek-<version>.tgz` and the image `ghcr.io/tomashutnan/aicek:<version>`. The npm package is `ai-cek`, the command is `aicek`.
   ```bash
   # as a devDependency, from a GitHub release
   echo "allow-remote=root" >> .npmrc   # npm 12 refuses tarball URLs by default; this allows direct ones only
   npm install --save-dev https://github.com/TomasHutnan/telit-4-ae/releases/download/v<version>/ai-cek-<version>.tgz
   npm pkg set scripts.aicek=aicek
   npm run aicek -- verify main..HEAD

   # without installing
   npx --package https://github.com/TomasHutnan/telit-4-ae/releases/download/v<version>/ai-cek-<version>.tgz aicek verify main..HEAD

   # Docker
   docker run --rm -v "$PWD:/repo" -w /repo ghcr.io/tomashutnan/aicek:<version> aicek verify main..HEAD
   ```
   Run `npm ci` in the analysed repo first: without its test tooling installed aicek has no coverage and no probe, and says so in the report.
3. In CI, run the same command. [demo/workflow.yml](demo/workflow.yml) is the full GitHub Actions job: the image pinned by digest, SARIF upload, one sticky PR comment, the `aicek-approved` label. The demo repo's CI uses that pinned image, not the npm install.
4. `npm run aicek -- skills install` teaches Claude Code, Codex and OpenCode to run the gate and fix the cause.

## Commands

| Command | What it does |
| :--- | :--- |
| `aicek verify [<base>..<head> \| at <commit>]` | Check a diff, a commit or the working tree; writes `.aicek/report.json` (`--format` adds `md`, `sarif`; `--plain` for a stable text view) |
| `aicek ui [<base>..<head> \| --base <ref> --head <ref>]` | Interactive terminal session: live progress, findings, evidence, fix preview, pick or switch the range with `r` (TTY only) |
| `aicek patch [-B\|-H\|-M\|-L\|-nX]` | Fix findings from the last `verify`: deterministic edits first, a coding agent only for the rest; then verify again |
| `aicek probe --site <file:line>` | Replay one probe and rerun its tests |
| `aicek perturb <base>..<head>` | Reproducibility demo: rerun verify on exact and harmless variants and compare the hashes |
| `aicek reconfig` | Propose rules for `aicek.yml` by mining the repo or drafting from prose; every config change waits for a human |
| `aicek config` | Print the resolved config |
| `aicek mcp [--repo <dir>]` | MCP server over stdio: `verify`, `explain`, `config` as read-only tools for coding agents (same engine and report as `verify`) |
| `aicek skills install \| list` | Install the agent skills (feedback loop, rules, CI) into a repo |

Flags, exit codes and output: [cli.md](knowledge-base/cli.md).

## Releases

Pushing a `v*` tag runs two workflows: `image.yml` pushes `ghcr.io/tomashutnan/aicek:<version>`, and `release.yml` builds the tarball and attaches it to a GitHub Release. The tag must equal the `version` in `aicek/package.json`. To rebuild the demo repo for a release: `scripts/make-demo-repo.sh <dir>` (or `--local-tarball <file>` before the release exists).

## Development

```bash
cd aicek
npm ci
npm run build          # tsc + bundles the skills into dist/
npm run typecheck && npm run lint:arch
npm test               # vitest; the full suite takes minutes (it spawns git, vitest and analysers)
```

Code layout, contracts and the Docker image: [knowledge-base/architecture.md](knowledge-base/architecture.md). Instructions for coding agents: [AGENTS.md](AGENTS.md).

## Knowledge base

Status: [roadmap.md](knowledge-base/roadmap.md#status). Each topic has one home.

| | |
| :--- | :--- |
| [challenge.md](knowledge-base/challenge.md), [roadmap.md](knowledge-base/roadmap.md) | The brief, demo setup, status |
| [tools.md](knowledge-base/tools.md), [rules.md](knowledge-base/rules.md), [probe.md](knowledge-base/probe.md), [score.md](knowledge-base/score.md) | What it detects, the tools, the rules, the probe, the score |
| [cli.md](knowledge-base/cli.md), [config-format.md](knowledge-base/config-format.md) | Commands and `aicek.yml` |
| [determinism.md](knowledge-base/determinism.md), [reconfig.md](knowledge-base/reconfig.md), [research.md](knowledge-base/research.md) | Determinism, proposing rules, prior art |
| [presentation.md](knowledge-base/presentation.md) | The talk, demo script, judge Q&A, stated limits |
