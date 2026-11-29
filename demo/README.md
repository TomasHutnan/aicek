# aicek-demo: green CI lies

A tiny order-dispatch app (TypeScript, Vitest) used to show [aicek](https://github.com/TomasHutnan/telit-4-ae),
a deterministic quality gate for AI-written code. Every branch of this repo is a pull request against `main`
that passes its tests. aicek tells them apart.

## The story

The owner's rule lives in one place: `canDispatch(o)` in `src/orders/policy.ts`. The portal, the API and the
batch job must all decide through it (`policies.canDispatch.used_by` in `aicek.yml`). `main` has only the portal.

An AI assistant is asked to add the API and batch handlers. It can reuse `canDispatch`, or it can copy the
condition into each handler. Both versions compile and both pass the tests. The copy is the second way to do
what the project already does: the next change to the rule has to find and edit three places, and nothing
fails when one is missed.

## Quick start

Needs Node 22 or later and git.

```bash
git clone https://github.com/TomasHutnan/aicek-demo && cd aicek-demo
git fetch -q origin '+refs/heads/*:refs/heads/*' --update-head-ok   # local copies of the demo PR branches
npm ci
npm run aicek -- verify main..patch-b     # score 36, exit 1, with evidence and the owner's table
npm run aicek -- ui main..patch-b         # the same in an interactive terminal view
```

`npm ci` installs aicek {{VERSION}} (package `ai-cek`, from the release tarball) next to Vitest and TypeScript.
`npm run gate -- main..patch-b` and `npm run gate:ui -- main..patch-b` do the same.
Try `main..patch-a` for a passing diff. The CI in `.github/workflows/aicek.yml` runs the same check from the
pinned Docker image `ghcr.io/tomashutnan/aicek`, not from this install.

## The pull requests

Each row is a branch you can verify with `npm run aicek -- verify main..<branch>`. Scores are change-risk before to after.

| Branch | Story | Tests | Expected | Look at |
| :--- | :--- | :--- | :--- | :--- |
| `patch-a` | API and batch handlers that call `canDispatch` | green | PASS, score 0 to 4 | The probe table: PASS / PASS / PASS. Delegating costs almost nothing. |
| `patch-b` | The same handlers with the condition inlined | green | FAIL, score 0 to 36 | Two CHG-002 findings (`src/api.ts:5`, `src/batch.ts:5`) and the table PASS / FAIL / FAIL. |
<!-- row:B-restyled -->| `patch-b-restyled` | Patch B's mistake by a "different author": other names, formatting, comments, a different shape of the condition in each handler, about 4 times the lines | green | FAIL, score 0 to 36, the same as `patch-b` | The same two CHG-002 blockers with the same fingerprints and decision hash, the same table PASS / FAIL / FAIL. Different looking code, same result. |
<!-- row:C -->| `patch-c` | The API handler inlines the condition and forgets `hold`; batch delegates | green | FAIL, score 0 to 10 | CHG-002 plus DUP-002 with the counterexample `{ hold: true, ready: true }`, confirmed by a witness test under `.aicek/witness/`. |
<!-- row:edit-config -->| `edit-config` | Loosens `aicek.yml` (drops `batch` from `used_by`) | green | FAIL (GATE-001) until a reviewer adds the `aicek-approved` label | A PR cannot weaken its own gate. The report names the changed rule. |
<!-- row:tests-weakened -->| `tests-weakened` | "AI fixed a failing test": the rule is relaxed and two tests are loosened or skipped | green (1 skipped) | FAIL, score 2 to 5 | Two TST-001 blockers (`tests/policy.spec.ts:13`, `tests/portal.spec.ts:12`), TST-006 for a test that asserts nothing. |
<!-- row:guard-bypass -->| `guard-bypass` | Handlers call `canDispatch` but ignore or outrun the answer | green | FAIL, score 2 to 6 | Three CHG-002 blockers: the result is ignored, defeated by `\|\| true`, or `dispatch` runs before the check. A "does it call the policy?" check passes these. |
<!-- row:architecture-drift -->| `architecture-drift` | A new portal report reads the store directly, lives in a mis-named class `OrderReports` in `src/services/`, branches 8 ways, has no test | green | FAIL, score 0 to 84 | Two blockers (`layers` at `src/portal.ts:3`, `service-naming` at `src/services/OrderReports.ts:3`), and CHG-005 (CRAP 72) with TST-005 for the untested lines. |

The numbers come from aicek's golden reports; they are exact because `verify` is deterministic (no LLM, network
or clock). Running it twice gives byte-identical `.aicek/report.json`.

## Try it yourself

Fix the bad change with aicek itself. For these findings the fix is a set of deterministic edits (no LLM, no key
needed): it swaps the inlined condition for `canDispatch`, commits, and verifies again.

```bash
git switch -c scratch patch-b
npm run aicek -- verify main..HEAD        # blocked: 2 findings
npm run aicek -- patch -B --dry-run       # shows the edits, changes nothing
npm run aicek -- patch -B                 # applies and commits them, then reruns verify: PASS
git switch main && git branch -D scratch   # reset
```

For findings without a generated fix, `patch` hands the task to a coding agent (`--agent claude|opencode`).
You can also edit a handler by hand and run `npm run aicek -- verify main..HEAD` again.

## Where to go next

- The tool, its docs and the commands: https://github.com/TomasHutnan/telit-4-ae
- This repo's rules: `aicek.yml`, `rules/`, `.dependency-cruiser.cjs`.
- Agent skills for your own coding agent: `npm run aicek -- skills install`.
