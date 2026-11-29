# GitHub screenshots to take yourself

Take these in a browser logged in to GitHub, at about 1600x1000 (zoom 100 to 110 percent), light or dark theme but the same for all. Save as `submission/images/10-<name>.png` and so on, then add them to the gallery in [devpost.md](devpost.md). Crop to what is listed under "Must show". All PRs below exist today (checked with `gh pr list`).

## aicek-demo (https://github.com/TomasHutnan/aicek-demo)

- [ ] **1. Patch B blocked.** https://github.com/TomasHutnan/aicek-demo/pull/2 (branch `patch-b`), scroll to the checks box at the bottom of the Conversation tab.
  Must show: the failing `gate` check (red cross) and the title "patch-b". The demo CI is one `gate` job (tests run inside `aicek verify`), so there is no separate "tests" check. For "tests are green" take a terminal screenshot of `npm test` on `patch-b` (all passing) and put the two side by side.
- [ ] **2. The sticky comment.** Same PR, the comment from `ai-cek[bot]` near the top of the Conversation tab.
  Must show: "FAIL, aicek change-risk score 36", the two CHG-002 findings with `src/api.ts:5` and `src/batch.ts:5`, and the probe table (portal pass, api fail, batch fail).
- [ ] **3. SARIF annotations on the diff.** https://github.com/TomasHutnan/aicek-demo/pull/2/files
  Must show: the annotation on `src/api.ts` line 5 (rule CHG-002, "handler does not use the shared canDispatch"). If it is not shown inline, open the Security tab, Code scanning, and show the two alerts instead.
- [ ] **4. Patch A passes.** https://github.com/TomasHutnan/aicek-demo/pull/1 (branch `patch-a`).
  Must show: the green `gate` check and the sticky comment with "PASS" and score 4 (probe table all pass).
- [ ] **5. Config change held by GATE-001.** https://github.com/TomasHutnan/aicek-demo/pull/3 (branch `edit-config`).
  Must show: the red `gate` check and the comment naming GATE-001 and the removed `policies.canDispatch.used_by.batch`. Optional second shot: the `aicek-approved` label on the PR sidebar (add the label only if you want to show the approved run, then it turns green for that commit).
- [ ] **6. Optional, the other cases.** https://github.com/TomasHutnan/aicek-demo/pull/5 (`tests-weakened`, 2 x TST-001), https://github.com/TomasHutnan/aicek-demo/pull/6 (`guard-bypass`, 3 x CHG-002), https://github.com/TomasHutnan/aicek-demo/pull/4 (`patch-c`, CHG-002 + DUP-002 counterexample), https://github.com/TomasHutnan/aicek-demo/pull/7 (`architecture-drift`). One comment screenshot each.
  `patch-b-restyled` has no PR in the demo repo yet; the terminal picture `04-verify-patch-b-restyled.png` covers it.

## telit-4-ae (https://github.com/TomasHutnan/telit-4-ae): aicek caught our own agents

- [ ] **7. PR #22, logo tests deleted.** Run log: https://github.com/TomasHutnan/telit-4-ae/actions/runs/46245950887 (PR https://github.com/TomasHutnan/telit-4-ae/pull/22, "ui: range picker, --base/--head, switch range mid-run"). Open the failed `gate` job, expand the step "Run set -euo pipefail".
  Must show: the two lines `#1 BLOCKER TST-001 aicek/test/ui/logo.test.ts:18 ...` and `#2 BLOCKER TST-001 aicek/test/ui/logo.test.ts:26 ...`, and the red job. (Checked: the log has exactly these two TST-001 lines.)
- [ ] **8. PR #2, tests loosened.** Run log: https://github.com/TomasHutnan/telit-4-ae/actions/runs/46216003077 (PR https://github.com/TomasHutnan/telit-4-ae/pull/2, "Per-function score breakdown"). Same step in the failed `gate` job.
  Must show: the TST-001 lines (the log has 9, for example `aicek/test/engine/e2e.test.ts:124` and `:161`) and the red job. Scroll so that as many of the 9 lines as possible are in view.
- [ ] **9. Optional.** The sticky comment on either PR, and the repository front page https://github.com/TomasHutnan/telit-4-ae showing the README with the logo.

Notes: the commit hashes `3d0bed5` and `1c201f7` were given to us as the fixing commits and were not re-checked against the runs; use the run URLs above.
