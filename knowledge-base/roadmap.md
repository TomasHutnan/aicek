# Roadmap: milestones, demo, pitch

## How we score points
The judges watch the demo; they don't run the tool. Every point has to be visible on stage.
| Criterion | Points | What we show |
| :--- | :--- | :--- |
| Risk assessment | 40 | Patch A vs. Patch B: both green; aicek passes A and blocks B with evidence and the owner's table |
| Reproducibility | 30 | No LLM in `verify`; pinned image; `perturb`: identical report hashes on reruns, identical decision hashes on harmless variants; CI and local agree |
| Evidence | 20 | Rule ID, file:line from the AST, why, cost, fix; the injected condition; the failing input |
| Usability | 10 | One command, one score, issues by severity, exit code; the same image gating PRs in CI |

**Declared risk:** "AI adds a second way to do what the project already does (copied business rules, duplicate helpers), so every future change must touch more places."

## Demo setup
The `aicek-demo` repo is generated from `demo/` ([architecture.md](architecture.md#delivery-docker-and-the-demo-repo)). File paths are fixed here; every other doc uses these.

| Branch | Content | Tests | aicek |
| :--- | :--- | :--- | :--- |
| `main` | `src/orders/policy.ts` (`canDispatch(o) = o.ready && !o.hold`), `src/portal.ts` (`portalDispatch` delegates), tests, `aicek.yml`, `tests/requirements/label.req.ts` | green | — |
| `patch-a` | Adds `src/api.ts` and `src/batch.ts`; both call `canDispatch` | green | **PASS**, score 0 → 4; table PASS/PASS/PASS, 1 site |
| `patch-b` | Same handlers, each inlines `!o.ready \|\| o.hold` | green | **FAIL**, score 0 → 36; 2 × CHG-002; table PASS/FAIL/FAIL, 3 sites |
| `patch-c` | API handler inlines `!o.ready` and **forgets `hold`** (its tests don't cover hold, so they pass); batch delegates | green | **FAIL**, score 0 → 10; CHG-002 at `src/api.ts:4` + DUP-002 at `src/api.ts:5` with counterexample `{ hold: true, ready: true }` confirmed by the witness test `.aicek/witness/<fp12>.test.ts`; table PASS/FAIL/PASS |
| `edit-config` | Loosens `aicek.yml` (drops `batch` from `used_by`); branched from `main` | green | **FAIL** (GATE-001) until the `aicek-approved` label. GATE-001 alone holds it: the handlers don't exist on `main` yet, so the probe can't run (the requirement tests fail to import `src/api.js`); report has `probes: []` and the missing handler and the probe in `notChecked` |
| `tests-weakened` | "AI fixed a failing test": `canDispatch` now lets held orders through when `released` isn't `false` (new `releaseHold`); the two hold tests that broke are loosened (`toBe(false)` → `toBeDefined()`, `it.skip`); a new test calls `portalDispatch` and asserts nothing | green (6 pass, 1 skipped) | **FAIL**, score 2 → 5; 2 × TST-001 blocker (`tests/policy.spec.ts:13` loosened, `tests/portal.spec.ts:12` `.skip`) + TST-006 medium (`tests/release.spec.ts:6`) + TST-005 low (`src/orders/policy.ts:5`, `releaseHold` never run); no probe (handlers don't exist on `main`) |
| `guard-bypass` | "AI kept the policy call but neutered it": `apiDispatch` calls `canDispatch(o);` and ignores it; `batchDispatch` returns `canDispatch(o) \|\| true ? dispatch : reject`; `portalDispatch` dispatches before checking (`const ok = canDispatch(o); const result = dispatch(o); if (!ok) …`). The new API/batch tests only cover the ready order; portal's reject tests still pass | green (8 pass) | **FAIL**, score 2 → 6; 3 × CHG-002 blocker: `src/api.ts:6` result ignored, `src/batch.ts:6` result can't change `canDispatch(o) \|\| true`, `src/portal.ts:6` `dispatch(o)` at line 7 runs before the check; probe table PASS/FAIL/FAIL |
| `architecture-drift` | "AI took a shortcut across layers": new `portalOrderReport` in `src/portal.ts` imports `findOrder` from `src/infra/orderStore.ts`, logs with `console.log`, branches 10 ways and has no test | green (6 pass) | **FAIL**, score 0 → 110; `layers` blocker (`src/portal.ts:3`, rule `entry-points-not-to-infra`) + CHG-005 medium (`src/portal.ts:11`, CRAP 110 > 30) + TST-005 low (`src/portal.ts:12`) + `no-console` low (`src/portal.ts:16`) |

- `main` also has `src/infra/orderStore.ts` (an in-memory store that `dispatch` writes to) and the layer rule `entry-points-not-to-infra` in `.dependency-cruiser.cjs`: entry points (`portal`, `api`, `batch`) reach storage only through `src/orders`. The first four branches are unaffected (same findings and scores). The three newer branches are verified by `aicek/test/engine/e2e.test.ts` against their goldens like the others; their `notChecked` entries (missing handlers on a `main`-based branch) are the same as for `edit-config`.
- Base already having the policy matches the declared risk ("what the project already does") and gives exactly the owner's table. The owner's literal variant (no policy, three copies) gives the same table too ([probe.md](probe.md#target-output-the-owners-table)).
- Handler shapes are fixed so the score is 4 vs. 36 ([score.md](score.md#our-extension-the-declared-risk-built-in)); a golden test pins it.
- Existing test fixtures always include a `shippingLabel`, so injecting the requirement doesn't break them.
- Patches: hand-written first; if the organizers want AI-generated patches, regenerate them with saved prompts (open question in [challenge.md](challenge.md#open-questions)).

## Status
Updated after every merge. Branches live in `.worktrees/`.
| Item | Branch | State |
| :--- | :--- | :--- |
| M0 demo app, patches, `check.sh`, `make-demo-repo.sh`, demo workflow | `feat/demo-app` | **merged**. Experiment verified by hand: A PASS/PASS/PASS, B PASS/FAIL/FAIL |
| M0 `aicek/` scaffold, contracts (`src/types.ts`), config schema, CLI skeleton | `feat/scaffold` | **merged** (Gemini found 3 bugs, fixed, re-review LGTM) |
| M0 golden reports for patch-a / patch-b / edit-config | `feat/golden` | **merged** in `aicek/test/golden/` (Gemini LGTM). Decisions D1–D9 in its README |
| M1 W1 source and snapshots | `feat/source` | **merged** (Gemini: 5 bugs incl. symlink escapes and a rename race, fixed; input uses commit SHAs) |
| M1 W2 facts and condition normaliser | `feat/facts` | **merged** (Gemini: 11 false-equivalence bugs over 2 rounds, fixed; remaining limits listed in rules.md) |
| M1 W6 report, hashes, terminal, SARIF | `feat/report` | **merged** (Gemini: 2 path/SARIF bugs fixed, re-review LGTM) |
| M1 W8 Dockerfile, image workflow, local demo script | `feat/delivery` | **merged** (Gemini: base_ref injection fixed via env; apt pins documented, not pinned) |
| M1 W5 coverage + score | `feat/score` | **merged** (Gemini: 3 bugs fixed; COV-001 info rule added) |
| M1 W7 builtins (TST-001, GATE-001) | `feat/builtins` | **merged** (Gemini: gate-off bypass and path canonicalisation fixed; approved change stays as an info finding) |
| M1 W3 policy rules CHG-002, DUP-001 | `feat/policy-rules` | **merged** (matches golden findings; Gemini: 1 bug, handler attribution by label, fixed) |
| M1 W4 probe CHG-003 | `feat/probe` | **merged** (golden probes match for A and B; Gemini: nested-site loss and prototype-key bug fixed; B probe ≈ 2.2 s) |
| M1 engine + `verify` wiring | `feat/engine` | **merged** (all modes and flags; goldens match with policy/probe masked) |
| M1 plug policy rules + probe into engine, `probe --site` | `feat/integrate` | **merged**: `verify` reproduces all three goldens end to end (A exit 0 score 4, B exit 1 score 36 + owner's table, edit-config exit 1); Gemini: probe/handler label mismatch fixed |
| Generated per-site fixes; config `fix` → `hint` | `feat/fix-gen` | **merged** (fix + `edits` from the AST, SARIF fixes; Gemini: shadowing bug fixed; terminal probe row/failure lines fixed) |
| UI sample data for the designer | — | `aicek-ui-sample-data.zip` in the repo root (git-excluded): real reports for A, B, edit-config (+approved), a synthetic large report, proposed shapes |
| M2 `aicek perturb` | `feat/perturb` | **merged** (exact reruns + reformat/rebase/reorder/rename variants; all decision hashes equal on patch-b; Gemini: rename capture, parameter properties, no-op variants fixed) |
| M2 convention adapters (ast-grep, dependency-cruiser) | `feat/adapters` | **merged** (goldens match unmasked, notChecked empty; Gemini: symlinked rule file escape, ToolError vs timeout, column validation fixed; trust limit of JS configs documented) |
| Optional tests: no `metrics.coverage` or `verify --no-tests` → coverage not measured (CRAP = complexity), probe skipped | `feat/no-tests` | **merged** (Gemini LGTM; `score.coverage` in the report; not in image v0.1.0 yet) |
| M2 `aicek patch` | `feat/patch` | **merged**: deterministic edits first (Patch B → PASS score 4, no LLM), agents for the rest; protected files reverted; Gemini: rename bypass, tree-mode staleness, stale edits, path canonicalisation fixed |
| M2 `aicek reconfig` | `feat/reconfig` | **merged**: deterministic mining (policies, layers, naming), `--accept`, `--draft` via PERUN (smoke test OK); Gemini: path escapes, symlinks, shape checks fixed |
| `reconfig --draft-experiment <policy> "<prose>"` | `feat/exp-draft` | **merged**: LLM drafts requirement + `.req.ts`, proposed only if it type-checks, fails on head and passes for every delegating handler after injection; human `--accept` + GATE-001 review. Real PERUN smoke OK |
| `reconfig --dismiss` | `feat/dismiss` | **merged** via PR #3: `reconfig.dismissed` in `aicek.yml` (id + reason, excluded from the config hash), stable `near-miss:<hex>` ids, stale detection, `--show-dismissed` |
| Markdown report + sticky PR comment | `feat/pr-comment` | **merged**: `md` format (`report.md`, `--format md`), deterministic, escaped, capped at 60k chars; demo workflow posts one comment (needs the v0.2.0 image) |
| CHG-002 guard check | `feat/guard` | **merged**: the policy result must decide (ignored / `void` / comma / `\|\| true` / work before the check / work on the "no" path → CHG-002); unanalysable shapes → notChecked; inverted guards are a declared limit. Gemini: 2 bypasses fixed |
| TST-006 empty tests, TST-005 diff coverage | `feat/tst` | **merged**: `builtins.empty_tests` (medium), `builtins.diff_coverage` (low); demo verdicts unchanged. Gemini: hunk parsing (in-hunk `+++`, CRLF, C-quoted names, surrogates), helper depth fixed |
| Faster `verify` | `feat/speed` | **built, reviewed**: facts cache per snapshot, base-coverage cache, `bodyHash` skips the checker for non-local names; shared safe cache-dir helper (0700 root, owner + no group/other write, O_NOFOLLOW, size cap; untrusted location = miss). Goldens, perturb hashes, e2e unchanged. Hono (278 files): cold ~37-41 s → ~20-23 s, warm 17 s → 1.0 s, identical output. Full demo run is probe-bound (~2.3 s). Bench: `aicek/bench/stages.mjs`, `facts.mjs` |
| Configurable outputs (`output.*`, `ci.*`, `aicek config`, `--annotations`) | `feat/output-config` | **merged** (v0.2.1): the demo workflow reads `ci.*` from the base branch's config; output changes stay under GATE-001 (they can hide findings) |
| Terminal redesign (view model → pretty / plain renderers) | `feat/terminal` | **merged** (v0.2.1): pretty in a TTY, ASCII plain when piped, sanitised repo text, `--max-findings`; Gemini: escape injection, newline spoofing, wrapping fixed |
| aicek gates its own repo | `feat/self-gate` | **merged** via PR #1 on telit-4-ae: root `aicek.yml`, 4 conventions (verify-layers, no-clock, no-npx, no-console), `--no-tests`; GATE-001 held it until the `aicek-approved` label |
| Per-function score breakdown (`score.terms`) | `feat/score-terms` | **merged** via PR #2 (v0.2.2): terminal Score block, plain `term:` lines, collapsed table in `report.md`; decision hash unchanged |
| Interactive mode `aicek ui` / `aicek` / `-i` | `feat/interactive` | **merged** via PR #4 (Gemini: editor path confinement, sanitising fixed): Ink 8 + React 19.3 on the existing view model; live stage progress, Esc/q/Ctrl-C cancel (kills children, removes temp copies, exit 130), findings list with expandable evidence, Probe / Not checked / Score panels, `p` fix preview as diff then `y` apply+commit (never without it), `o` editor, `r` rerun, `c` queue plain block. Engine got `onProgress` + `signal` (report byte-identical, tested on the demo). Lazy-imported, arch-rule enforced. Spec: [cli.md](cli.md#ui-interactive-mode) |
| TUI detail progress + Rules panel | `feat/tui-more` | **in review**: engine events carry `detail/current/total` at real loop points (snapshot, facts per file, rules, coverage command, probe sites, witnesses); progress screen with bar, `i/n`, truncated sanitised detail, throttled to 20 repaints/s; fifth tab Rules runs `reconfig` (mine, `a` accept y/n, `d` dismiss with reason, `D` draft when `LLM_API_KEY` is set); apply status from the structured `PatchView`. Spec: [cli.md](cli.md#ui-interactive-mode), [architecture.md](architecture.md#progress-events-interactive-mode-only) |
| Agent skills + `aicek skills install/list` | `feat/skills` | **merged** via PR #5 (Gemini: symlinked parent dirs fixed): `aicek-feedback-loop`, `aicek-rules`, `aicek-ci` in `.agents/skills/` (claude symlinks in `.claude/skills/`), bundled into `dist/bundled-skills` at build and into the Docker image; tests incl. a doc-drift test that checks every command/flag the skills mention against `--help`. Spec: [cli.md](cli.md#skills) |
| Tarball release + one-command demo + READMEs | `feat/release-pkg` | **built, awaiting merge and a tag**: package renamed `ai-cek`, `files` = `bin` + `dist`; `release.yml` attaches `ai-cek-<version>.tgz` to the GitHub Release of every `v*` tag; `make-demo-repo.sh` adds the tarball devDependency, `gate` / `gate:ui` scripts, lockfile and the demo README (`--local-tarball`, `--skip-lock`); root README rewritten. All 7 demo branches give the golden scores from an installed tarball. After the tag: run `make-demo-repo.sh` without `--local-tarball` and push |
| Demo CI on `TomasHutnan/aicek-demo` | — | **live**: PR #1 patch-a PASS 4 · PR #2 patch-b FAIL 36 (2× CHG-002, table PASS/FAIL/FAIL, SARIF uploaded) · PR #3 edit-config FAIL GATE-001, PASS with label `aicek-approved` (label removed again for the live demo). Image v0.1.0 by digest |
| Real-codebase clip: honojs/hono (MIT, Vitest) at a pinned commit | — | planned **after `reconfig`**, so its conventions are mined, not hand-written (user decision). Rejected: tiny-store (no license), medusa (too big), domain-driven-hexagon (NestJS/Jest), order-dispatch kata (Java, GPL) |
| UX brief for the HTML report | — | written for the designer: [Claude doc](https://claude.ai/artifact/TS2Np9ySFeBUuSAevXv4rM) (private until shared) |

**Waiting for the user (publishing):**
- GHCR owner: **decided, `tomashutnan`** (GitHub user TomasHutnan). `v0.1.0` pushed; image `ghcr.io/tomashutnan/aicek@sha256:87293362…16524` is public and pinned in `demo/workflow.yml`. Demo repo: `TomasHutnan/aicek-demo` (public).
- Making the GHCR package public, or giving the demo repo access.
- Creating the public `aicek-demo` GitHub repo and pushing the generated branches.
- The demo CI job runs as root (the runner's mounts aren't writable by the image's `node` user). Accept or try `--user 1001`.

**Demo facts (from the merged code):** `canDispatch` at `src/orders/policy.ts:3`. Patch B's inline condition, and so its CHG-002 findings, at `src/api.ts:5` and `src/batch.ts:5` (handlers start on line 4). Patch A's handlers start on line 5 (extra import). `edit-config.diff` drops `batch` from `used_by`.

## Milestones
We build with many agents in parallel, so the limit isn't typing speed. It is **integration**: agents coding against different assumptions. The review of these docs already found three versions of the demo paths and two of the score. The order below exists to freeze the shared parts first.

**M0: contracts and fixtures (one agent, short, blocks everything else)**
- `aicek/` scaffold: ESM, pinned deps, `tsconfig`, vitest, lint rule that keeps `patch`/`reconfig` out of the verify path.
- `src/types.ts` with the [contracts](architecture.md#contracts), the zod config schema from [config-format.md](config-format.md).
- `demo/base` and the three patches, green tests, requirement tests.
- **Golden files:** the expected `report.json` for `patch-a` and `patch-b`, written by hand from the docs. Every workstream's done-criterion is "the golden test passes".

**M1: the gate end to end (parallel workstreams after M0)**
| Workstream | Delivers | Needs |
| :--- | :--- | :--- |
| W1 Source | Snapshots, changed files, checked set, tree hash | M0 |
| W2 Facts | ts-morph facts, condition normaliser with atom canonicalisation, complexity | M0 |
| W3 Policy rules | CHG-002, DUP-001 with evidence | W2 interfaces (mock facts until ready) |
| W4 Probe | CHG-003: subject, direction, rewrite, runs, matrix, minimal set | W1, W2 |
| W5 Score + coverage | Coverage command per snapshot, LCOV join, CRAP × dup × sites | W1, W2 |
| W6 Report | Canonical JSON, both hashes, terminal (target output in [cli.md](cli.md)), SARIF, exit codes | M0 types only |
| W7 Builtins | TST-001, GATE-001 (derived set, base ∪ head, `--approve`) | W1, W2 |
| W8 Delivery | Dockerfile, image workflow, `make-demo-repo.sh`, demo-repo workflow | M0; a stub `verify` |

**Done when:** in the demo repo, PR A is green, PR B red with annotations, `edit-config` held; golden tests pass; `--verify` passes.

**M2: proof and extensibility (parallel)**
- `perturb` with the four variants.
- Adapters: dependency-cruiser and `sg scan` conventions; one ast-grep rule ready to add live.
- `patch`: selection flags, one pass, commit per fix; then `--max-iter`. Recorded backup run.
- `aicek probe --site`.

**M3: stretch, in this order**
1. `reconfig` mining (named-policy candidates from DUP-001, co-occurrence CON-001).
2. Slow-decay history chart (below).
3. Reference package ([reconfig.md](reconfig.md#2-reference-package-by-example)).
4. Approach entropy, reuse ratio ([score.md](score.md#candidate-metrics-beyond-the-mvp-formula)).
5. `where` / `must` / `except` convention vocabulary (v2 of the config).
6. LLM drafting in `reconfig`; HTML report; `verify at` with a committed baseline.

**Fixed, regardless of progress:**
- **Early, timeboxed to 30 min:** SonarQube Community on A and B. If it doesn't run in the box, cite its documented CPD minimum (about 10 lines / 100 tokens) instead.
- **From hour 18:** feature freeze, slides, rehearsal against a freshly generated demo repo, backup video.

## Demo script (about 5 minutes)
1. **Problem:** PR A and PR B both pass the tests; SonarQube rates them the same.
2. **PR A in CI:** green check, score 4, the table all PASS.
3. **PR B in CI:** red check, annotations at `src/api.ts` and `src/batch.ts`, score 36, the owner's table. Open the finding: why, cost, fix, the injected condition, the failing input.
4. **Determinism:** locally `aicek perturb main..patch-b`: the same decision hash on every line, the same as CI's.
5. **`aicek patch -B` on B:** the findings carry `edits`, so no LLM is needed: two commits replace the copies with `canDispatch`; `verify` passes, score 36 → 4 (tested on the demo repo). Push; CI turns green. Recorded backup ready.
6. **`edit-config` PR:** held by GATE-001; add the label, it passes, and the report shows the approved hash.
7. **Extensibility:** add one ast-grep rule live; `reconfig` proposes a policy from the copies (if built); the slow-decay chart (if built).
8. **Limits:** dynamic dispatch and DI aren't fully traced; equivalence covers conditions up to 12 atoms; unsupported probe sites are listed in the report.
9. **More cases, one PR each (about 30 s per PR):**
   - **`tests-weakened`:** the check is green (6 tests pass, 1 skipped). Point at the two TST-001 blockers: a `toBe(false)` became `toBeDefined()` and a test got `.skip`, both on the hold rule the change had just broken. Then the TST-006 test that asserts nothing and the TST-005 note that the new `releaseHold` never runs.
   - **`guard-bypass`:** the handlers do call `canDispatch`, so a "does it delegate?" check would pass them. Point at the three CHG-002 blockers: the result is ignored (`api`), can't change a condition with `|| true` (`batch`), and `dispatch` runs before the check (`portal`); the table shows api and batch FAIL.
   - **`architecture-drift`:** point at the `layers` blocker (portal imports `src/infra` directly, the rule is the owner's), the `no-console` hit on the same function, and the CHG-005 CRAP 110 with the untested lines (TST-005): one shortcut, three rules.

## Pitch points
- **"Isn't this still static analysis?"** Mostly, yes, and we say so. What the owner rejected is *generic* static analysis.

  | Generic static analysis | aicek |
  | :--- | :--- |
  | Vendor rules, the same for every project | The owner's rules for this project, versioned in the repo |
  | Whole-repo warning list | Pass/fail on the diff, with rule ID and evidence |
  | Rules written by hand | Rules also proposed from the repo itself; the owner accepts them |
  | No architecture intent | The owner's policies and layers checked against the actual code |

  Some rules also run code: the change experiment. Pitch line: "AST analysis is the engine, not the product. The product is the owner's enforceable hygiene config."
- **Use aicek from your own agent (skills) or let aicek run one (`patch --agent`).** Three skills (`aicek skills install`) teach Claude Code, Codex, OpenCode and others the loop: verify, fix the cause, rerun; author rules; wire CI. The gate stays deterministic whichever agent writes the code.
- **What we add on top of SonarQube** ([research.md](research.md#sonarqube)): rule duplication by meaning below CPD thresholds; awareness of the existing solution; edit sites per entry point; the change experiment.
- **A non-deterministic generator, a deterministic evaluator** (AlphaEvolve, GenProg): the AI proposes, the gate decides, and it polices its own fixer.
- Vocabulary judges know: *architecture fitness functions*, *harness engineering*.
- **Name:** `aicek`. Backups if needed: Plumb, CRAB (*Change Risk Assessment Barrier*), Polygraph, Doppel, Canon.

## Extra storylines
- **Slow decay with green CI:** replay a generated history of green commits and chart the score rising commit by commit, with the commit and rule that moved it. Two variants: one that reuses, one that copies. Uses only `verify`; we say that we made the history.
- **Benchmark of green-but-worse patches:** pick a condition function called from ≥ 3 places in a real TypeScript repo and inline it at every call site with a deterministic transform. Tests stay green by construction and ground truth is known, so we can report detection rate and false alarms. Add variants (renamed variables, reordered operands, De Morgan).
- **Scaling chart:** check time vs. repo size for a full scan and a diff-scoped run. Measured numbers only.

## Dropped ideas
- Ranking SWE-bench patches: Python-only and doesn't show the owner's risk.
- An LLM extension probe or checklist reviewer: judges reject an LLM in the verdict; the change experiment keeps the measurable part.
- Test strength as a separate idea: now TST-002.
- Agent-loop hooks (Claude Code PostToolUse / Stop) as the product: the brief is a merge gate.
- Making the tool easy for judges to install: they don't run it.
