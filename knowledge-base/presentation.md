# Presentation: talk, live demo, Q&A

Draft notes for the submission. One home for the talk: slides, demo script, comparison, rejected options, evidence and likely questions. Facts live in the files linked from each section; numbers here are copied from the goldens in `aicek/test/golden/`, the terminal fixtures in `aicek/test/report/` and [roadmap.md](roadmap.md#status). Anything not sourced is marked TODO.

**Format:** a very short talk (3-4 minutes, 6 slides), then the live demo (5-7 minutes). The judges only watch ([challenge.md](challenge.md#clarified-by-organizers)), so every judged point has to be visible on screen ([roadmap.md](roadmap.md#how-we-score-points)).


## 1. The talk in 3-4 minutes

### Slide 1: Green CI lies
- AI-written code often adds a second way to do what the project already does.
- Tests pass, CI is green, and every future change has to touch more places.

**Say cheese:**
"Our challenge is called Green CI Lies. Here is the lie. An AI assistant gets a task. The project already has a rule for it, say `canDispatch`. The AI copies the condition instead of calling the rule. The tests pass. CI is green. Nothing is wrong today. But the next change to that rule now has to find three places, and nothing fails if you miss one. This is what the organizers described: quality drops slowly while CI stays green."

### Slide 2: aicek, in one sentence
- `aicek verify` checks a diff against the repo's `aicek.yml` and prints PASS or FAIL, one score, and the findings.
- Exit code 0 pass, 1 fail. The merge is blocked, even when tests pass.

**Say:**
"We built aicek. It is a command. You run it on a pull request. It reads the project's own rules from one file, `aicek.yml`. It prints PASS or FAIL, one risk score, and every finding with the rule, the file and the line. CI runs the same command. A fail blocks the merge."

### Slide 3: How it decides, and why you can trust it
- Three methods: AST and truth tables, a guard check, and a probe that runs the next change.
- No LLM, network or clock in `verify`: same code, config and tool versions give a byte-identical report.

**Say:**
"First, we read the code as a syntax tree. We turn each condition into a truth table, so `!o.ready || o.hold` is recognised as the opposite of `canDispatch`, however it is written. Second, we check that a handler really uses the answer, not just calls it. Third, we run the next change. We inject the new requirement into the rule, run the tests per entry point, and count how many places it did not reach. None of this uses an AI model. The judges asked for the same decision on the same input. So the verdict is code, not a model's opinion."

### Slide 4: One score, from a known metric
- `score = sum of CRAP x (1 + copy) x edit sites`, per changed function.
- CRAP (Savoia and Evans, 2007) is complexity against test coverage. We add the edit sites we can prove.

**Say:**
"The judges mentioned a metric called crab. We read it as CRAP, a change-risk metric: complexity against missing tests. CRAP alone does not see our risk, because two copies of a simple rule score the same as one. So we multiply by the places a change must reach. A handler that calls the rule scores 2. A handler that copies it scores 18. The report lists every function's term, so each point traces to a line of code."

### Slide 5: Same decision every time
- Reruns give identical report hashes; reformat, rebase, reorder and rename give the same decision hash.
- The gate polices itself: a PR that edits `aicek.yml` or weakens a test is blocked.

**Say:**
"Reproducibility is worth 30 points, so we prove it with a command, `aicek perturb`. It reruns the check, then reformats the code, rebases it, reorders it and renames the variables. The report text changes, because the lines move. The decision never does. And an AI cannot switch the gate off: if a pull request changes the rules or loosens a test, a separate rule blocks it until a human approves."

### Slide 6: Live demo
- Two patches, both green. Patch A passes with score 4. Patch B fails with score 36.
- Then: other failure shapes, an automatic fix, determinism.

**Say:**
"Now the demo. Two AI patches add the same two handlers. Both pass every test. We will see CI accept one and block the other, and we will see exactly why."

## 2. Live demo script (5-7 minutes)

**Setup before going on stage:** the `aicek-demo` repo (generated from `demo/`, [roadmap.md](roadmap.md#demo-setup)) with one open PR per branch, CI run once so results are cached on screen. A local clone with `npm ci` done. A terminal with a large font. Recorded output of steps 2-6 ready ([fallback](#fallback)). Local commands use `npm run aicek -- ...`, never `npx aicek`: an unrelated npm package is called `aicek`.

| # | Step | Do | Point at | Priority |
| :--- | :--- | :--- | :--- | :--- |
| 1 | Setup | Show the base in 15 s: `src/orders/policy.ts` (`canDispatch`), `aicek.yml` (`policies.canDispatch.used_by`: portal, api, batch) | One rule, one home. The owner's config says three entry points must use it | Must |
| 2 | PR patch-a (CI) | Open the PR. Checks: tests green, aicek green. Open the sticky comment | Score 4; the owner's table PASS / PASS / PASS, 1 site | Must |
| 3 | PR patch-b (CI) | Open the PR. Tests are green, aicek is red | Comment: score 36, 2 blockers. Files changed tab: SARIF annotations at `src/api.ts:5` and `src/batch.ts:5`. The table PASS / FAIL / FAIL, 3 sites | Must |
| 4 | One finding in detail | Expand a CHG-002 finding | Why: inline `!o.ready \|\| o.hold` == !canDispatch (`src/orders/policy.ts:3`). Cost: 3 edit sites. Fix: `if (!canDispatch(o)) return reject(o);`. Failing input: "rejects a ready order without a label", expected rejected, got dispatched | Must |
| 5 | Score breakdown | In the comment or locally: `npm run aicek -- verify main..patch-b --plain` | The `SCORE` block: `apiDispatch crap=3 dup=1 sites=3 risk=18`, same for batch, total 36. Compare patch-a: `crap=2 dup=0 sites=1 risk=2` each, total 4 | Must |
| 6 | Determinism | `npm run aicek -- perturb main..patch-b --runs 3` | Exact reruns: same report hash. Four variants: report hash differs, decision hash is the same on every row. Three lines at the end all say yes. Compare the decision hash with CI's | Must |
| 7 | Fix it | `git switch -c scratch patch-b`, then `npm run aicek -- patch -B` | Findings carry `edits`, so no LLM: two commits swap the copies for `canDispatch`; verify reruns: PASS, score 36 to 4. Push and CI turns green only if the network is fast; otherwise stop at the local PASS | Must (local), if-time (push) |
| 8 | edit-config | Open the `edit-config` PR | GATE-001 blocker "PR changes the gate's config; held until approved", evidence "removed policies.canDispatch.used_by.batch", "handlers checked: before portal, api, batch; after portal, api". Add the `aicek-approved` label: it passes, the report shows the approved hash | Must (the gate polices itself) |
| 9 | patch-c | Open the PR (or run locally) | CHG-002 plus DUP-002: the copy forgot `hold`. Input `{ hold: true, ready: true }`: the API dispatches, `canDispatch` rejects. Proof: "confirmed by running `.aicek/witness/3a607ec13b08.test.ts`". A real test ran and failed as predicted | If time |
| 9b | patch-b-restyled | `git diff --stat main..patch-b` then `main..patch-b-restyled` (44 vs 170 lines), show the two handlers side by side, then `npm run aicek -- verify main..patch-b-restyled --plain` | Different names, comments, formatting and shape of the condition (`hold \|\| !ready` after a destructure; `const blocked = !(item.ready && !item.hold)`), about 4 times the lines, same mistake. Same result: FAIL, score 36, the same two CHG-002 fingerprints, the same decision hash as patch-b, table PASS / FAIL / FAIL. "Aicek judges what the code does, not how it looks" | If time |
| 10 | tests-weakened | Open the PR, 30 s | Tests are green (6 pass, 1 skipped). TST-001 at `tests/policy.spec.ts:13` (`toBe` became `toBeDefined`) and `tests/portal.spec.ts:12` (`.skip`). TST-006 for a test with no assertion. Score 2 to 5 | If time |
| 11 | guard-bypass | Open the PR, 30 s | Handlers do call `canDispatch`. Three CHG-002 blockers: result ignored (`src/api.ts:6`), `canDispatch(o) \|\| true` (`src/batch.ts:6`), `dispatch(o)` before the check (`src/portal.ts:6`). A "does it call the policy" check would pass these | If time |
| 12 | architecture-drift | Open the PR, 30 s | One shortcut, several rules: `layers` blocker (`src/portal.ts:3`, `entry-points-not-to-infra`), `service-naming` blocker (`src/services/OrderReports.ts:3`, "Classes in src/services/ must be named *Service"), CHG-005 CRAP 72 > 30 with TST-005 for the untested lines. Score 0 to 84. These are the owner's rules in ast-grep and dependency-cruiser. See the note at the top | If time |
| 13 | `aicek ui` | `npm run aicek -- ui main..patch-b` | Live progress per stage, findings list, Probe tab (the owner's table), Score tab, `p` previews the fix as a diff, `y` applies. TTY only | If time |
| 14 | `aicek reconfig` | Delete the `service-naming` convention from `aicek.yml` (don't commit), run `npm run aicek -- reconfig`, then `git checkout aicek.yml`. Or open the Rules tab in `npm run aicek -- ui` | Mining is deterministic: it proposes `naming-services-service`, 3/3 classes (100 %), with `file:line` evidence, as an ast-grep rule ready to accept; a human accepts it, and GATE-001 then holds the config change. On a real codebase (Hono, 278 files) it proposes 13 rules, all true on the code, e.g. "no middleware imports another middleware" ([reconfig.md](reconfig.md#mined-on-hono)) |
| 15 | Limits | Say it, no clicks | See [section 7](#7-limits-we-state-openly). Show one `notChecked` entry from the report | Must (20 s) |

**Total:** must-show steps 1-8 and 15 are about 6 minutes; steps 9-14 are optional.

### Fallback
- **CI slow or network down:** run everything locally in the cloned demo repo with `npm run aicek -- verify main..patch-a` and `main..patch-b`; the output is the same bytes as CI (same pinned versions). `--format md` prints the PR-comment Markdown to stdout.
- **Local run slow (test runs for coverage and the probe):** add `--no-tests`: no coverage and no probe, the header says `coverage not measured`. The static findings and the score on the demo stay the same only for structure; show the probe table from a recorded run instead.
- **Everything down:** play the recorded terminal session; the exact terminal bytes for `patch-a`, `patch-b`, `patch-c` and `edit-config` are in `aicek/test/report/terminal-<name>.{pretty,plain}.txt`, and the reports for all 7 branches in `aicek/test/golden/`. TODO: record the session before the talk.
- **Rehearsal reset:** `scripts/make-demo-repo.sh <dir>` rebuilds the demo repo; `git switch main && git branch -D scratch` resets step 7.

## 3. How we differ

Claims only from [research.md](research.md) and [tools.md](tools.md). SonarQube's behaviour on A and B is general knowledge there and is marked "run it before claiming".

| | Plain CI (tests, coverage) | SonarQube-style static analysis, duplication % | LLM review bots (Qodo, CodeRabbit, Greptile, Copilot review) | Mutation testing | aicek |
| :--- | :--- | :--- | :--- | :--- | :--- |
| Sees a second way to do an owned rule | No: both patches pass | Probably not: copy-paste detection needs a block of roughly 10 lines / 100 tokens, `o.ready && !o.hold` is a few tokens, and no generic rule knows `canDispatch` exists (to verify) | Can, but not reproducibly | No | Yes: truth-table equivalence, either polarity, against the owner's policy |
| Counts what the next change costs | No | No | No | No | Edit sites per policy, and the probe runs the change (the owner's table) |
| Same input, same decision | Yes | Yes | No by design [research.md](research.md#existing-tools) | Mostly | Yes: byte-identical report, decision hash stable under reformat, rebase, reorder, rename |
| Rules are the project owner's | No | Vendor rules plus plugins | Custom guidelines, interpreted by a model | n/a | Yes: `aicek.yml`, versioned in the repo, changes held by GATE-001 |
| Catches weakened tests | No | No | Maybe | Partly (not built here) | TST-001/005/006 from an AST diff |
| Runs code to check a claim | Tests only | No | No | Yes | Probe and witness tests, in a throw-away copy |
| Fix | None | Some AI CodeFix (LLM) | Suggestions | None | Deterministic edits first (`patch`), agent only for the rest |

- SonarQube is our baseline, not our pitch: pass/fail PR gate, clean-as-you-code, CPD, complexity, custom plugin rules ([research.md](research.md#sonarqube)). What we add: duplication by meaning below CPD thresholds, awareness of the existing solution, edit sites per entry point, the probe.
- "Isn't this still static analysis?" Mostly, yes, and we say so. The owner rejected generic static analysis (pitch table in [section 8](#8-pitch-lines-moved-from-roadmapmd)). The product is the owner's enforceable hygiene config; AST analysis is the engine.
- Mutation testing (Stryker) is planned, not built, so it is a gap we name, not a comparison we win ([rules.md](rules.md#planned-not-implemented)).
- Closest commercial match is LLM review with custom rules, "non-deterministic by design"; the paper OpenCodeReview, with "determinism" in its title, does not measure run-to-run consistency of its reviewer ([research.md](research.md#existing-tools)).

## 4. What we considered and decided against

| Option | Why not |
| :--- | :--- |
| An LLM in the verdict (reviewer or extension probe) | Judges reject it; T=0 plus a seed is not deterministic on hosted inference, and repeated review prompts at T=0 varied in a published study. LLMs only in `patch` and `reconfig` drafting, always rechecked ([determinism.md](determinism.md#why-there-is-no-llm-in-verify)) |
| Ranking SWE-bench patches | Python-only; does not show the owner's risk ([roadmap.md](roadmap.md#dropped-ideas-decisions-judges-may-ask-about)) |
| Agent-loop hooks (Claude Code PostToolUse/Stop) as the product | The brief is a merge gate; we ship skills for that loop instead |
| Slow-decay history chart; replayable benchmark of green-but-worse patches | Good evidence, cut for time |
| Text similarity or jscpd for duplicates | Planned only (DUP-007), not installed; text similarity misses reordered or renamed copies and fires on lookalikes. We compare conditions by truth table |
| Stryker (mutation testing) on changed lines | Planned (TST-002), not built; slow, not needed for the demo |
| Approach entropy and reuse ratio as score terms | Candidate metrics, not built; `w_entropy` is accepted in the config and ignored ([score.md](score.md#candidate-metrics-not-implemented)) |
| A plain duplication percentage or CRAP alone | CRAP alone scores two copies of a simple rule the same as one; we multiply by copy and edit sites |
| TypeScript 7 | No JS compiler API and dependency-cruiser rejects 7.0; we pin 6.0.2, the version ts-morph 28 bundles ([architecture.md](architecture.md#dependencies)) |
| `@ast-grep/napi` | Cannot run rule files; we call the `ast-grep scan` CLI on the snapshot |
| `npx` inside `verify` | Network and an unrelated `aicek` npm package; binaries come from `node_modules/.bin` |
| Publishing to npm | The name `aicek` on npm belongs to another project; the package is `ai-cek`, shipped as a tarball on GitHub Releases and a Docker image |
| LLM mining of rules in `reconfig` | Mining is deterministic (policies, layers, naming); the LLM only drafts from prose and its output must pass schema, type-check and self-tests, then a human accepts |
| Co-occurrence mining and a reference-package approach in `reconfig` | Not built; we found no tool that derives rules by role from one exemplar ("we found none", [research.md](research.md#rules-from-examples-prior-art)) |
| A heavier path trace for dynamic dispatch and DI | Under-approximate and declare it in `notChecked`, never guess ([rules.md](rules.md#what-these-methods-can-and-cant-see)) |
| Generic vendor rules as the product | The owner's rules for this project are the product, proposed from the repo and accepted by a human |

## 5. How we do it, with evidence

Every value is from the repo. Demo branch results are pinned by goldens and checked by `aicek/test/engine/e2e.test.ts`.

### DUP-001 and CHG-002: a second way to do the rule
- **What:** each condition becomes typed atoms (`o.ready` and `order.ready` are both `Order.ready`), comparisons are canonicalised, and equivalence to the policy body or its negation is checked by truth table (cap 12 atoms, else `notChecked`). A handler that doesn't reach the policy within 3 calls is CHG-002.
- **Evidence, `main..patch-b` (rerun here, `--plain`):**
  ```
  FAIL score=36 base=0 delta=+36 blocker=2 ...
  #1 BLOCKER CHG-002 canDispatch src/api.ts:5 (apiDispatch)
    msg: handler does not use the shared canDispatch
    why: inline `!o.ready || o.hold` == !canDispatch src/orders/policy.ts:3
    cost: 3 edit sites
    fix: if (!canDispatch(o)) return reject(o);
  ```
  The line is the condition node's AST position, not a text search. The finding also carries machine-readable `edits` for `patch` and SARIF.
- **Guard check:** `canDispatch(o) || true`, a result that is ignored, or work before the check are CHG-002 too. Golden `guard-bypass`: `src/api.ts:6` "handler calls canDispatch but ignores the result"; `src/batch.ts:6` "the canDispatch result can't change the outcome of `canDispatch(o) || true`"; `src/portal.ts:6` "dispatch(o) at src/portal.ts:7 runs before the canDispatch check".

### DUP-002: a drifted copy, proved by a test
- **What:** a copy that overlaps the policy but already disagrees. The first feasible disagreeing input is found, then a generated vitest file runs it in a throw-away copy and must fail with the predicted values; if it doesn't, the finding is dropped and `notChecked` says why.
- **Evidence, `patch-c`:** `src/api.ts:5` "condition copies canDispatch but already disagrees with it"; why "`!Order.ready` is equivalent to neither canDispatch nor !canDispatch"; input `{ hold: true, ready: true }`, "src/api.ts:5 dispatches, canDispatch rejects"; proof "confirmed by running .aicek/witness/3a607ec13b08.test.ts"; score 10.

### CHG-003: the probe and the owner's table
- **What:** inject the next requirement (`shippingLabel != null`) into the policy, run the requirement tests per entry point in an isolated copy, record PASS or FAIL, and compute the smallest set of sites that makes all pass. The rewrite is by AST and knows direction (allow or reject), so a reject-form copy gets `|| !(R)`, not `&& R`. Before it runs, a sanity check requires the tests to fail on the unmodified head.
- **Evidence (golden `patch-b`):** one edit at `src/orders/policy.ts:3` gives portal PASS, api FAIL, batch FAIL; sites needed 3. Injected text for the API copy: `(!o.ready || o.hold) || !((o).shippingLabel != null)`. Failure: "rejects a ready order without a label", expected rejected, got dispatched.

  | Tests after one edit | Portal | API | Batch | Sites needed |
  | :--- | :--- | :--- | :--- | :--- |
  | Patch A | PASS | PASS | PASS | 1 |
  | Patch B | PASS | FAIL | FAIL | 3 |

### Score
- **What:** `risk(m) = CRAP(m) x (1 + dup(m)) x sites(m)`, summed over changed functions. `CRAP = comp^2 x (1 - cov)^3 + comp`; flag threshold 30 (CHG-005).
- **Evidence:** Patch A: `apiDispatch` comp 2, CRAP 2, dup 0, sites 1, risk 2, twice, total **4**. Patch B: comp 3, CRAP 3, dup 1, sites 3, risk 18, twice, total **36**. Patch C: 8 + 2 = **10**. `architecture-drift` (naming branch): `OrderReports.state` comp 8, coverage 0, CRAP 72, plus `portalOrderReport` 12, total **84**. The report's `score.terms` lists each term, and the engine throws if `head` is not their sum.

### GATE-001 and the test checks: the gate polices its own fixer
- **What:** a path diff against the protected set (config, rule files, requirement tests, goldens, workflows) plus the config hash. Approval is the `aicek-approved` label added by a human, valid for that commit only; a new push removes it.
- **Evidence, `edit-config`:** `aicek.yml:11` "PR changes the gate's config; held until approved"; "removed policies.canDispatch.used_by.batch"; "canDispatch handlers checked: before portal, api, batch; after portal, api".
- **Tests:** `tests-weakened` gives TST-001 "assertion loosened ... toBe -> toBeDefined" (`tests/policy.spec.ts:13`), TST-001 "marked .skip" (`tests/portal.spec.ts:12`), TST-006 medium "makes no assertion" (`tests/release.spec.ts:6`), TST-005 low "1 changed line in releaseHold never run by a test".

### Determinism: measured
- **Mechanisms:** no LLM, network or clock; sorted paths; findings merged and sorted before numbering; fingerprints without line numbers; exact version pins, lockfile and image digest; `LC_ALL=C`, `TZ=UTC`; tests with `--pool=forks --maxWorkers=1 --no-file-parallelism`; facts cached per whole snapshot ([determinism.md](determinism.md#mechanisms)).
- **Evidence, `aicek perturb main..patch-b --runs 3 --no-tests --plain`, run on a fresh demo repo for these notes:**

  | run | variant | verdict | score | report hash | decision hash |
  | :--- | :--- | :--- | :--- | :--- | :--- |
  | 1-3 | exact rerun | FAIL | 36 | f0cc6e6c9524 (all three) | 02c24209b560 |
  | 4 | reformatted | FAIL | 36 | 19ca0e283909 | 02c24209b560 |
  | 5 | rebased onto a newer base | FAIL | 36 | 8a3f31ef7db4 | 02c24209b560 |
  | 6 | files and functions reordered | FAIL | 36 | 8fdaa27c08b7 | 02c24209b560 |
  | 7 | local variables renamed | FAIL | 36 | 1fb7e201c15a | 02c24209b560 |

  The report hash must differ on variants (lines and SHAs move); the decision hash (verdict, score, rule + severity + fingerprint multiset) must not. The three summary lines print `yes`. The earlier measured run is in [determinism.md](determinism.md#proving-it-in-the-demo).
- **Reports are goldens:** the expected `report.json` for all 7 demo branches is compared field by field in the suite; aicek also gates its own repo with a root `aicek.yml`.

### Speed on a real repo
- **Hono 4.13.23** (278 TS files, `--no-tests`): cold 37-41 s down to 20-23 s, warm rerun 17 s down to 1.0 s, identical output ([roadmap.md](roadmap.md#status)).
- **Tests:** 790 tests in 58 files, all passing (full suite on the `feat/naming` branch, 2026-11-29). Since PR #17 they run in CI on every PR.

## 6. Likely judge questions

1. **Why this score?** CRAP is a known change-risk metric (complexity against test coverage); alone it misses our risk, so we multiply by "is a copy" and "edit sites". Every function's term is in the report. The score ranks; blockers decide the gate. We could not confirm that "krab" meant CRAP ([challenge.md](challenge.md#open-questions-and-how-we-answered-them)).
2. **Why 36 and 4, are those numbers tuned?** They fall out of the formula on fixed handler shapes (comp 2 vs 3, one vs three sites); the goldens pin them. What matters is the ordering and the evidence, not the absolute value.
3. **False positives?** Possible, and documented: DUP-001 erases local names, so unrelated locals can line up, and `>=` as `!(<)` is wrong for NaN; calls are taken as pure ([rules.md](rules.md#what-these-methods-can-and-cant-see)). Mined rules also have false positives, hence the owner review. `gate.only_new` keeps old violations from blocking.
4. **What can't it see?** It lists it. Anything unsupported goes to `notChecked`, in the report and the PR comment: a decision that isn't a single condition, unknown direction, a guard inside a try or switch, more than 12 atoms, dynamic dispatch and DI. It says "not checked", never "pass".
5. **Other languages?** Not now. The facts extractor is ts-morph on TypeScript. The conventions engines (ast-grep, dependency-cruiser) are language-agnostic in principle, but only TypeScript and JavaScript are tested here. TODO: confirm before claiming ast-grep rules on other languages work in aicek.
6. **Cost and speed on a real repo?** Hono, 278 files, `--no-tests`: about 20-23 s cold, 1.0 s warm. With tests (coverage, probe), time depends on the repo's own test suite; TODO: no with-tests measurement on a large repo.
7. **How do rules get written?** By hand in `aicek.yml`, or `aicek reconfig` mines policies, layers and naming conventions deterministically, or drafts from prose with an LLM. A draft must type-check, parse and pass self-tests, and a human accepts it. The agent skills (`aicek skills install`) teach Claude Code, Codex and OpenCode to write and validate rules.
8. **Can an agent game it?** It is the case we designed for. Editing `aicek.yml`, rule files, requirement tests, goldens or workflows trips GATE-001; loosening or skipping tests trips TST-001; calling the policy and ignoring the answer trips CHG-002; `patch` reverts agent changes to protected files. Limit: GitHub can't tell a reviewer from a PR author with triage rights, so restrict who may label ([demo/workflow.yml](../demo/workflow.yml)).
9. **Why not an LLM?** Determinism is 30 of 100 points, and hosted inference varies even at T=0 ([determinism.md](determinism.md#why-there-is-no-llm-in-verify)). The model proposes (fixes, rule drafts), the gate decides.
10. **How does it fit CI?** The same command in a GitHub Actions job from a digest-pinned Docker image: SARIF upload, one sticky PR comment by the ai-cek app, an `aicek-approved` label reset on new commits. CI just reruns `verify` and confirms ([challenge.md](challenge.md#clarified-by-organizers)).
11. **Does it replace code review?** No, it takes over the mechanical part: consistent policy enforcement. Whether a requirement was understood, a name is meaningful, or an abstraction is right is out of scope, and the report says so ([research.md](research.md#what-human-review-delivers)).
12. **What does the owner have to write?** A policy (function, handlers that must use it, optionally the next requirement and its tests), layer and naming rules in ast-grep or dependency-cruiser. `reconfig` proposes the first draft from the repo.
13. **A big diff?** Diff mode checks changed files and their importers. Facts are cached per snapshot; Hono numbers above. TODO: no measurement on a large diff.
14. **What if the owner's policy has no tests per entry point?** The probe needs requirement tests per entry point. If they don't load or an entry point already passes, the probe is invalid, `probes` stays empty and the reason goes to `notChecked`; the static findings still stand.
15. **Isn't this just static analysis?** Mostly, and we say so. The owner rejected generic static analysis; ours checks the owner's rules for this project, on the diff, with rule IDs and evidence, and some rules run code.

## 7. Limits we state openly

From [rules.md](rules.md#what-these-methods-can-and-cant-see), [probe.md](probe.md#determinism-and-limits) and [roadmap.md](roadmap.md#status).

- **Static and syntax-level:** dynamic dispatch, reflection and DI are under-approximated; the report lists what isn't covered.
- **DUP-001 can miss an equivalence** (safe: the copy goes unreported): atoms are independent, arithmetic isn't normalised, same-shaped types in different files never match. It can also falsely match unrelated locals; the owner reviews.
- **Equivalence cap:** conditions up to 12 atoms; above that `notChecked`. Conditions with assignment, `++`, `delete`, `await` or `yield` aren't normalised.
- **CHG-002 guard check:** only the frame that calls the policy is checked; the branch direction isn't checked; any call receiving the subject before the guard counts as work; guards inside `try`, `switch` or nested blocks go to `notChecked`.
- **Probe:** needs requirement tests per entry point; declared limits are a decision that isn't a single condition, unknown direction, no subject, not injectable.
- **Coverage:** optional; without it CRAP equals complexity and the report says `coverage: not-measured`. A configured command that fails scores 0 % with COV-001.
- **Not built:** HTML report, jscpd, Stryker, mined co-occurrence rules, reference-package rules, entropy and reuse-ratio score terms.
- **Out of scope:** whether a requirement was understood, whether a name is meaningful, whether an abstraction is right.
- **Languages and perturb:** TypeScript only; `perturb` transforms only the TS files the range changes, and its variants are re-committed trees.
- **Patches are hand-written;** we can regenerate them with saved prompts if the organizers ask ([challenge.md](challenge.md#open-questions-and-how-we-answered-them)).

## 8. Pitch lines (moved from roadmap.md)

### Demo script, original outline
The step-by-step version is [section 2](#2-live-demo-script-5-7-minutes). The original outline, for reference: problem; PR A in CI (score 4, table all PASS); PR B in CI (score 36, annotations, owner's table, evidence); determinism with `perturb`; `patch -B` on B (score 36 to 4); `edit-config` held by GATE-001; extensibility (add one ast-grep rule live); limits; more cases (`tests-weakened`, `guard-bypass`, `architecture-drift`).

### Pitch points
- **"Isn't this still static analysis?"** Mostly, and we say so. The owner rejected *generic* static analysis.

  | Generic static analysis | aicek |
  | :--- | :--- |
  | Vendor rules, the same for every project | The owner's rules for this project, versioned in the repo |
  | Whole-repo warning list | Pass/fail on the diff, with rule ID and evidence |
  | Rules written by hand | Rules also proposed from the repo itself; the owner accepts them |
  | No architecture intent | The owner's policies and layers checked against the actual code |

  Some rules also run code (the probe). Line: "AST analysis is the engine, not the product. The product is the owner's enforceable hygiene config."
- **Your own agent or ours:** the skills (`aicek skills install`) teach Claude Code, Codex, OpenCode the loop verify, fix the cause, rerun; `patch --agent` is the built-in option. The gate stays deterministic whichever agent writes the code.
- **On top of SonarQube** ([research.md](research.md#sonarqube)): duplication by meaning below CPD thresholds; awareness of the existing solution; edit sites per entry point; the probe.
- **A non-deterministic generator, a deterministic evaluator** (AlphaEvolve, GenProg): the AI proposes, the gate decides, and it polices its own fixer.
- Vocabulary judges know: *architecture fitness functions*, *harness engineering*.
