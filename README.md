# aicek: a deterministic quality gate for AI-written code

Hackathon TelIT 2026, challenge 4 "Green CI Lies".

AI often adds a second way to do something the project already does: a copied business rule, a duplicate helper.
The tests pass and CI stays green, but every future change now has to touch more places, and nothing fails when one is missed.
`aicek verify main..HEAD` checks the diff against the repo's `aicek.yml` and prints one change-risk score, the findings by
severity (rule, `file:line`, why, cost, fix) and an exit code (0 PASS, 1 FAIL, 2 error). No LLM is involved in the verdict.

Status: [knowledge-base/roadmap.md](knowledge-base/roadmap.md#status).

## Quick start: the demo

Needs Node 22 or later and git.

```bash
git clone https://github.com/TomasHutnan/aicek-demo && cd aicek-demo
git fetch -q origin '+refs/heads/*:refs/heads/*' --update-head-ok   # local copies of the demo PR branches
npm ci
npm run aicek -- verify main..patch-b     # FAIL, score 36: the handlers copy the rule instead of calling canDispatch
npm run aicek -- ui main..patch-b         # the same, as an interactive terminal view
```

Use `npm run aicek -- …`, not `npx aicek`: an unrelated package on npm is called `aicek`, and `npx` downloads it when the local install is missing. `npm run` only uses this repo's `node_modules`.

The demo app has one owned rule, `canDispatch`. The portal, API and batch handlers must all decide through it.
Every branch passes its tests; aicek tells them apart.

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

`aicek patch -B` on `patch-b` fixes both findings with deterministic edits and the rerun passes (see the demo README).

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

Flags, exit codes and output: [knowledge-base/cli.md](knowledge-base/cli.md).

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

## Determinism

`verify` uses no LLM, network or clock: the same code, config and tool versions give a byte-identical `.aicek/report.json`, and a rebase, reformat or renamed local gives the same decision.
LLMs appear only in `patch` (agents fix findings) and in `reconfig` drafting, and the result is always rechecked by `verify`. Details: [knowledge-base/determinism.md](knowledge-base/determinism.md); try `aicek perturb main..HEAD`.

## aicek gates its own repo

Every PR to this repo is checked against the root [aicek.yml](aicek.yml) by [.github/workflows/aicek.yml](.github/workflows/aicek.yml): four conventions, protected workflows and goldens, the gate-integrity rule.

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

## Docs

| | |
| :--- | :--- |
| [challenge.md](knowledge-base/challenge.md), [roadmap.md](knowledge-base/roadmap.md) | The brief, demo setup, status |
| [cli.md](knowledge-base/cli.md), [config-format.md](knowledge-base/config-format.md) | Commands and `aicek.yml` |
| [rules.md](knowledge-base/rules.md), [probe.md](knowledge-base/probe.md), [score.md](knowledge-base/score.md) | Rules, the probe, the score |
| [determinism.md](knowledge-base/determinism.md), [reconfig.md](knowledge-base/reconfig.md), [research.md](knowledge-base/research.md) | Determinism, proposing rules, prior art |
