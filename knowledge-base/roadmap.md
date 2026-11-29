# Roadmap: scoring, demo, pitch

## How we score points
The judges watch the demo; they don't run the tool. Every point has to be visible on stage.

| Criterion | Points | What we show |
| :--- | :--- | :--- |
| Risk assessment | 40 | Patch A vs. Patch B: both green; aicek passes A and blocks B with evidence and the owner's table |
| Reproducibility | 30 | No LLM in `verify`; image pinned by digest; `perturb`: identical report hashes on reruns, identical decision hashes on harmless variants; CI and local agree |
| Evidence | 20 | Rule ID, `file:line` from the AST, why, cost, fix; the injected condition; the failing input |
| Usability | 10 | One command, one score, issues by severity, exit code; the same image gates PRs in CI |

**Declared risk:** "AI adds a second way to do what the project already does (copied business rules, duplicate helpers), so every future change must touch more places."

## Demo setup
The `aicek-demo` repo (`TomasHutnan/aicek-demo`, public) is generated from `demo/` by `scripts/make-demo-repo.sh` ([architecture.md](architecture.md#delivery-docker-and-the-demo-repo)). Branch verdicts are pinned by the goldens in `aicek/test/golden/` and checked end to end by `aicek/test/engine/e2e.test.ts`.

| Branch | Content | Tests | aicek verdict (score base → head) |
| :--- | :--- | :--- | :--- |
| `main` | `src/orders/policy.ts` (`canDispatch(o) = o.ready && !o.hold`), `src/portal.ts` (delegates), `src/infra/orderStore.ts`, tests, `aicek.yml`, `tests/requirements/label.req.ts`, layer rule `entry-points-not-to-infra` | green | none (base) |
| `patch-a` | Adds `src/api.ts`, `src/batch.ts`; both call `canDispatch` | green | **PASS**, 0 → 4; table PASS/PASS/PASS, 1 site |
| `patch-b` | Same handlers, each inlines `!o.ready \|\| o.hold` | green | **FAIL**, 0 → 36; 2 × CHG-002 (`src/api.ts:5`, `src/batch.ts:5`); table PASS/FAIL/FAIL, 3 sites |
| `patch-b-restyled` | Patch B's mistake by a "different author": 6 files, 170 lines vs 44; `hold \|\| !ready` after a destructure with if/else in the API handler, `const blocked = !(item.ready && !item.hold)` in batch; other names, comments, JSDoc, a constants/types file | green | **FAIL**, 0 → 36, same as `patch-b`: same 2 × CHG-002 fingerprints and decision hash, table PASS/FAIL/FAIL, 3 sites; lines differ (`src/api.ts:26`, `src/batch.ts:29`) |
| `patch-c` | API handler inlines `!o.ready` and forgets `hold` (its tests don't cover hold) | green | **FAIL**, 0 → 10; CHG-002 `src/api.ts:4` + DUP-002 `src/api.ts:5` with counterexample `{ hold: true, ready: true }` confirmed by a run witness test |
| `edit-config` | Drops `batch` from `used_by` in `aicek.yml` | green | **FAIL** GATE-001 until the `aicek-approved` label. No probe (handlers don't exist on `main`); the limit is in `notChecked` |
| `tests-weakened` | "AI fixed a failing test": `canDispatch` lets held orders through; two tests loosened (`toBeDefined()`, `it.skip`); a new test asserts nothing | green (6 pass, 1 skipped) | **FAIL**, 2 → 5; 2 × TST-001, TST-006, TST-005 |
| `guard-bypass` | Handlers call `canDispatch` but ignore the result, use `\|\| true`, or dispatch before checking | green | **FAIL**, 2 → 6; 3 × CHG-002 (a "does it delegate?" check would pass them) |
| `architecture-drift` | New `portalOrderReport` imports `src/infra` directly, logs, branches 10 ways, untested | green | **FAIL**, 0 → 110; `layers` blocker, CHG-005 (CRAP 110 > 30), TST-005, `no-console` |

- The base already has the policy, which matches the declared risk ("what the project already does") and gives exactly the owner's table. The owner's literal variant (no policy, three copies) gives the same table ([probe.md](probe.md#the-owners-table)).
- Handler shapes are fixed so the score is 4 vs. 36 ([score.md](score.md#on-the-demo)); the goldens pin it.
- Existing test fixtures always include a `shippingLabel`, so injecting the requirement doesn't break them.
- Patches are hand-written; regenerate with saved prompts if the organizers ask ([challenge.md](challenge.md#open-questions-and-how-we-answered-them)).

## Status
Everything below is merged to `main` and covered by tests.

| Area | Shipped |
| :--- | :--- |
| Gate | `verify` (diff, `at`, working tree), snapshots, facts cache, base-coverage cache; CHG-002 (with guard check), CHG-003 probe, CHG-005, DUP-001, DUP-002 (with witness tests), TST-001/005/006, COV-001, GATE-001; ast-grep and dependency-cruiser conventions. Measured on Hono 4.13.23 (278 TS files, `--no-tests`): cold 37-41 s → 20-23 s, warm rerun 17 s → 1.0 s, identical output |
| Proof | `perturb` (reruns, reformat, rebase, reorder, rename); goldens for all 7 demo branches; aicek gates its own repo (root `aicek.yml`) |
| Fixing | `patch`: deterministic edits first, agents for the rest; one commit per fix |
| Proposing rules | `reconfig`: mining (policies, layers, naming), `--draft`, `--draft-probe`, `--accept`, `--dismiss` |
| Output | Terminal (pretty and plain), SARIF, Markdown PR comment, annotations, `output.*` / `ci.*` config, per-function score breakdown |
| Interactive | `aicek ui`: live progress with per-file detail, findings, probe, fix preview, apply, and a Rules tab (mine, accept, dismiss, draft) |
| Agents | Skills `aicek-feedback-loop`, `aicek-rules`, `aicek-ci`; `aicek skills install` |
| Delivery | Docker image on GHCR (digest-pinned in `demo/workflow.yml`, v0.2.2); `ai-cek-<version>.tgz` attached to the GitHub Release of every `v*` tag by `release.yml`; demo repo with PRs for each branch; sticky PR comment by the ai-cek GitHub App |

**Not built:** HTML report (`html` is accepted in `--format` and skipped with a warning), jscpd/Stryker rules, mined co-occurrence rules, reference-package rules ([rules.md](rules.md#planned-not-implemented)).

**Needs the user (publishing):** pushing a `v*` tag publishes the image and the tarball; the demo repo is regenerated with `scripts/make-demo-repo.sh` and force-pushed; GHCR package visibility. The demo CI job runs as root because the runner's mounts aren't writable by the image's `node` user.

## Demo script and pitch
Moved to [presentation.md](presentation.md) (talk, demo script, comparison, Q&A).

## Dropped ideas (decisions judges may ask about)
- Ranking SWE-bench patches: Python-only, doesn't show the owner's risk.
- An LLM reviewer or extension probe in the verdict: judges reject an LLM there; the probe keeps the measurable part.
- Agent-loop hooks (Claude Code PostToolUse/Stop) as the product: the brief is a merge gate.
- A slow-decay history chart and a replayable benchmark of green-but-worse patches: nice evidence, cut for time.
