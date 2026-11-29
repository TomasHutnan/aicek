# Tools and detections: overview

What aicek detects, which tool does each check, and why. This page is the summary; rules and limits are in [rules.md](rules.md), versions in [architecture.md](architecture.md#dependencies), the score in [score.md](score.md).

## What aicek detects (implemented)
Every check is deterministic: AST and truth-table analysis, test runs on a snapshot, no LLM in `verify`.

| Rule | Detects | How | Why it matters |
| :--- | :--- | :--- | :--- |
| **DUP-001** | An exact copy of an owner's policy (`canDispatch`), or its negation, outside the policy | ts-morph facts → condition normaliser → truth-table equivalence | The core risk: a second place that must change with the rule |
| **DUP-002** | A *drifted* copy: overlaps the policy but already disagrees | Truth table finds the first feasible disagreeing input; a generated **witness test** runs it and must fail | Proves the bug with a concrete input, not a similarity score |
| **CHG-002** | A handler that must delegate to the policy doesn't, or calls it without using the result (`void`, `\|\| true`, work before the check, work on the "no" path) | Call graph from the handler (depth 3) + guard analysis of how the result decides | "Calls the policy" isn't enough: the verdict has to decide |
| **CHG-003** | An entry point that an edit to the policy doesn't reach (**the owner's table**: portal PASS, api FAIL, batch FAIL) | **Probe:** inject the next requirement into the policy, run the requirement tests per handler in a throw-away copy | Measures the cost of the next change by running it |
| **CHG-005** | A changed function over the CRAP limit (complexity × missing coverage) | ts-morph complexity + V8 coverage (LCOV) | Risky to change, and feeds the score |
| **Layer conventions** (rule ID = the config key, e.g. `layers`) | An import that breaks the owner's layer map, import cycles | dependency-cruiser with the owner's rule file | Architecture decisions survive refactors by an agent |
| **Conventions** | Any owner pattern rule (`no-console`, "no raw SQL outside `repo/`") | ast-grep rule files on the snapshot | Project rules as code, without writing a plugin |
| **TST-001** | A test made weaker: assertion removed or loosened (`toEqual` → `toMatchObject`), `skip` / `only` / `todo` added | AST diff of test files, base vs head | The classic "fix the test, not the bug" |
| **TST-006** | A new or changed test that asserts nothing | Test facts (assertion count) | Coverage without checking |
| **TST-005** | Changed lines no test runs (diff coverage) | LCOV × diff hunks × function spans | Green CI that never ran the change |
| **COV-001** | A scored function without coverage data (info) | LCOV + facts | Declared, not guessed: counted as 0 % |
| **GATE-001** | A PR that changes the gate itself: `aicek.yml`, rule files, requirement tests, goldens, workflows | Path diff against the protected set (base ∪ head) + config hash | An agent can't switch off its own checks; a human approves with a label, for that commit only |

**Score:** `Σ CRAP(m) × (1 + copy) × sites`, the CRAP change-risk metric (Savoia & Evans, 2007) multiplied by the edit sites the analysis proves. Each function's term is shown, so every point traces to code ([score.md](score.md)).

**Declared limits:** a shape aicek can't analyse goes to `notChecked`, in the report and the PR comment, and never passes silently.

## Tools aicek runs

| Tool (pinned) | Role | Why this one |
| :--- | :--- | :--- |
| **ts-morph 28** on **TypeScript 6.0.2** | AST, symbols, types, positions; probe rewrites | Real type information (needed to decide whether two conditions are equivalent). TS 7 has no JS compiler API |
| **Own condition normaliser + truth tables** | DUP-001/002, guard analysis | Exact logical equivalence over typed atoms; no text similarity, no false "looks alike" |
| **vitest 5 + @vitest/coverage-v8** | Runs the repo's tests for coverage, the probe and witness tests | The demo's runner; LCOV output. Runs in a snapshot copy, never in the working tree |
| **dependency-cruiser 18.9** | Layer and cycle rules | The standard for JS/TS import rules; the owner keeps its own config format |
| **ast-grep 0.51** | Pattern conventions | Structural patterns in plain YAML; fast; owner-written |
| **git** | Snapshots (`git archive`), diffs, merge base, tree hashes | Same input → same snapshot; cache keyed by tree hash |
| **canonicalize** (RFC 8785) | Canonical `report.json` | Byte-identical reports across runs and machines |
| **zod 4, yaml** | Strict `aicek.yml` schema with line numbers | Unknown keys are errors, not silently ignored |

## Around the verdict

| Tool | Used for | Note |
| :--- | :--- | :--- |
| commander, picocolors, Ink 8 + React 19 | CLI, styled output, interactive `aicek ui` | Ink only on the interactive path (lazy import, enforced by an architecture rule) |
| SARIF 2.1.0 | Inline annotations in GitHub code scanning | `report.sarif`, uploaded by the workflow (if enabled) |
| GitHub Actions + the ai-cek GitHub App | CI gate, sticky PR comment, approval-label reset | Image pinned by digest; the app's key never meets PR code |
| Docker (GHCR) | The pinned runtime for CI | `ghcr.io/tomashutnan/aicek@sha256:…` |
| npm tarball on GitHub Releases | `npm ci` + `npm run aicek` locally | Package `ai-cek`, command `aicek` |

## Where LLMs are used (never in the verdict)

| Where | Tool | What it does | Guard |
| :--- | :--- | :--- | :--- |
| `aicek patch --agent` | Claude Code headless, or opencode on PERUN | Fixes findings without a deterministic edit | Deterministic edits first; protected files and tests reverted if touched; `verify` reruns |
| `aicek reconfig --draft` / `--draft-probe` | openai SDK on PERUN (`gpt-oss-120b`) | Drafts a rule or a requirement test from prose | Must type-check and pass self-tests; a human accepts it; GATE-001 holds it |
| Agent skills (`aicek skills install`) | Your own coding agent | Runs the verify → fix → rerun loop, writes rules | Skills forbid editing the gate or weakening tests |

Mining in `reconfig` (policies, layers, naming conventions) is deterministic, and dismissals are recorded in `aicek.yml` with a reason.

## How we know it works
- **Goldens:** the expected `report.json` for each of the 7 demo branches, compared field by field in the test suite (hashes and SHAs masked).
- **`aicek perturb`:** reruns, reformatting, rebasing, reordering and renaming give the same decision hash.
- **aicek gates its own repo:** every PR here runs aicek (its own layers, "no clock in verify", "no npx", TST-001, GATE-001).
- **Pre-merge review:** a second model (Gemini) reviews every branch read-only; its findings are verified before fixing.

## Not detected yet
Planned, not built ([rules.md](rules.md#planned-not-implemented)): near-identical new functions (jscpd), mutation testing on changed lines (Stryker), duplicated constants and dependencies, mined co-occurrence rules. jscpd and Stryker are not installed.
