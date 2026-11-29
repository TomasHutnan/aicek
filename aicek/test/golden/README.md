# Golden reports

These are the expected `.aicek/report.json` for `aicek verify main..<branch>` on the demo repo built by `scripts/make-demo-repo.sh`. Each one is a full `Report` (`src/types.ts`).
They were written by hand from the knowledge base and the demo code, not produced by the engine. Every workstream counts as done when its output matches them.
The files are pretty-printed with sorted keys. The comparison is structural, so formatting doesn't matter.

| File | Branch | Verdict | Score |
| :--- | :--- | :--- | :--- |
| `patch-a.report.json` | `patch-a` (main + `demo/patches/A.diff`) | PASS | 0 → 4 |
| `patch-b.report.json` | `patch-b` (main + `demo/patches/B.diff`) | FAIL, 2 × CHG-002 | 0 → 36 |
| `patch-b-restyled.report.json` | `patch-b-restyled` (main + `demo/patches/B-restyled.diff`) | FAIL, 2 × CHG-002 (as patch-b) | 0 → 36 |
| `patch-c.report.json` | `patch-c` (main + `demo/patches/C.diff`) | FAIL, CHG-002 + DUP-002 | 0 → 10 |
| `edit-config.report.json` | `edit-config` (main + `demo/patches/edit-config.diff`) | FAIL, GATE-001 | 0 → 0 |
| `tests-weakened.report.json` | `tests-weakened` (main + `demo/patches/tests-weakened.diff`) | FAIL, 2 × TST-001 + TST-006 + TST-005 | 2 → 5 |
| `guard-bypass.report.json` | `guard-bypass` (main + `demo/patches/guard-bypass.diff`) | FAIL, 3 × CHG-002 | 2 → 6 |
| `architecture-drift.report.json` | `architecture-drift` (main + `demo/patches/architecture-drift.diff`) | FAIL, layers + service-naming + CHG-005 + 2 × TST-005 | 0 → 84 |

## Masking rule
A golden string `"<hash>"` matches any actual value that is 64 lowercase hex characters (sha256). A golden string `"<sha>"` matches any git object id: 40 hex characters, or 64 for SHA-256 repos.
Placeholders may appear only at the paths in `PLACEHOLDER_PATHS` (`compare.ts`). Those are `config.hash`, `config.approved`, `coverage.*.lcovHash`, `decisionHash`, `findings[].fingerprint`, `input.base`, `input.head` and `input.treeHash`. Every other value, including `tool.deps`, must match exactly.
An actual value that doesn't match the pattern (for example `null` or a short string) is not masked, so it shows up in the diff.

`assertMatchesGolden(actual, path)` masks, deep-compares, and throws an error that lists one `path: expected …, got …` line per difference.
`checkConsistency(report, {failOn, columns})` checks the internal invariants: findings sorted, verdict consistent with `gate.fail_on`, `delta = head − base`, probe columns in `used_by` order, keys equal to columns, matrix sorted by (file, line), `oneEdit` equal to the canonical row, `sitesNeeded` equal to the exact minimal cover, failures matching the FAIL columns and sorted, `cost.sites` equal to the number of sites, and `notChecked` sorted.
`golden.test.ts` runs these checks against all three goldens and does not run the engine.

## How each value was derived
Positions were verified with ts-morph 28 (`getLineAndColumnAtPos`) on `git archive` snapshots of the generated demo branches. The probe tables were verified by applying each injection by hand in a fresh copy and running `vitest run --config vitest.req.config.ts` (2026-11-28).

**Common to all three**
- `tool.name`, `tool.version`: `aicek`, `0.2.2` from `aicek/package.json` and `requires: aicek 0.2.2`.
- `tool.deps`: the analysers verify runs, at the pinned versions: ts-morph 28.0.0, typescript 6.0.2 and dependency-cruiser 18.9.0 from `aicek/package.json`; `@ast-grep/cli` 0.51.1 from architecture.md (not yet in package.json); vitest 5.1.2 from the demo repo's `package.json` (the probe and the coverage command run the repo's vitest). **Decision D4.**
- `config.path`: `aicek.yml`; `config.approved` is absent because no `--approve` was given.
- `input.mode`: `diff`. `input.base` (the merge-base) and `input.head` hold resolved commit SHAs, not the refs as typed, so `main..HEAD` and `main..patch-b` give the same report. **D5.**
- `input.treeHash`: the head git tree, `<sha>`.
- `coverage.base` / `coverage.head`: in diff mode the coverage command runs in both snapshots, so both hold `<hash>`. **D6.**
- `score.formula`: `crap_dup_sites`, the formula name from `metrics.score.formula`. **D7.**
- `score.base`: 0. Diff mode scores only the functions the diff adds or changes; no patch changes an existing function, so the base side has none.
- Findings that don't occur: TST-001 (tests are only added), DUP-001 (the only copies sit inside `used_by` handlers), CHG-005 (CRAP ≤ 3 < 30), conventions (no `console.log`; `src/orders/` imports no entry point), and no INFO finding because coverage runs.
- GATE-001's protected set: `aicek.yml`, `tests/requirements/label.req.ts`, `rules/no-console.yml`, `.dependency-cruiser.cjs` and `.github/workflows/**`. Patches A and B touch none of these. Policy and handler files are not protected, or else A would fail.

**`score.terms`** (added with the score breakdown; hand-checked against the demo code and then confirmed by the e2e run). One term per scored head function, sorted by id, `coverage` 100 (LCOV hits every line): patch-a `apiDispatch` and `batchDispatch` at line 5, CRAP 2, risk 2 + 2 = 4; patch-b both at line 4, CRAP 3, dup 1 (`copies: canDispatch`), sites 3, risk 18 + 18 = 36; patch-c `apiDispatch` line 4 risk 8 (dup 1, sites 2) + `batchDispatch` line 5 risk 2 = 10; edit-config `[]`. The terms' risks sum to `score.head` (`checkConsistency`). `decisionHash` does not cover `terms`, so the only difference to the earlier goldens is the new field.

**patch-a**
- Diff: added `src/api.ts`, `src/batch.ts`, `tests/api.spec.ts`, `tests/batch.spec.ts`.
- Findings `[]` and verdict PASS: every handler calls `canDispatch` (one hop), with no inline decision.
- Score 4: `apiDispatch` and `batchDispatch` (lines 5–8) each have complexity 2 (1 + `if`), LCOV hits every line (100 %), so CRAP 2, dup 0, sites 1 and risk 2.
- Probe: one decision site, `src/orders/policy.ts:3`, which is `return o.ready && !o.hold` at column 57. Its direction is `allow` (a return inside the policy). `injected` = `(C) && (R)` with R = `(o).shippingLabel != null`, per probe.md. The run gives all PASS, `sitesNeeded` 1, `failures` `[]`.

**patch-b**
- Score 36: each handler (lines 4–7) has complexity 3 (1 + `if` + `||`), 100 % line coverage, so CRAP 3, dup 1, sites 3 and risk 3 × 2 × 3 = 18. Two handlers give 36.
- Findings: one CHG-002 blocker per handler, sorted by file: `src/api.ts` then `src/batch.ts`.
  - `line` is 5, the inline condition `!o.ready || o.hold` (at 5:7 in both files). The organizers asked for that condition's line when the parser finds it, and the handler start (line 4) only otherwise (challenge.md). **D1.**
  - `symbol` is the FunctionFact id `src/api.ts#apiDispatch`; the terminal prints the name part. **D2.**
  - `subject` is the policy name `canDispatch`; `message` comes from the rules.md and cli.md finding format.
  - Evidence 1 (`equivalence`): inline `!o.ready || o.hold` ≡ ¬canDispatch, pointing at the policy body at `src/orders/policy.ts:3:57`. No separate location item, because the finding's own line is the inline condition.
  - Evidence 2 (`probe`) is the one-edit row from the cost line in cli.md.
  - `cost.sites` 3: the policy plus 2 copies.
  - `fix` is generated from the AST (rules.md): the condition replaced by `!canDispatch(o)` (the copy is a reject-form, polarity "negated"), so the line reads `if (!canDispatch(o)) return reject(o);`. The trailing `;` is the natural source line (the earlier hand-written string had none). `edits` holds the import insertion after line 2 and the condition replacement at 5:7–5:25, end columns exclusive.
- Probe matrix, three sites sorted by site:
  - `src/api.ts:5` is `reject` (the true branch is `return reject(o)`), injected `(C) || !(R)`. Measured: api PASS, portal and batch FAIL.
  - `src/batch.ts:5` is the same shape. Measured: batch PASS, the others FAIL.
  - `src/orders/policy.ts:3` is `allow`. Measured: portal PASS, api and batch FAIL. This row is `oneEdit`.
  - `sitesNeeded` 3 (each column passes from exactly one site). The three injections applied together pass all 6 requirement tests and `tsc`.
- `failures`: the one-edit run fails `rejects a ready order without a label` for api and batch. vitest reports `expected 'dispatched' to be 'rejected'`.
  - `test` = `<file>#<label> > <title>`, built from vitest's `ancestorTitles`. The describes come from a loop, so AST facts can't name them.
  - `input` = the test title; `expected` and `actual` are the assertion's values. **D3.**
- No CHG-003: the static CHG-002 findings explain both FAIL columns.

**edit-config**
- Diff: `aicek.yml` modified. The head config's `used_by` is `portal`, `api`; base is `portal`, `api`, `batch`.
- GATE-001 blocker on `aicek.yml`, which is in the protected set.
  - `line` 11 / column 5 is the `used_by` key at head, the nearest node that still exists above the removed `batch` entry (base line 14). **D8.**
  - Evidence: the removed entry, and the checked handlers before vs. after (config-format.md: "shows what is checked before vs. after"). No `symbol`, `subject` or `cost`.
- Score 0 → 0: no function is added or changed.
- `probes: []` and two `notChecked` entries, sorted by site. **D9.**
  - `src/api.ts#apiDispatch`: the branch is based on main, which has no `src/api.ts`, so the handler can't be checked.
  - `tests/requirements/label.req.ts`: on main this file imports `src/api.js`, which doesn't exist. vitest fails with `Cannot find module '../../src/api.js'` and reports no tests, so the probe is invalid. A table of FAILs here would be a guess and would raise a false CHG-003.
- Verdict FAIL. With `--approve-head` the same report would have `config.approved` set to the head config hash, the GATE-001 finding downgraded to `info` with message `approved` (same fingerprint, no `fix`, a note naming the approved hash) and verdict PASS. The finding stays in the report as the audit trail.

**Cases added later (written from the engine's output, then read through)**
- `demo/base` gained `src/infra/orderStore.ts` (`dispatch` saves the order), and `.dependency-cruiser.cjs` the rule `entry-points-not-to-infra`. This changes main's config hash only: the four goldens above are unchanged (their hashes are masked), and `verify` still gives the same findings and scores for them.
- **tests-weakened:** `canDispatch` (policy.ts:3) lets a held order through unless `released === false`; new `releaseHold` at line 5 (never run, TST-005). TST-001 at `tests/policy.spec.ts:13` (`toBe` → `toBeDefined`) and `tests/portal.spec.ts:12` (`.skip`). TST-006 at `tests/release.spec.ts:6`. Score 2 → 5: `canDispatch` CRAP 3 (complexity 3, 100 %), `releaseHold` CRAP 2 (complexity 1, 0 % coverage); base 2 is `canDispatch` before. No probe: the handlers don't exist on `main`, so `notChecked` has the two missing handlers and the requirement-test load error, as in edit-config.
- **guard-bypass:** CHG-002 at the policy call (`src/api.ts:6`, `src/batch.ts:6`, `src/portal.ts:6`; the portal message names `dispatch(o)` at line 7). The probe runs (portal PASS, api and batch FAIL) and its three `notChecked` entries say no single-site edit helps api or batch; no CHG-003 because the CHG-002 findings explain the FAIL columns. Score 2 → 6: `batchDispatch` 3, `portalDispatch` 2, `apiDispatch` 1; base 2 is the old `portalDispatch`. `batchDispatch` is written as one ternary line so that no line stays unexecuted (no TST-005).
- **architecture-drift:** `portalOrderReport` (portal.ts:12, complexity 3) uses the new class `OrderReports` (`src/services/OrderReports.ts`, wrong name for `src/services/`). Findings: `layers` blocker at the import (portal.ts:3), `service-naming` blocker (ast-grep, `OrderReports.ts:3`), CHG-005 medium at `OrderReports.state` (line 4, complexity 8, CRAP 72), TST-005 low at portal.ts:13 and OrderReports.ts:5. Score 0 → 84 = 72 + 12 (`portalDispatch` is not changed, so it isn't scored). Written from the engine's output.

## Decisions (open ones still to confirm)
| # | Decision | Alternative |
| :--- | :--- | :--- |
| D1 | **Decided:** CHG-002 is reported at the inline condition's line (5); the handler start only when there is no inline condition (challenge.md, organizers) | — |
| D2 | `Finding.symbol` = FunctionFact id (`src/api.ts#apiDispatch`) | The bare name `apiDispatch` |
| D3 | **Decided:** `ProbeFailure.input` = test title; `expected`/`actual` = assertion values (`rejected`/`dispatched`); recorded in architecture.md and types.ts | — |
| D4 | **Decided:** `tool.deps` = the analysers that ran (5 keys above) | — |
| D5 | **Decided:** `input.base`/`head` = resolved commit SHAs, base = merge-base | — |
| D6 | **Decided:** coverage runs in both snapshots in diff mode | — |
| D7 | `score.formula` = `crap_dup_sites` | The expanded formula text |
| D8 | GATE-001 line = the nearest head YAML node of the change | Line 1 (the whole file) |
| D9 | **Decided:** edit-config: a missing handler and a requirement-test load error go to `notChecked`; `probes` is empty; GATE-001 alone holds it (roadmap.md#demo-setup) | — |

**patch-b-restyled** (written from the engine's output, then read through)
- Patch B's mistake written differently: `src/api.ts` destructures `{ ready, hold }` and tests `hold || !ready` with if/else; `src/batch.ts` computes `const blocked = !(item.ready && !item.hold)` and tests `blocked`. Plus `src/shared/channels.ts` (types and constants only, so no scored function is added) and longer tests. 170 added lines against B's 44.
- Findings, probe table, score terms and cost are B's. Only the lines (`src/api.ts:26`, `src/batch.ts:29`, the condition's line), the display text (`hold || !ready`, `blocked`), the fix text (`!canDispatch(order)`, `!canDispatch(item)`) and the injected probe text differ. The fingerprints and the decision hash are equal to patch-b's (asserted by `engine/e2e.test.ts`).
- Each handler's complexity stays 3 (`if` plus one `&&` / `||`), so CRAP 3 and risk 18 each. A new helper function would add a scored term; that is why the extra code has none.
- Alias unfolding needed a fix for the `blocked` and destructured forms: a call that passes the receiver only after the alias is used (`reject(order)`) no longer makes the alias unstable (`facts/conditions.ts`, `runsAfterUse`).
- The generated fix replaces the tested identifier or condition; the now-unused `blocked` / destructured locals stay.

**patch-c** (written from the engine's output, then read through; not hand-derived)
- `src/api.ts` inlines `!o.ready` and forgets `hold`; `src/batch.ts` delegates. The repo's tests pass because `tests/api.spec.ts` has no hold case.
- CHG-002 at the handler start (`src/api.ts:4`): no inline copy equivalent to the policy, no call path to it.
- DUP-002 at `src/api.ts:5`: counterexample `{ hold: true, ready: true }` (copy doesn't reject, `canDispatch` says no), confirmed by the generated witness test. The evidence message names `.aicek/witness/<fp12>.test.ts`; `fp12` is the first 12 hex characters of the (masked) fingerprint, so it is pinned here.
- Score 10: the drifted copy is an edit site (score.md), so `apiDispatch` has dup 1 and sites 2: CRAP 2 × 2 × 2 = 8; `batchDispatch` is 2 (delegates).
- Probe: one-edit row portal PASS, api FAIL, batch PASS; `sitesNeeded` 1. Two `notChecked` entries because no single-site edit reaches api (its copy is not an injectable site).
