---
name: aicek-ci
description: Use when adding or fixing aicek in CI, especially GitHub Actions workflows that run `aicek verify` from the Docker image, upload SARIF, post the sticky PR comment, or handle the aicek-approved label, and when a CI run of aicek exits 2 or differs from the local run.
---

# aicek in CI

CI runs the same command as your terminal: `aicek verify origin/<base>..HEAD`. Same code, config and image digest give a byte-identical `.aicek/report.json`. Reference workflows in the aicek repo: `demo/workflow.yml` (with tests, for a Node repo) and `.github/workflows/aicek.yml` (no tests). Copy one, do not invent a new layout.

## Steps
1. Image: `ghcr.io/<owner>/aicek@sha256:<digest>`. Pin by digest, never a tag, and keep `requires: aicek <version>` in `aicek.yml` equal to that image's version (a mismatch exits 2). The image has no entrypoint, so the job runs `aicek ...` in a shell step. Use `container.options: --user root` (the runner's workspace is not writable by the image's `node` user).
2. Checkout with `fetch-depth: 0` (diff mode needs the base ref). Run `npm ci` before aicek if the repo's tests or coverage matter (CHG-003 and coverage run the repo's own tests; without `node_modules` they are reported as not checked). Network belongs to this step, never to verify.
3. Read the output switches from the BASE branch so a PR cannot turn off its own comment:
   `aicek config --from "origin/$BASE_REF" --github-output` writes `pr_comment`, `sarif_upload`, `annotations`, `formats`, `verify_formats` to `$GITHUB_OUTPUT`.
4. Verify, with untrusted values passed through `env:` and never interpolated into the script:
   ```
   args=("origin/${BASE_REF}..HEAD")
   [ "$APPROVED" = "true" ] && args+=(--approve-head)
   aicek verify "${args[@]}" --format "$VERIFY_FORMATS" || code=$?
   ```
   `APPROVED` is `github.event.action == 'labeled' && github.event.label.name == 'aicek-approved'`: only the run triggered by a human adding the label approves, for that event's head commit (check out `github.event.pull_request.head.sha`). Add a per-PR `concurrency` group with `cancel-in-progress`, and trigger on `edited` so a base-branch change reruns. Record the exit code as a job output (`verify_exit`), then `exit "$code"`. Add `--annotations` only when `annotations` is `true`; `--no-tests` only for a repo whose suite is too slow (state it in a comment, it skips CHG-003 and coverage).
5. Upload SARIF when `sarif_upload == 'true'` and `.aicek/report.sarif` exists (`github/codeql-action/upload-sarif`, needs `security-events: write`). Upload `.aicek/report.md` as an artifact when `pr_comment != 'never'`.
6. Comment in a separate job: `needs: gate`, `if: !cancelled()`, same-repo PRs only, `permissions: {}`, never checks out or runs PR code. It downloads `report.md`, gets a short-lived token from a GitHub App (`actions/create-github-app-token`, `permission-pull-requests: write`; repo variable `AICEK_APP_ID`, secret `AICEK_APP_PRIVATE_KEY`), then edits the comment containing `<!-- aicek-report -->` or creates it. `pr_comment: on-failure` posts only when `verify_exit == '1'`.
7. Reset the approval in a third job, `reset-approval`: on `synchronize` / `reopened` with the label present (same-repo PRs), mint the app token and remove `aicek-approved` (404 means already gone). The removal triggers `unlabeled`, so the gate reruns unapproved.
8. Pin every action by commit SHA with the version in a comment, as the reference files do.
9. Trigger on `pull_request` types `opened, synchronize, reopened, labeled, unlabeled`, so adding the label reruns the gate.

## The approval label
`aicek-approved` is how a human accepts a reviewed change to `aicek.yml`, rule files or requirement tests (`GATE-001`). Create the label, restrict who may apply it (repo permissions), and tell the author that only reviewers add it. An agent must never add it or pass `--approve-head` itself. The label approves only the commit it was added on: any later run is unapproved, and `reset-approval` removes the label after new commits, a reopen or a base change, so the reviewer looks at the new head and labels it again. GitHub can't tell a reviewer from a PR author with triage rights, so restrict who may label.

## Troubleshooting
| Symptom | Cause and fix |
| :--- | :--- |
| exit 2, `requires aicek X` | Image version differs from `requires:` in `aicek.yml`. Update one of them |
| exit 2, ref or `unknown revision` | Shallow checkout or base not fetched: `fetch-depth: 0`, use `origin/<base>` |
| exit 2, invalid config | The message names file and line; `aicek config` reproduces it locally |
| `NOT_CHECKED` mentions coverage or the probe | No `node_modules` or the test command failed: run `npm ci`, check `metrics.coverage.command` |
| Passes locally, fails in CI | Different base (`main` vs `origin/main`), different image version, or a dirty working tree locally. Run `aicek verify --plain origin/main..HEAD` on a clean checkout |
| No PR comment | `pr_comment: never`, a fork PR, or missing App variable/secret; look at the comment job's skipped condition |
| GATE-001 blocker on a config PR | Expected: a human reviews and adds `aicek-approved` |

Compare two runs by `decision=` in the REPORT line (verdict + score + findings) or `aicek perturb <base>..<head> --runs 3` to see that harmless changes (reformatting, reordering) do not change the decision.

## Local check of a workflow
`docker run --rm -v "$PWD:/work" -w /work ghcr.io/<owner>/aicek@sha256:<digest> aicek verify --plain origin/main..HEAD` gives the CI result on your machine.
