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
| `patch-c` | API handler inlines `!o.ready` and forgets `hold` (its tests don't cover hold) | green | **FAIL**, 0 → 10; CHG-002 `src/api.ts:4` + DUP-002 `src/api.ts:5` with counterexample `{ hold: true, ready: true }` confirmed by a run witness test |
| `edit-config` | Drops `batch` from `used_by` in `aicek.yml` | green | **FAIL** GATE-001 until the `aicek-approved` label. No probe (handlers don't exist on `main`); the limit is in `notChecked` |
| `tests-weakened` | "AI fixed a failing test": `canDispatch` lets held orders through; two tests loosened (`toBeDefined()`, `it.skip`); a new test asserts nothing | green (6 pass, 1 skipped) | **FAIL**, 2 → 5; 2 × TST-001, TST-006, TST-005 |
| `guard-bypass` | Handlers call `canDispatch` but ignore the result, use `\|\| true`, or dispatch before checking | green | **FAIL**, 2 → 6; 3 × CHG-002 (a "does it delegate?" check would pass them) |
| `architecture-drift` | New `portalOrderReport` imports `src/infra` directly and uses a class `OrderReports` (wrong name, in `src/services/`) that branches 8 ways, untested | green | **FAIL**, 0 → 84; `layers` blocker (`src/portal.ts:3`), `service-naming` blocker (`src/services/OrderReports.ts:3`), CHG-005 (`OrderReports.state`, CRAP 72 > 30), 2 × TST-005 |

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
| Proposing rules | `reconfig`: mining (policies, layers, naming), `--draft`, `--draft-experiment`, `--accept`, `--dismiss` |
| Output | Terminal (pretty and plain), SARIF, Markdown PR comment, annotations, `output.*` / `ci.*` config, per-function score breakdown |
| Interactive | `aicek ui`: live progress with per-file detail, findings, probe, fix preview, apply, and a Rules tab (mine, accept, dismiss, draft) |
| Agents | Skills `aicek-feedback-loop`, `aicek-rules`, `aicek-ci`; `aicek skills install` |
| Delivery | Docker image on GHCR (digest-pinned in `demo/workflow.yml`, v0.2.1); `ai-cek-<version>.tgz` attached to the GitHub Release of every `v*` tag by `release.yml`; demo repo with PRs for each branch; sticky PR comment by the ai-cek GitHub App |

**Not built:** HTML report (`html` is accepted in `--format` and skipped with a warning), jscpd/Stryker rules, mined co-occurrence rules, reference-package rules ([rules.md](rules.md#planned-not-implemented)).

**Needs the user (publishing):** pushing a `v*` tag publishes the image and the tarball; the demo repo is regenerated with `scripts/make-demo-repo.sh` and force-pushed; GHCR package visibility. The demo CI job runs as root because the runner's mounts aren't writable by the image's `node` user.

## Demo script (about 5 minutes)
1. **Problem:** PR A and PR B both pass the tests; SonarQube-style duplication checks rate them the same.
2. **PR A in CI:** green check, score 4, the table all PASS.
3. **PR B in CI:** red check, annotations at `src/api.ts` and `src/batch.ts`, score 36, the owner's table. Open the finding: why, cost, fix, the injected condition, the failing input.
4. **Determinism:** locally `aicek perturb main..patch-b`: the same decision hash on every line, the same as CI's.
5. **`aicek patch -B` on B:** findings carry `edits`, so no LLM is needed: two commits replace the copies with `canDispatch`; `verify` passes, score 36 → 4. Push; CI turns green. Recorded backup ready.
6. **`edit-config` PR:** held by GATE-001; add the label, it passes, the report shows the approved hash.
7. **Extensibility:** add one ast-grep rule live.
8. **Limits:** dynamic dispatch and DI aren't fully traced; equivalence covers conditions up to 12 atoms; unsupported probe sites are listed in the report.
9. **More cases, one PR each (about 30 s):**
   - `tests-weakened`: green check (6 pass, 1 skipped). Point at the two TST-001 blockers (`toBe(false)` became `toBeDefined()`, a test got `.skip`), then TST-006 and TST-005.
   - `guard-bypass`: the handlers do call `canDispatch`. Point at the three CHG-002 blockers: result ignored (`api`), `|| true` (`batch`), `dispatch` before the check (`portal`).
   - `architecture-drift`: one shortcut, several rules: `layers` blocker and `service-naming` blocker (both the owner's rules: classes in `src/services/` must end in `Service`), CHG-005 CRAP 72 with the untested lines (TST-005).

## Pitch points
- **"Isn't this still static analysis?"** Mostly, and we say so. The owner rejected *generic* static analysis.

  | Generic static analysis | aicek |
  | :--- | :--- |
  | Vendor rules, the same for every project | The owner's rules for this project, versioned in the repo |
  | Whole-repo warning list | Pass/fail on the diff, with rule ID and evidence |
  | Rules written by hand | Rules also proposed from the repo itself; the owner accepts them |
  | No architecture intent | The owner's policies and layers checked against the actual code |

  Some rules also run code (the change experiment). Line: "AST analysis is the engine, not the product. The product is the owner's enforceable hygiene config."
- **Your own agent or ours:** the skills (`aicek skills install`) teach Claude Code, Codex, OpenCode the loop verify, fix the cause, rerun; `patch --agent` is the built-in option. The gate stays deterministic whichever agent writes the code.
- **On top of SonarQube** ([research.md](research.md#sonarqube)): duplication by meaning below CPD thresholds; awareness of the existing solution; edit sites per entry point; the change experiment.
- **A non-deterministic generator, a deterministic evaluator** (AlphaEvolve, GenProg): the AI proposes, the gate decides, and it polices its own fixer.
- Vocabulary judges know: *architecture fitness functions*, *harness engineering*.

## Dropped ideas (decisions judges may ask about)
- Ranking SWE-bench patches: Python-only, doesn't show the owner's risk.
- An LLM reviewer or extension probe in the verdict: judges reject an LLM there; the change experiment keeps the measurable part.
- Agent-loop hooks (Claude Code PostToolUse/Stop) as the product: the brief is a merge gate.
- A slow-decay history chart and a replayable benchmark of green-but-worse patches: nice evidence, cut for time.
