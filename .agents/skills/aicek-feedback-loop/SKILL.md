---
name: aicek-feedback-loop
description: Use when you change code in a repo that has an aicek.yml (the aicek quality gate), when `aicek verify` fails or CI shows an aicek verdict, or before you commit or open a PR there. Runs aicek verify, reads its plain output, fixes the cause (delegate to the policy function, never copy it), reruns until PASS, and reports what aicek could not check.
---

# aicek feedback loop

aicek is a deterministic gate: same code and config, same verdict, no LLM. Tests can be green while a change adds a second copy of a business rule; aicek catches that. CI runs the same command, so fix locally what CI would block.

## Loop
1. Commit your change on a branch (diff mode needs commits). Then run:
   `aicek verify --plain main..HEAD` (use the repo's base branch; `aicek verify --plain` alone checks the working tree).
   Add `--no-probe` for a fast static run while iterating. Run it once without before you finish.
2. Read the output ([contract below](#plain-output-contract)). Exit 0 = PASS, 1 = FAIL, 2 = tool or config error (see Exit 2).
3. For each finding, in order `#1`, `#2`, ...: read `why`, `input`, `proof` and `fix`, open `file:line`, fix the cause (rules below).
4. If a finding has `edits` in `.aicek/report.json`, apply it deterministically: `aicek patch -n1 --agent none` (needs a clean tree, the same HEAD as the last verify, commits one fix per finding). Preview first with `aicek patch -n1 --agent none --dry-run`. `aicek patch -B --agent none` fixes every blocker that has edits.
5. Commit, rerun step 1. Stop at PASS, or when only findings you must not fix remain (below).

The same gate is also available as MCP tools (`verify`, `explain`, `config`) when the repo registers `aicek mcp`; the result equals `aicek verify` (same report hash).

## Fix the cause
- A handler reimplements a policy (`CHG-002`, `DUP-001`, `DUP-002`): replace the inline condition with a call to the policy function named in the finding (`subject`), using its verdict as the guard. Never copy its condition, never "fix" a drifted copy by editing the copy to match. Add the import if missing.
- `CHG-002` "ignores the result" / "runs before the check": keep the call, make its result decide, and move work on the subject after it.
- `CHG-003` (the probe shows an entry point the policy edit does not reach): run `aicek probe --site <file:line>` (site from `PROBE ... edit=` or the finding) to see which entry point fails and with which test. Fix by routing that entry point through the policy.
- `CON`/convention findings (ast-grep, dependency-cruiser): fix the code to the rule, not the rule.
- `TST-005/006`, `CRAP`/`COV-001`: add a test that asserts behaviour; do not add an empty one.

## Never do this to get a PASS
- Edit `aicek.yml`, a rule file, a requirement test (`*.req.ts`), `rules/**`, a golden file or any path the finding lists as protected. `GATE-001` blocks it and only a human clears it.
- Weaken tests: removing or loosening an assertion, `skip`/`only`/`todo` (`TST-001` blocks it).
- Pass `--approve-head`, `--approve <hash>`, or add the `aicek-approved` label. That is the human's decision.
- Use `--no-tests` or `--no-probe` to hide a coverage or CHG-003 problem, or lower `--fail-on`. They are for speed only; say so if you used them.
- Re-run until a flaky-looking result changes. Output is deterministic: a different result means the input changed.

If the right fix needs a config change (a new policy, a rule that is wrong), stop and tell the human what to change and why. See skill `aicek-rules`.

## Plain output contract
```
FAIL score=36 base=0 delta=+36 blocker=2 high=0 medium=0 low=0 info=0 range=30517a2..0e7dd53 config=aicek.yml@f0e8 version=0.2.1

#1 BLOCKER CHG-002 canDispatch src/api.ts:5 (apiDispatch) fp=bec5
  msg: handler does not use the shared canDispatch
  why: inline `!o.ready || o.hold` == !canDispatch src/orders/policy.ts:3
  cost: 3 edit sites
  fix: if (!canDispatch(o)) return reject(o);
```
- Line 1: `PASS|FAIL`, score (lower is better), `base`, `delta`, counts per severity (`blocker > high > medium > low > info`), range, config hash, version. `FAIL` = a blocker (or the `gate.fail_on` level) is present.
- `#N SEVERITY RULE subject file:line (symbol) fp=<4 hex>`: `file:line` is one token from the AST. Number N is only valid for this run; the fingerprint (`fp`) is stable across moves and reformatting.
- Indented lines: `msg`, `why` (evidence), `input` (counterexample), `proof` (a witness test that was run), `cost`, `fix` (generated code). Lines can be absent.
- Blocks `PROBE` (the owner's table: portal/api/batch PASS or FAIL after one edit at the policy, `sites_needed`), `NOT_CHECKED N` (limits), `SCORE`, then the last two lines `REPORT .aicek/report.json ...` and `NEXT ...`.

## More detail: `.aicek/report.json`
Canonical JSON written on every verify. Useful fields: `findings[].{rule,severity,file,line,symbol,fingerprint,message,evidence,fix,edits,cost}`, `notChecked[]`, `probes`, `score.{head,base,delta}`, `verdict`, `input.treeHash`. Read it with `node -e` or `jq`; never edit it. More: [reference.md](reference.md).

## Report honestly
Finish with: the verdict and score, the findings you fixed (rule, file), the findings you left and why, and every `NOT_CHECKED` entry in plain words (for example "CHG-003 was skipped because tests were not run"). A limit is not a pass: say what was not verified.

## Exit 2
One line `aicek: ...` on stderr. Common causes: `requires: aicek X` does not match the installed version; invalid `aicek.yml` (the message has file and line); base ref not found (`git fetch` it, CI needs `fetch-depth: 0`); `node_modules` missing so coverage or the probe cannot run (`npm ci`). Run `aicek config` to validate the config alone. Do not work around it by editing the config.

## Worked example (demo repo, Patch B)
Tests are green, but the new API and batch handlers inline the condition.
```
$ aicek verify --plain main..HEAD          # exit 1: FAIL score=36, #1 CHG-002 src/api.ts:5, #2 CHG-002 src/batch.ts:5
PROBE canDispatch edit=src/orders/policy.ts:3 sites_needed=3 portal=PASS api=FAIL batch=FAIL
```
Cause: `if (!o.ready || o.hold) return reject(o);` repeats `canDispatch`. Fix: delegate.
```
$ aicek patch -B --agent none
fixed   #1 CHG-002 src/api.ts:5 (fp bec51525)  7da721d (edits)
fixed   #2 CHG-002 src/batch.ts:5 (fp 742604a0)  0f6af52 (edits)
verify  PASS  score 4  0 selected finding(s) remain
$ aicek verify --plain main..HEAD          # exit 0
PASS score=4 base=0 delta=+4 blocker=0 ...
PROBE canDispatch edit=src/orders/policy.ts:3 sites_needed=1 portal=PASS api=PASS batch=PASS
```
`apiDispatch` is now `if (!canDispatch(o)) return reject(o);` plus the import. By hand the result is the same.
