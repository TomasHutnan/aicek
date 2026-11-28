# Plan: build order, demo, pitch

## How we score points
| Criterion | Points | What we show |
| :--- | :--- | :--- |
| Risk assessment | 40 | Patch A vs. Patch B: both green; we pass A and block B with evidence and the owner's table |
| Reproducibility | 30 | No LLM in `verify`; pinned tools; `--verify`; `perturb` gives the same report hash 10× and on harmless variants |
| Evidence | 20 | Rule ID, file:line from the AST, why, cost, fix; the injected condition; the failing input |
| Usability | 10 | One command, one score, issues by severity, exit code; the same command in CI |

**Declared risk:** "AI adds a second way to do what the project already does (copied business rules, duplicate helpers), so every future change must touch more places."

## Build order (24 h)
1. **Demo app** plus Patch A and Patch B, both green. Requirement tests for the label (`label.req.ts`), one `describe` per entry point. `demo/aicek.yml`.
2. **`verify` skeleton:** config loading, sources, facts, the rule interface, canonical JSON, terminal output, exit codes.
3. **CHG-002 and DUP-001**, then CHG-001 and the score.
4. **Probe CHG-003** (the owner's table), then TST-001 and GATE-001.
5. **Adapters** for dependency-cruiser and ast-grep, SARIF, `--verify`, `perturb`, the GitHub Action.
6. **`patch`:** one pass with `-a` / `-B` / `-H` / `-M` / `-L` / `-nX`, then `--max-iter N`.
7. **Stretch:** `reconfig`, approach entropy, the slow-decay history, `verify at` and full-scan modes if not done yet.
8. **From hour 18:** slides, the SonarQube comparison, rehearsal, a backup video.

## Demo script (about 5 minutes)
1. **Problem:** Patch A and Patch B both pass CI, and SonarQube rates them the same (verify beforehand; if it flags B, the pitch changes).
2. **`./aicek verify` on A:** PASS, score 2.
3. **`./aicek verify` on B:** FAIL, score 36, blockers at `api.ts:42` and `batch.ts:88`, plus the owner's table.
4. **Determinism:** `--verify`, then `perturb`: same hash every line.
5. **`./aicek patch -B` on B:** the agent replaces the copies with `canDispatch`; `verify` passes, score 2. Keep a recorded backup.
6. **PR → CI** reruns `verify` and confirms. A PR that edits `aicek.yml` is held by GATE-001.
7. **Extensibility:** add one ast-grep rule live; show `reconfig` proposing rules (even partly built); show the slow-decay chart if ready.
8. **Limits:** dynamic dispatch and DI aren't fully traced; condition equivalence covers simple conditions; unsupported probe sites are listed; we don't judge whether a requirement was understood.

## Pitch points
- **"Isn't this still static analysis?"** Mostly, yes, and we say so. What the owner rejected is *generic* static analysis.

  | Generic static analysis | aicek |
  | :--- | :--- |
  | Vendor rules, the same for every project | The owner's rules for this project, versioned in the repo |
  | Whole-repo warning list | Pass/fail on the diff, with rule ID and evidence |
  | Rules written by hand | Rules also proposed from the repo itself; the owner accepts them |
  | No architecture intent | The owner's policies and layers checked against the actual code |

  Some rules also run code: the change experiment. Pitch line: "AST analysis is the engine, not the product. The product is the owner's enforceable hygiene config."
- **What we add on top of SonarQube** (details in [research.md](research.md#sonarqube)): rule duplication by meaning below CPD thresholds; awareness of the existing solution; edit sites per entry point; the change experiment.
- **A non-deterministic generator, a deterministic evaluator** (AlphaEvolve, GenProg): the AI proposes, the gate decides, and it polices its own fixer.
- Vocabulary judges know: *architecture fitness functions*, *harness engineering*.
- **Name:** `aicek`. Backups if needed: Plumb, CRAB (*Change Risk Assessment Barrier*), Polygraph, Doppel, Canon.

## Extra storylines (if time allows)
- **Slow decay with green CI:** replay a generated history of green commits and chart the score rising commit by commit, with the commit and rule that moved it. Two variants: one that reuses, one that copies. It uses only `verify`; say that we made the history.
- **Benchmark of green-but-worse patches:** pick a condition function called from ≥ 3 places in a real TypeScript repo and inline it at every call site with a deterministic transform. Tests stay green by construction, ground truth is known, so we can report detection rate and false alarms. Add variants (renamed variables, reordered operands, De Morgan).
- **Scaling chart:** check time vs. repo size for a full scan, a diff-scoped run and diff + warm cache. Measured numbers only.

## Dropped ideas
- Ranking SWE-bench patches: Python-only and doesn't show the owner's risk.
- An LLM extension probe or checklist reviewer: judges reject an LLM in the verdict; the change experiment keeps the measurable part.
- Test strength as a separate idea: now TST-002.
- Agent-loop hooks (Claude Code PostToolUse / Stop) as the product: the brief is a merge gate.
