# Challenge 4 — Analysis steps catalog

**Principle:**
- **A gate, not a score:** the owner's frozen policy decides pass/fail. A blocking finding means the patch can't merge, even when tests pass.
- **No LLM anywhere in the verdict.**
- Every check runs on changed code plus the files that import it, reports a **delta** (base → head), and cites the rule ID, error code and file:line.
- Rules come from three sources: the **owner** writes them by hand, **mining** proposes them from the repo and the owner accepts them, or **built-in** checks provide them.

★ = especially relevant to AI-generated code. **MVP** = build in the 24 h; **next** = if time allows; **later** = pitch only.

## A. Policy: authoring (one-off, deterministic)

| Step | What it does | Tool | Priority |
| :--- | :--- | :--- | :--- |
| Policy file | `policy.yaml`: each rule has ID, kind (`pattern` / `boundary` / `diff` / `command` / built-in), scope globs, severity (block/warn), fix hint. Hashed and frozen | own | **MVP** |
| Module map | Owner's intended layers and allowed dependencies (reflexion model) | import-linter contracts | **MVP** |
| Implicit-rule mining ★ | "Functions that do X also do Y" (support ≥ 10, confidence ≥ 90 %). Candidates go to the owner for accept/reject | own, `ast` facts + counting (PR-Miner style) | **MVP** |
| Fix-history mining | Repeated before→after fix patterns become candidate rules | own, git log + normalised AST (simplified Getafix) | next |
| Convention mining | Naming/layout consensus per kind of name | own, statistics (simplified NATURALIZE) | later |
| Coverage report | Owner practices that can't be checked deterministically are listed, not faked | own | next |
| Baseline / ratchet | Existing violations only warn and new ones block; the baseline shrinks as old ones are fixed | own, fingerprints in JSON | **MVP** |

## B. Gate: static checks on the diff

| Step | Detects | Tool (pinned) | Priority |
| :--- | :--- | :--- | :--- |
| Duplicate solution ★ | New code re-implements something the project already has: inlined policy (`o.ready && !o.hold` instead of `canDispatch`), near-identical helper, new dependency or utility duplicating an existing one. **The judges' core risk** | own, normalised predicate / AST subtree hash + MinHash, lockfile diff | **MVP** |
| Edit sites per rule ★ | How many places a rule change must touch (owner's example: 1 vs. 3) | own, on top of duplicate detection | **MVP** |
| Owner pattern rules | e.g. "every endpoint uses the auth decorator", "no raw SQL outside `repo/`" | ast-grep | **MVP** |
| Mined-rule violations ★ | The diff breaks an accepted mined rule; evidence "47/50 do this" | own | **MVP** |
| Architecture divergence | Imports not allowed by the module map; new cycles | import-linter | **MVP** |
| Complexity delta | Cyclomatic/cognitive complexity, function length, parameters | lizard, complexipy | next |
| Error handling ★ | Bare/broad `except`, swallowed exceptions | ruff (BLE001, S110, E722) | next |
| Diff rules | "change in X needs a test change", "no edits in generated code", max diff size | own | next |
| Code clones | Copy-paste baseline (SonarQube-like) | jscpd | later |
| Coupling / god-class growth | Fan-in/fan-out, classes gaining many methods | own, import graph / `ast` | later |

## C. Gate: tests and history (execution with fixed seeds, single worker, Docker)

| Step | Detects | Tool | Priority |
| :--- | :--- | :--- | :--- |
| Test tampering ★ | Assertions removed or loosened, `skip`/`xfail` added: a known way to get CI green | own, `ast` diff of test files | **MVP** |
| Probe tests | Owner's experiment: apply one edit, rerun tests, find the entry points that missed it | own + frozen tests (`command` rule) | **MVP** (demo rule) |
| Weak assertions | `assert True`, only `is not None`, mocking the unit under test | own, `ast` | next |
| Diff coverage | Changed lines no test executes | coverage.py + diff-cover | next |
| Mutation on changed lines | Behaviour changes no test notices | mutmut | later (slow) |
| Diff scatter ★ | Small feature touching many modules | git diff stats | next |
| Drift over history | Violations and divergences per commit (slow-decay story) | own, rerun gate per commit + cache | next |

## Determinism and scale
- **Toolchain:** pinned in a Docker image.
- **Scope:** diff plus reverse-dependency closure.
- **Cache:** keyed by rule version + file hash + dependency hashes.
- **Output:** sorted, canonical JSON.
- **Fingerprints:** rule + symbol path + normalised code, so they are stable across rebases and reformatting.
- **`--verify`:** the same diff run twice must give the same report hash.
- **Perturbation test:** the same diff 10 times plus harmless variants (rebased, reformatted, files reordered) must give identical findings.

## Dropped: LLM agents
The extension probe, comprehension probe and checklist reviewer are out: the judges reject LLMs in the verdict. The one-edit **probe test** (C) keeps the measurable part of the extension idea.

## Mapping to judging

| Criterion | Covered by |
| :--- | :--- |
| Risk assessment (40) | Declared risk = duplicate solutions → more edit sites; owner's A/B example + real agent patches |
| Reproducibility (30) | No LLM; pinned tools; `--verify`; perturbation test |
| Evidence (20) | Rule ID + error code + file:line; mined-rule support; failing probe test |
| Usability (10) | One CLI command, exit code as the gate; GitHub Actions step; SARIF in VS Code |

## Suggested MVP slice (24 h)
- **Policy:** `policy.yaml` + module map + implicit-rule mining with accept/reject + baseline.
- **Gate:** duplicate solution + edit sites, owner pattern rules, mined-rule violations, architecture divergence, test tampering, probe test for the demo rule.
- **Output:** pass/fail exit code; JSON → SARIF + HTML; `--verify`.
