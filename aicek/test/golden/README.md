# Golden reports

These are the expected `.aicek/report.json` for `aicek verify main..<branch>` on the demo repo built by `scripts/make-demo-repo.sh`. Each one is a full `Report` (`src/types.ts`).
They were written by hand from the knowledge base and the demo code, not produced by the engine. Every workstream counts as done when its output matches them.
The files are pretty-printed with sorted keys. The comparison is structural, so formatting doesn't matter.

| File | Branch | Verdict | Score |
| :--- | :--- | :--- | :--- |
| `patch-a.report.json` | `patch-a` (main + `demo/patches/A.diff`) | PASS | 0 → 4 |
| `patch-b.report.json` | `patch-b` (main + `demo/patches/B.diff`) | FAIL, 2 × CHG-002 | 0 → 36 |
| `edit-config.report.json` | `edit-config` (main + `demo/patches/edit-config.diff`) | FAIL, GATE-001 | 0 → 0 |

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
- `tool.name`, `tool.version`: `aicek`, `0.1.0` from `aicek/package.json` and `requires: aicek 0.1.0`.
- `tool.deps`: the analysers verify runs, at the pinned versions: ts-morph 28.0.0, typescript 6.0.2 and dependency-cruiser 18.9.0 from `aicek/package.json`; `@ast-grep/cli` 0.51.1 from architecture.md (not yet in package.json); vitest 5.1.2 from the demo repo's `package.json` (the probe and the coverage command run the repo's vitest). **Decision D4.**
- `config.path`: `aicek.yml`; `config.approved` is absent because no `--approve` was given.
- `input.mode`: `diff`. `input.base` and `input.head` hold the resolved commit SHAs, not the refs as typed, so `main..HEAD` and `main..patch-b` give the same report. **D5.**
- `input.treeHash`: the head git tree, `<sha>`.
- `coverage.base` / `coverage.head`: in diff mode the coverage command runs in both snapshots, so both hold `<hash>`. **D6.**
- `score.formula`: `crap_dup_sites`, the formula name from `metrics.score.formula`. **D7.**
- `score.base`: 0. Diff mode scores only the functions the diff adds or changes; no patch changes an existing function, so the base side has none.
- Findings that don't occur: TST-001 (tests are only added), DUP-001 (the only copies sit inside `used_by` handlers), CHG-005 (CRAP ≤ 3 < 30), conventions (no `console.log`; `src/orders/` imports no entry point), and no INFO finding because coverage runs.
- GATE-001's protected set: `aicek.yml`, `tests/requirements/label.req.ts`, `rules/no-console.yml`, `.dependency-cruiser.cjs` and `.github/workflows/**`. Patches A and B touch none of these. Policy and handler files are not protected, or else A would fail.

**patch-a**
- Diff: added `src/api.ts`, `src/batch.ts`, `tests/api.spec.ts`, `tests/batch.spec.ts`.
- Findings `[]` and verdict PASS: every handler calls `canDispatch` (one hop), with no inline decision.
- Score 4: `apiDispatch` and `batchDispatch` (lines 5–8) each have complexity 2 (1 + `if`), LCOV hits every line (100 %), so CRAP 2, dup 0, sites 1 and risk 2.
- Probe: one decision site, `src/orders/policy.ts:3`, which is `return o.ready && !o.hold` at column 57. Its direction is `allow` (a return inside the policy). `injected` = `(C) && (R)` with R = `(o).shippingLabel != null`, per probe.md. The run gives all PASS, `sitesNeeded` 1, `failures` `[]`.

**patch-b**
- Score 36: each handler (lines 4–7) has complexity 3 (1 + `if` + `||`), 100 % line coverage, so CRAP 3, dup 1, sites 3 and risk 3 × 2 × 3 = 18. Two handlers give 36.
- Findings: one CHG-002 blocker per handler, sorted by file: `src/api.ts` then `src/batch.ts`.
  - `line` is 4, the handler's name node (`apiDispatch` at 4:17), as in cli.md's target output. **D1.**
  - `symbol` is the FunctionFact id `src/api.ts#apiDispatch`; the terminal prints the name part. **D2.**
  - `subject` is the policy name `canDispatch`; `message` comes from the rules.md and cli.md finding format.
  - Evidence 1 (`location`) is the inline condition `!o.ready || o.hold` at `src/api.ts:5:7` / `src/batch.ts:5:7`.
  - Evidence 2 (`equivalence`) is ≡ ¬canDispatch, pointing at the policy body at `src/orders/policy.ts:3:57`.
  - Evidence 3 (`probe`) is the one-edit row from the cost line in cli.md.
  - `cost.sites` 3: the policy plus 2 copies.
  - `fix` is copied verbatim from `policies.canDispatch.fix`.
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
  - `tests/requirements/label.req.ts`: on main this file imports `src/api.js`, which doesn't exist. vitest fails with `Cannot find module '../../src/api.js'` and reports no tests, so the experiment is invalid. A table of FAILs here would be a guess and would raise a false CHG-003.
- Verdict FAIL. With `--approve-head` the same report would have `config.approved` set, no GATE-001 and verdict PASS.

## Decisions taken here (to confirm)
| # | Decision | Alternative |
| :--- | :--- | :--- |
| D1 | CHG-002 is reported at the handler start (line 4), with the inline condition (line 5) as evidence. This follows the cli.md and rules.md examples and the roadmap demo facts | rules.md prose: "an inline condition gets its own line" (line 5) |
| D2 | `Finding.symbol` = FunctionFact id (`src/api.ts#apiDispatch`) | The bare name `apiDispatch` |
| D3 | `ProbeFailure.input` = test title; `expected`/`actual` = assertion values (`rejected`/`dispatched`) | The types.ts examples `order without shippingLabel` / `reject` (not derivable mechanically) |
| D4 | `tool.deps` = the analysers that ran (5 keys above) | All of aicek's dependencies, or only aicek's own (no demo vitest) |
| D5 | `input.base`/`head` = commit SHAs | The refs as typed (`main`, `patch-b`) |
| D6 | Coverage runs in both snapshots in diff mode | Skip base when it has no scored functions (`base` absent) |
| D7 | `score.formula` = `crap_dup_sites` | The expanded formula text |
| D8 | GATE-001 line = the nearest head YAML node of the change | Line 1 (the whole file) |
| D9 | edit-config: a missing handler and a requirement-test load error go to `notChecked`; `probes` is empty | Run the probe anyway (all FAIL, CHG-003), or base `edit-config` on `patch-b` |
