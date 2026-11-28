# Handoff: deterministic quality gate (Hackathon TelIT 2026, challenge 4 "Green CI Lies")

This document is self-contained. Copy it into the new project repo as the starting `README.md` or `AGENTS.md`. The tool is called **`aicek`**.

## 1. Problem and judging
**Problem:**
- AI writes good code that passes CI, but it often adds **a second way to do something the project already does**.
- These copies pile up. People and agents then spend time working out which approach is right and where a rule lives.
- Every future change has to touch more places.
- Quality degrades slowly while CI stays green.

**Task:** a **deterministic quality gate**.
- The project's rules are clear and checkable.
- The same code, rules and tool versions always give the same decision, and the decision names the violated rule.
- A failed gate blocks the merge, even when all tests pass.

| Criterion | Points | What we show |
| :--- | :--- | :--- |
| Risk assessment: separates higher- from lower-risk changes | 40 | Patch A vs. Patch B: both green; we pass A and block B with evidence |
| Reproducibility | 30 | No LLM in `verify`; pinned tools; `--verify`; the same diff 10× plus harmless variants give the same report hash |
| Evidence | 20 | Rule ID, file:line, why, cost, fix; the owner's one-edit table |
| Usability | 10 | One command, one score, issues by severity, exit code; the same command in CI |

## 2. What the organizers told us
- **Scope:** judges evaluate **our demo only**. A **PoC** is enough. A good idea presented well beats completeness.
- **Allowed:**
  - Static analysis.
  - **Third-party tools.**
  - AI to **draft** rules or tests.
- **The merge decision must be a deterministic check.** No LLM in the verdict.
- **Rules are initialised per repo.**
  - Owner's example: the config says portal, API and batch must delegate the dispatch decision to the shared `canDispatch`, and the check verifies that.
  - When a new condition arrives (shipping label), only the policy's body changes and the same check keeps guarding.
- **Evidence:**
  - Static: the line comes from the AST node.
    - An inline condition gets its own line.
    - A missing call is flagged at the handler start: `FAIL api.ts:42 (apiDispatch) – handler does not use the shared canDispatch`.
  - Behavioural: the input, plus expected vs. actual ("API accepted an order without a label").
  - The runner itself can be a simple loop over the config. **The value is in what the checks detect and how they prove it.**
- **Output:** a single **score** that combines metrics with a formula (judges cited a "krab/crab" metric; we read it as CRAP, see §5), plus issues by **severity** with blockers and an exit code.
- **Workflow:**
  1. The developer runs `verify` and fixes the issues by hand, or runs `patch` to let agents fix them.
  2. The developer opens the PR when satisfied.
  3. **CI reruns `verify` and confirms.**
- **Changes to the gate's own rules in a PR must be flagged for explicit review.**
- **The owner's target output:**

  | Tests after one edit | Portal | API | Batch | Sites needed for all to pass |
  | :--- | :--- | :--- | :--- | :--- |
  | Patch A | PASS | PASS | PASS | 1 |
  | Patch B | PASS | FAIL | FAIL | 3 |

## 3. Declared risk
> **"AI adds a second way to do what the project already does (copied business rules, duplicate helpers), so every future change must touch more places."**

## 4. Interface: `aicek`
| Command | Deterministic | What it does |
| :--- | :--- | :--- |
| `./aicek verify from..to` | Yes | Checks a **diff** (e.g. `main..HEAD`): changed files plus their importers. Score shown as base → head |
| `./aicek verify at <commit>` | Yes | Checks the **whole codebase at a commit** |
| `./aicek verify` | Yes | Checks the **current working tree, fully** |
| `./aicek patch [selection]` | No (the agents) | Spins up agents to fix findings, then reruns `verify` on the result |
| `./aicek reconfig` | Yes (the proposal step) | Rescans the codebase and suggests new policies and conventions: from the reference package (stretch) and mined patterns. The owner accepts or rejects each one |

**`patch` options:**
- `-a` / `--all`: the default; every finding.
- `-B` / `--blocker`, `-H` / `--high`, `-M` / `--medium`, `-L` / `--low`: a **severity threshold, that level or higher**.
  - `-B` = blockers only; `-H` = blocker + high; `-M` = blocker + high + medium; `-L` = everything (same as `-a`).
  - If several are given, the lowest threshold wins.
  - Upper case keeps `-h` free for `--help`.
- `-nX`: include finding number X from the last `verify`.
  - Findings are sorted deterministically (severity → file → line → rule), so the numbers repeat between runs.
  - Each finding also shows its fingerprint, which never changes.
  - **`patch` refuses `-nX` if the code changed since the last `verify`,** and asks you to rerun `verify` first.
- `--max-iter N`: repeat fix → verify up to N times, until the selected findings are gone. **The default is a single pass, no repeat.**

**What `patch` does:**
- **One commit per fix,** naming the findings it addresses.
- **The agent may not edit policies or weaken tests.** GATE-001 and TST-001 block that on the rerun.
- **The developer reviews the commits,** then opens the PR. **CI runs `./aicek verify base..head` and confirms.**

**Exit codes (verify):** `0` PASS · `1` FAIL (a blocker, or the score threshold is exceeded) · `2` tool or config error.

**Terminal output (target):**
```
aicek verify main..feature            policy.yaml@a3f9  aicek 0.1.0
FAIL   score 36  (base 2, +34)   2 blocker · 1 high · 0 medium · 1 low

#1 BLOCKER  CHG-002  api/orders.ts:42 (apiDispatch)                 fp 7c1e…
   handler does not use the shared canDispatch
   why:  inline `o.ready && !o.hold` (api/orders.ts:47) ≡ canDispatch (orders/policy.ts:12)
   cost: rule has 3 edit sites; probe after 1 edit: Portal PASS, API FAIL, Batch FAIL
   fix:  return canDispatch(o)
#2 BLOCKER  CHG-002  batch/run.ts:88 (batchDispatch)   … same rule      fp 41ad…
#3 HIGH     DUP-001  3 copies of the dispatch condition  (risk 36)      fp 0b9f…
#4 LOW      TST-002  coverage missing for batch/run.ts; CRAP assumes 0 %

Probe (one edit at the policy site)
           Portal  API   Batch  sites
Patch      PASS    FAIL  FAIL   3

score = Σ CRAP(m) × (1 + dup(m)) × sites(m)   (see policy.yaml → score)
next:  ./aicek patch -B      or   ./aicek patch -n1
report: .aicek/report.json  sha256 9c2e…
```

**Output files:**
- `.aicek/report.json`: canonical JSON (sorted keys, relative paths, no timestamps). This is the source for everything else, and `patch` reads it.
- `report.sarif`: for VS Code and GitHub code scanning.
- `report.html`: optional.

## 5. Score
The score is modelled on **CRAP** (*Change Risk Anti-Patterns*, Savoia & Evans, 2007):

`CRAP(m) = comp(m)² × (1 − cov(m)/100)³ + comp(m)`

Here `comp` is cyclomatic complexity and `cov` is test coverage in percent. We extend CRAP with our risk:
```
risk(m)  = CRAP(m) × (1 + dup(m)) × sites(m)
  dup(m)   = 1 if m re-implements an existing policy/helper (a DUP finding), else 0
  sites(m) = edit sites of the business rule m implements (1 = canonical; default 1)
score    = Σ risk(m) over changed and affected functions  +  w_entropy × Δ approach entropy
```
- **Reported as** base, head and delta. Lower is better.
- **The formula and weights live in `policy.yaml`** and are printed in the report.
- **The gate is decided by blockers.** An optional `score.max_increase` turns the score into a gate condition too.
- **Missing coverage counts as 0 %,** flagged with an INFO finding.
- **On the owner's example** (complexity 2, full coverage):
  - Patch A: score 2.
  - Patch B: each copy scores 2 × 2 × 3 = 12; three copies give **36**.
- **Approach entropy:** for each concern the owner declares (HTTP client, config access, error style, dispatch rule), the Shannon entropy of how many different ways it's solved. 0 = one way. Stretch goal.

## 6. Rules
**Severities:**
- `blocker` fails the gate.
- `high` fails only with `fail_on: high`.
- `medium` and `low` never fail.

**Rule interface:** a rule is an adapter. It takes `(facts_base, facts_head, diff, config)` and returns findings `{rule, severity, file, line, symbol, message, evidence[], fix, fingerprint}`.
- **The fingerprint** is a hash of rule + symbol path + normalised code, never the line number, so it stays stable when code moves.
- **Adapters wrap either our own checks or third-party tools.**

**`policy.yaml` (sketch):**
```yaml
version: 1
fail_on: blocker
score: { formula: crap_dup_sites, w_entropy: 10, max_increase: null }
rules:
  - id: CHG-002
    kind: delegation
    severity: blocker
    handlers: [portalDispatch, apiDispatch, batchDispatch]
    policy: canDispatch
    fix: "return canDispatch(o)"
  - id: DUP-001
    kind: semantic-condition-clone
    severity: high
    scope: ["src/**"]
  - id: ARC-001
    kind: dependency-cruiser
    severity: blocker
    config: .dependency-cruiser.js
  - id: GATE-001
    kind: protected-paths
    severity: blocker   # needs explicit review label to pass
    paths: [policy.yaml, ".aicek/**", "tests/scenarios/**"]
```

**MVP rule set:**

| ID | Rule | Implementation |
| :--- | :--- | :--- |
| **CHG-002** | Each configured handler delegates to the policy; flag the inline condition, or the handler start | Own: ts-morph call graph + condition finder |
| **DUP-001** | A business condition is equivalent to an existing named policy or helper body | Own: normalise the condition (symbols, sorted `&&`/`\|\|`, negation normal form) and compare by truth table |
| **CHG-001 / CHG-003** | Edit sites per rule; the **one-edit probe**: append the new requirement at the policy site, run each entry point's scenario, print the owner's table | Own + vitest scenarios |
| **TST-001** | Assertions removed or loosened; `skip` / `only` / `todo` added | Own: AST diff of test files |
| **GATE-001** | The PR changes the gate's rules, scenarios or protected tests; blocks until reviewed | Own: path diff + policy hash |
| ARC-001 | Layer and import rules | dependency-cruiser |
| PAT-* | Owner pattern rules (e.g. "money is not `number`", "no raw SQL outside `repo/`") | ast-grep |

**Next:**
- TST-002: mutation testing on changed lines (Stryker).
- DUP-002: near-identical functions (jscpd as the baseline, plus our own AST hash).
- Approach entropy, reuse ratio.
- CON-001: mined co-occurrence rules.

The full catalog (DUP / CHG / ARC / CON / TST / GATE) and other metrics are in this repo's `challanges/4/research.md`.

## 7. Determinism (part of the 30 points)
- **No LLM in `verify`.**
- **Pinned toolchain:** lockfile plus a Docker image referenced by digest.
- **Stable output:** files, rules and findings processed in sorted order; parallel results merged in sorted order.
- **Canonical JSON:** sorted keys, relative paths, no timestamps, no absolute paths.
- **Cache key:** blob hash + tool version + policy hash.
- **Tests and probes:** a single worker, fixed seeds, no network.
- **`--verify`** plus a **perturbation test** for the demo: the same diff 10×, plus a reformatted, rebased and file-reordered variant, give the same findings and fingerprints.

## 8. Tech stack (recommended; confirm at kickoff)
**TypeScript end to end:**
- The owner's examples use `api.ts`.
- ts-morph gives an AST with symbol resolution and node positions.
- dependency-cruiser, ast-grep, jscpd and Stryker all support TypeScript.

| Part | Choice |
| :--- | :--- |
| CLI | Node 22 + TypeScript, commander, ts-morph |
| Demo app | TypeScript (portal / API / batch handlers + `canDispatch`), vitest with v8 coverage (JSON → CRAP) |
| Third-party rule kinds | dependency-cruiser, ast-grep (`@ast-grep/napi`), jscpd, Stryker (stretch) |
| Agents (`patch`) | Claude Code headless (`claude -p`), or an OpenCode / aider agent on the hackathon PERUN API (`gpt-oss-120b`; it was reproducible with a seed in our test) |
| CI | GitHub Actions on a public demo repo: `./aicek verify base..head`, PR comment, SARIF upload |
| Baseline | SonarQube Community in Docker, run on Patch A and Patch B for the comparison slide |

**Alternative:** Python (ast + import-linter + ruff + mutmut) if the team is faster in it. Ask the owner whether that's fine.

**Proposed repo layout:**
```
aicek/                 CLI source
  src/cli.ts           verify | patch | reconfig
  src/facts/           ts-morph extraction, cache
  src/rules/           one file per rule kind (own + adapters)
  src/score.ts         CRAP × dup × sites
  src/report/          canonical JSON → terminal, SARIF, HTML
demo/                  demo app
  src/{portal,api,batch}/  orders/policy.ts
  patches/A.diff  patches/B.diff  (both pass the tests)
  tests/scenarios/     accept/reject per entry point (label requirement)
  policy.yaml
templates/feature/     reference package for `reconfig` (stretch)
.github/workflows/aicek.yml
```

## 9. Demo script (about 5 minutes)
1. **Problem:** Patch A and Patch B both pass CI, and SonarQube rates them the same (verify this beforehand).
2. **`./aicek verify` on A:** PASS, score 2.
3. **`./aicek verify` on B:** FAIL, score 36, two blockers pointing at `api.ts:42` and `batch.ts:88`, plus the owner's table.
4. **Determinism:** `--verify`, then the perturbation run: same hash.
5. **`./aicek patch -B` on B:** the agent replaces the copies with `canDispatch`; `verify` passes and the score drops to 2. Keep a recorded backup.
6. **PR → CI** reruns `verify` and confirms. A PR that edits `policy.yaml` is held by GATE-001.
7. **Extensibility and the pitch:**
   - Add one ast-grep rule live.
   - Show `reconfig` proposing rules from the reference package (even partly built).
   - Show the slow-decay chart if it's ready.
8. **Limits:** dynamic dispatch and DI aren't fully traced, condition equivalence covers simple conditions only, and we don't judge whether a requirement was understood. The report lists what isn't covered.

## 10. Build order (24 h)
1. Demo app plus Patch A and Patch B, both green. Write the scenarios for the label requirement.
2. `verify` skeleton:
   - fact extraction and the rule interface
   - canonical JSON
   - terminal output and exit codes
3. CHG-002 and DUP-001, then the score.
4. Probe CHG-003, which produces the owner's table, then TST-001 and GATE-001.
5. Adapters for dependency-cruiser and ast-grep, then SARIF output, `--verify` and the GitHub Action.
6. `patch`: one pass with `-a` / `-B` / `-H` / `-M` / `-L` / `-nX`, then `--max-iter N`.
7. Stretch: `reconfig`, approach entropy, the slow-decay history. Also the `verify at` and full-scan modes, if they aren't done yet.
8. From hour 18: pitch slides, the SonarQube comparison, rehearsal, a backup video.

## 11. Open questions for the owner
- Is TypeScript expected, or is Python fine?
- Which metric did "krab/crab" mean: CRAP, or Halstead / McCabe / the Maintainability Index?
- Must the demo patches be AI-generated with saved prompts?
- Where do judges rerun it (their machine or Docker)? Is there network access?
- On an existing repo, may old violations go on a baseline, so that only new ones block?

## 12. Name
**`aicek`**, chosen by the team. Other candidates, in case it's needed for the pitch: Plumb, CRAB (*Change Risk Assessment Barrier*), Polygraph, Doppel, Canon.

## 13. Key references
- CRAP metric: [cargo-crap source](https://docs.rs/crate/cargo-crap/0.4.0/source/src/score.rs)
- Why an LLM reviewer isn't deterministic: [Thinking Machines](https://thinkingmachines.ai/blog/defeating-nondeterminism-in-llm-inference/), [arXiv 2502.20747](https://arxiv.org/pdf/2502.20747)
- Prior art for agent review with deterministic scaffolding: [OpenCodeReview, arXiv 2608.09290](https://arxiv.org/abs/2608.09290v1); it doesn't measure run-to-run consistency
- Mining rules, the non-LLM research line: [PR-Miner](https://www.cs.purdue.edu/homes/xyzhang/fall07/Papers/PRMiner.pdf), [Getafix](https://arxiv.org/abs/1902.06111v1), [NATURALIZE](https://arxiv.org/pdf/1402.4182), [ArchLint](https://www.llp.dcc.ufmg.br/Publications/Journal2016/2015_emse.pdf)
- Rules from examples: [Semgrep Assistant](https://semgrep.dev/blog/2024/easily-create-custom-sast-guardrails-with-human-language-and-semgrep-assistant-ai), [RhoSynth](https://www.arxiv.org/pdf/2204.08643). We found no tool that derives rules from a reference feature.
