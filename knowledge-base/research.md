# Challenge 4 — Research: deterministic, policy-driven review

Researched 2026-11-28.

## Can "temperature 0 + seed" make an LLM reviewer deterministic?
**Not on its own.**
- **Main cause:** inference servers batch requests together, and GPU kernels give slightly different numbers depending on batch size. Server load therefore changes outputs even at temperature 0. Batch-invariant kernels fix this, but only if you control the server [1]. We don't control PERUN.
- **Code review specifically:** a study repeated identical code-review prompts at temperature 0 and still found non-determinism [2].
- **Our own test:** `gpt-oss-120b` with seed and temperature 0 gave 4/4 identical outputs, even in parallel. `deepseek-v4.1-flash` never repeated, even at temperature 0. That's encouraging for gpt-oss, but it's a small sample and a hosted server whose model or version can change.
- **The literal requirement ("same diff → same result") is easy:** cache the verdict under the hash of (diff, policy, model, prompt version). An identical input always returns the stored result.
- **The property that actually matters is stability:** an *irrelevant* change (rebase shifts line numbers, whitespace, file order, renamed local variable) should not change the findings. LLMs are weak here; rule-based checks are not. Measure it with a perturbation test.

## Existing tools

| Tool | Approach | Relevance |
| :--- | :--- | :--- |
| Semgrep | Deterministic pattern rules (YAML); its AI only helps *write* rules [3] | Model for "LLM at authoring time, not review time" |
| ast-grep *(unverified details)* | Deterministic AST pattern rules in YAML | Lightweight rule engine for custom hygiene rules |
| import-linter / dependency-cruiser / ArchUnit *(unverified)* | Architecture rules: allowed imports, layers | "Stays extensible for 5 years" = architecture rules |
| Danger *(unverified)* | PR hygiene rules in code (PR size, missing tests, changelog) | Process hygiene |
| Qodo (PR-Agent) | LLM review + custom rules system (beta) [4] | Closest commercial match; LLM-based, so not deterministic |
| CodeRabbit, Greptile, Copilot review | LLM review, repo context, natural-language guidelines [4] | Same: non-deterministic by design |
| OpenCodeReview (2026 preprint) | Argues for "determinism over non-determinism" in agent review; names unbounded tool use as a source of unstable outcomes [5] | Direct prior work; read before the pitch |

## OpenCodeReview (arXiv 2608.09290, Aug 2026)
- **Who:** Alibaba with Nanjing and Peking universities. The code is reportedly at github.com/alibaba/open-code-review (not checked).
- **Idea:** "deterministic engineering for uncertain agents": put deterministic scaffolding around an LLM reviewer.
  1. **Rule-guided dispatch** (deterministic): tiered glob rules (ad-hoc → project → user → built-in) choose which rules apply to which files; one sub-agent per file.
  2. **Grounded file review** (LLM): an agent loop with 6 fixed tools, capped at 30 iterations.
  3. **Reflection** (LLM, filter only): drops comments the diff contradicts and never adds new ones.
- **Result:** SEM-F1 of 25.10 % vs. 11.57 % for Claude Code, using 5–15× fewer tokens. Precision is 33.9 % vs. 7.2 %; recall is *lower*, 20.0 % vs. 28.9 %.
- **What it does not show:**
  - **Run-to-run consistency of the reviewer is not measured.** The authors list non-determinism as a threat to validity.
  - It finds about 1 in 5 of the comments human reviewers made.
  - The scoring itself uses an LLM judge, averaged over 5 runs.
- **Takeaway for us:** even the paper with "determinism" in its title doesn't deliver repeatable reviews. That supports the judges, and it supports a design without an LLM.

## Non-LLM research we can extend

| Work | What it does | How we'd use it |
| :--- | :--- | :--- |
| PR-Miner (Li & Zhou, 2005) [7] | Frequent-itemset mining of *implicit* rules from the code itself ("functions that do X also do Y"); flags violations. Among its top 60 reported violations, 16 were confirmed bugs in Linux | Mine the project's own hygiene rules; the owner accepts or rejects them; accepted rules are enforced |
| NATURALIZE (Allamanis et al., 2014) [8] | Learns naming/formatting conventions from the codebase itself; suggests only when the code shows consensus; 94 % top-suggestion accuracy for identifier names | Convention drift: "this name/style is unlike the rest of the project" |
| Getafix (Facebook, 2019) [9] | Mines fix patterns from past human fixes (anti-unification + clustering) to create new lint rules and autofixes; deployed at Facebook | Mine rules from the project's review/fix history: "you fixed this 12 times, so make it a rule" |
| Reflexion models (Murphy, Notkin, Sullivan, 1995) *(general knowledge)* | Compare the *intended* architecture (owner's module map) with the *actual* dependency graph: convergences, divergences, absences | Architecture drift over 5 years: the owner's "hygiene" at module level |
| DECOR code-smell detection (Moha et al., 2010) *(general knowledge)* | Smells defined as rule cards over metrics (God class, feature envy…) | Declarative smell rules the owner can tune |

7. [PR-Miner (FSE 2005)](https://www.cs.purdue.edu/homes/xyzhang/fall07/Papers/PRMiner.pdf)
8. [NATURALIZE (arXiv 1402.4182)](https://arxiv.org/pdf/1402.4182), [project page](https://groups.inf.ed.ac.uk/naturalize/)
9. [Getafix (arXiv 1902.06111)](https://arxiv.org/abs/1902.06111v1)

## "Isn't this still static analysis?"
Mostly, yes. Every check that reads code without running it is static analysis, so we say so openly. What the owner rejected is *generic* static analysis (vendor rules, thousands of warnings).

| Generic static analysis | Our gate |
| :--- | :--- |
| Vendor rules, the same for every project | The **owner's rules** for this project, versioned in the repo |
| Whole-repo warning list | **Pass/fail** on the diff, with rule ID and error code |
| Rules written by hand | Rules **proposed from the repo itself** (code + history); the owner accepts them |
| No architecture intent | The owner's module map checked against the actual imports |

Some rules also run code: the owner's one-edit probe test and mutation on changed lines.
- **Pitch line:** "AST analysis is the engine, not the product. The product is the owner's enforceable hygiene policy and the tool that proposes it."
- **Vocabulary judges know:** *architecture fitness functions*, *harness engineering*.

## How rules are mined and checked (no LLM)
Mining is a one-off authoring step that only counts things. The gate itself uses only the frozen, accepted policy.

1. **Facts.** Python `ast` / tree-sitter extract, per function and class: calls, decorators, base classes, caught and raised exceptions, imports, module path, name tokens.
2. **Implicit rules (PR-Miner style).**
   - Count which facts co-occur: "if a function has X, it also has Y".
   - Keep a rule when it holds in at least 10 functions (support) and at least 90 % of cases (confidence).
   - Example: "views with `@login_required` call `check_permissions` (47/50)."
3. **Duplicate-solution rules.** This targets the judges' core risk: a second way to do the same thing.
   - When a helper or policy exists (e.g. `canDispatch`), new code that inlines its body or a normalised equivalent is flagged as a violation.
   - Matching works by normalised predicate or AST hash.
   - New dependencies or utilities that duplicate existing ones are flagged too.
4. **Rules from history (simplified Getafix).**
   - Take the "fix" commits, normalise their before/after hunks (placeholders for names, AST shape only) and group identical patterns.
   - A pattern seen at least N times becomes a candidate: "the before-shape is a known mistake here".
5. **Conventions (simplified NATURALIZE).** Name and layout statistics per kind of name; flag only where the project shows strong consensus.
6. **Owner review.**
   - Candidates are sorted deterministically: confidence, then support, then rule text.
   - The owner accepts, rejects or edits each one.
   - Accepted rules go into `policy.yaml` with an ID, scope, severity and fix hint. The owner can add hand-written rules too.
   - The policy is hashed and frozen.
7. **Gate.**
   - Facts are extracted for the changed files and their importers, and the frozen rules are evaluated.
   - **Each finding has:** the rule ID, error code, symbol, file:line, and its evidence ("47/50 do this; e.g. a.py:12").
   - **Fingerprint:** rule + symbol path + normalised code, so line shifts don't change it.
   - **Result:** a blocking finding means exit code ≠ 0, so the patch can't merge.

**Limits:**
- Mined rules have many false positives, so the owner review is essential.
- History mining needs real fix commits; django has them.
- 24 h scope: steps 1–3 and 6–7 for the MVP; 4–5 simplified, if time allows.

## Owner's target output
The owner wants exactly this table. It has to be our main report:

| | Portal | API | Batch | Sites needed for all to pass |
| :--- | :--- | :--- | :--- | :--- |
| Patch A | PASS | PASS | PASS | 1 |
| Patch B | PASS | FAIL | FAIL | 3 |

"Tests after one edit": apply the new requirement at **one** site, then run each entry point's tests.

**The tool is a pipeline of rules:** facts → rules (each with ID, kind, scope, severity) → findings → gate (exit code). Each rule is one small plugin of kind `pattern`, `graph`, `mined`, `probe` or `command`. The owner turns rules on and configures them in `policy.yaml`.

## SonarQube: what it already does, what we add
*From general knowledge. Run it on A/B before claiming anything.*

**It already has (our baseline, not our pitch):**
- Quality gate with pass/fail on the PR.
- "Clean as you code": the aicek verifys new code only, like our ratchet.
- Copy-paste detection (CPD), complexity, a generic rule set.
- Custom rules, written as plugins.
- An AI-code quality gate and AI CodeFix (LLM-based).

**Why A and B probably look the same to it:**
- CPD needs a block of roughly 10 lines / 100 tokens. `o.ready && !o.hold` is a few tokens.
- AI copies are rarely textual: `!o.hold && o.ready` or `o.isReady() && !o.onHold`.
- No generic rule knows that `canDispatch` already exists.
- Nothing counts edit sites.

**Demo slide:** real SonarQube on A and B gives the same verdict, then our table above. If SonarQube does flag B, the pitch changes.

**What we add:**
1. Rule duplication by meaning, below CPD thresholds.
2. Existing-solution awareness: reuse vs. re-implementation.
3. Edit sites and traceability per entry point.
4. The change-propagation probe.
5. A benchmark of green-but-worse patches.

## Detecting A vs. B (no LLM)
1. **Semantic rule clones.**
   - Collect the boolean conditions (`if`, `return`, `filter`, `assert`) in changed code and in the code they call.
   - Normalise each condition:
     - attribute paths become symbols (`o.ready` → `Order.ready`);
     - local names are erased;
     - `and`/`or` operands are sorted;
     - the condition is rewritten in negation normal form (negations pushed inward).
   - Check equivalence with sympy, or Z3 as a stronger check.
   - Group the equivalent conditions. B has 3 sites; A has 1 site, inside `canDispatch`.
   - Finding: `DUP-001 dispatch condition re-implemented; existing policy canDispatch (orders/policy.py:12)`.
2. **Edit sites and traceability.**
   - The policy declares the entry points (portal, API, batch), or the tool detects them from routes and decorators.
   - A call graph from each entry point to the sites that enforce the rule gives A: 3 → 1 and B: 3 → 3.
   - Owner rule: "a business rule has one definition".
3. **Change-propagation probe (dynamic).**
   - Mutate **one** enforcement site automatically, e.g. append `and False` to the canonical definition or to the first copy.
   - Run each entry point's tests with fixed seeds.
   - A: every path rejects. B: only the portal rejects.
   - This produces the owner's table without a human writing the label check.
4. **Mined backing.** "The other 12 order rules are named functions in `policy.py`; this one is inlined 3×."

## Benchmark: green-but-worse patches by inlining
- **Make B cases:** pick a condition function in django that is called from at least 3 places, and inline it at every call site with a deterministic transform (LibCST).
  - Inlining preserves behaviour, so **the tests stay green by construction**.
  - The result is a known "B" case.
- **Variants:** rename variables, reorder operands and rewrite with De Morgan's laws, so the cases look like real AI rewrites.
- **Make A cases:** extract-function turns a B back into an A.
- **Ground truth is known,** so we can report the detection rate and false alarms on a real repo. That backs the 40-point criterion with numbers.
- **Limit:** this covers duplicated conditions. Other "second ways" need other methods: a second HTTP client, a second date library, a second error convention. They're covered by mined rules, owner rules and the new-dependency rule.

## Beyond duplication: methods and their limits
We don't judge "well-written" in the abstract. We measure the **cost of the next change** (the owner's own metric) and **consistency with the project**. Whether the logic is *correct* stays the job of the tests; we check whether those tests really pin the behaviour.

| Method | Detects | Limit |
| :--- | :--- | :--- |
| **AST facts** | Rule clones, complexity, nesting, size, broad `except`, test tampering | Syntax only; no meaning |
| **Graphs** (import, call, data flow) | Layer violations, cycles, coupling, rule sites per entry point, shotgun changes | Dynamic dispatch, reflection, DI frameworks; we under-approximate and say so |
| **Mined conventions** | "This project does X like this": helpers, error handling, naming; deviation = second way | Needs consensus in the repo; false positives, so the owner accepts each rule |
| **Owner declarations** | Business knowledge we can't infer: where rules live (`domain/policy.py`), entry points, "money is `Decimal`", "DB only via repositories", invariants | Only as good as what the owner writes down; we report what isn't covered |
| **Execution** (fixed seeds, Docker) | Change propagation (the table), mutation on changed lines (do tests notice?), diff coverage, property tests for declared invariants, differential base-vs-head runs | Needs tests per entry point; slower; run on the diff only |
| **History** (git) | Hotspots, co-change coupling, drift trend over commits | Needs history; trends, not a gate |

**What we can't do:**
- Decide whether a requirement was understood correctly.
- Decide whether a name is meaningful.
- Decide whether an abstraction is "right" in a deep sense.

We list these limits in the report instead of hiding them.

## Rule catalog
**Where rules come from:**
- **Built-in templates:** the owner only configures thresholds and scopes.
- **Mined** from the repo.
- **AI-drafted** from the README, CONTRIBUTING, ADRs or the owner's notes. The organizers allow this.
  1. A drafted rule carries good and bad example snippets, like Semgrep rule tests. It must flag the bad ones and pass the good ones.
  2. It is run on the whole repo, and its hit count plus a few example hits are shown to the owner.
  3. The owner approves it, and it is frozen with a hash.

  After that, no AI is involved.

### DUP: a second way to do what the project already does (the core risk)

| ID | Rule | Check | Source |
| :--- | :--- | :--- | :--- |
| DUP-001 | Business condition re-implements an existing named policy (`o.ready && !o.hold` vs. `canDispatch`) | Normalised condition + solver | Built-in |
| DUP-002 | New function near-identical to an existing one | AST hash + MinHash | Built-in |
| DUP-003 | Same business constant in several places (VAT `0.21` ×3) | Literal values + where they're used | Built-in |
| DUP-004 | New dependency duplicates an existing one (`httpx` next to `requests`) | Lockfile diff + owner's map of which library does which job | Owner / AI |
| DUP-005 | Own copy of a shared concern (retry, `os.environ`, logging) when a project helper exists | Usage counts ("94 % go through `settings`") | Mined |
| DUP-006 | Same `if status == …` chain in several places | Normalised branch structure | Built-in |

### CHG: cost of the next change (the owner's table)

| ID | Rule | Check | Source |
| :--- | :--- | :--- | :--- |
| CHG-001 | A rule change needs more than 1 edit site | Call graph from entry points | Built-in |
| CHG-002 | An entry point doesn't delegate to the declared policy (owner's `canDispatch` example) | Call graph + no inline decision | Owner / proposed from DUP-001 |
| CHG-003 | One edit doesn't reach all entry points | Probe: change 1 site, run each entry point's scenario | Built-in + scenario YAML |
| CHG-004 | Small feature touches more than N modules | Diff statistics | Built-in |
| CHG-005 | Complexity, length or nesting over the threshold in changed functions | lizard | Built-in |

### ARC: architecture

| ID | Rule | Check | Source |
| :--- | :--- | :--- | :--- |
| ARC-001 | Import breaks the owner's layer map | import-linter / dependency-cruiser | Owner / AI from ADRs |
| ARC-002 | New import cycle | Import graph | Built-in |
| ARC-003 | Business condition outside the domain layer | Pattern + layer map | Owner / AI |
| ARC-004 | DB access outside repositories | Pattern + layer map | Owner / AI / mined |

### CON: project conventions

| ID | Rule | Check | Source |
| :--- | :--- | :--- | :--- |
| CON-001 | Implicit rule broken ("views with `@login_required` call `check_permissions`", 47/50) | Co-occurrence mining | Mined |
| CON-002 | Error convention broken (the project raises domain exceptions; new code returns `None` or uses a broad `except`) | Mined usage + ruff | Mined |
| CON-003 | Money is `Decimal` | Type check + ast-grep + typeguard; reports coverage | Owner / AI |
| CON-004 | Datetimes carry a timezone | Pattern | Mined / AI |
| CON-005 | Name breaks the project's naming pattern | Name statistics | Mined |

### TST: tests

| ID | Rule | Check | Source |
| :--- | :--- | :--- | :--- |
| TST-001 | Assertion removed or loosened; test skipped or `xfail`ed | AST diff of test files | Built-in |
| TST-002 | A changed line can change without any test failing | Mutation on changed lines | Built-in |
| TST-003 | New entry point without a test | Call graph + test map | Built-in |
| TST-004 | Code changed without a matching test change | Diff rule | Owner |

### GATE: the gate's own integrity (requested by the owner)

| ID | Rule | Check | Source |
| :--- | :--- | :--- | :--- |
| GATE-001 | The PR changes the gate's rules (`policy.yaml`, rule files, scenario YAML, probe tests) → flagged for explicit review, with a diff of what is checked before vs. after | Path diff + policy hash change | Built-in |

**Finding format:** what, where, why, cost, fix, plus versions.
```
BLOCK  DUP-001  dispatch condition re-implemented
  where   api/orders.ts:41, batch/run.ts:88   (portal/views.ts:17 is canonical)
  why     `o.ready && !o.hold` ≡ body of canDispatch (orders/policy.ts:12)
          12/12 other order rules in this repo are named functions in policy.ts
  cost    rule change needs 3 edit sites; probe: API FAIL, Batch FAIL after 1 edit
  fix     call canDispatch(o) instead
  rule    policy.yaml@a3f9…  tool v0.1.0   fingerprint 7c1e…
```

**24 h MVP:**
- **Core of the demo:** DUP-001, CHG-001 to CHG-003 (the owner's table), TST-001 and GATE-001.
- **Showing the rule pipeline:** ARC-001, CON-001 and CON-003, with one rule AI-drafted and approved live.
- **Everything else** is the extensibility story.

## Rules from a reference package (by example)
The owner writes **one exemplary feature by hand**: how everything else should be written. The tool derives rules from it deterministically.

1. **Template with roles.** A small `template.yaml` (or `// @role` comments) marks the parts:
   - `entry`: portal/API/batch handlers
   - `policy`: e.g. `canDispatch` in `policy.ts`
   - `repo`: persistence
   - `test`: accept/reject tests per policy
2. **Facts extracted from the template** (tree-sitter), limited to the kinds of facts we support:
   - **Layout:** a feature has `policy.ts`, handlers in `api/`, `portal/` and `batch/`, and a test file per policy.
   - **Dependencies:** entry → policy and entry → repo are allowed; entry → db is not.
   - **Call obligations:** an entry calls a `policy` function before its side effect (`dispatch()`); it has no inline condition on domain fields.
   - **Naming:** policy functions are `canX` or `isX`.
   - **Tests:** each policy has accept and reject cases.
3. **Generalised by role, not by name.** "Every `entry` delegates to a `policy`" applies to every feature that matches the role globs, not only to the dispatch example.
4. **Rules are emitted into `policy.yaml`.** The owner prunes them, and they are frozen.
   - The same template always gives the same rules.
   - A change to the template is a GATE-001 review.
5. **Self-test:**
   - The template must pass its own rules.
   - A known-bad sample (Patch B) must fail.
6. **Evidence cites the template:**
   ```
   FAIL api.ts:42 (apiDispatch) CHG-002: entry does not delegate to a policy
        expected shape: templates/feature/api.ts:8 → canX(order)
   ```

**Why it fits:**
- The owner writes **code, not YAML**: the "project hygiene" from the meeting.
- It's deterministic and more controllable than mining.
- The template doubles as documentation, and as context agents can copy.

**Limits:**
- Only the fact kinds we implement are derived.
- Anything specific to the template (names, literal values) must not become a rule. Roles and owner pruning handle that.
- One template covers one feature shape; different feature shapes need several templates.

**Existing tools: none turns a reference package into structural rules** (searched 2026-11-28).

| Tool / work | What it generates | Gap vs. our idea |
| :--- | :--- | :--- |
| Semgrep Assistant | One rule from a bad + good snippet + prompt; tested on both. LLM-based, sends code to OpenAI | One pattern at a time, security-oriented; no layout, dependencies or roles |
| Trail of Bits `semgrep-rule-creator` | Claude Code skill that writes Semgrep rules | Same: single pattern rules, LLM |
| RhoSynth (arXiv 2204.08643) | Synthesises rules from **labelled examples** (30+ Java code-quality rules) | Needs labelled bad/good changes, not one exemplar; Java |
| MLinter (arXiv 2301.10082) | Learns coding practices from tagged examples (CodeBERT) | ML classifier, not deterministic rules |
| NATURALIZE, style-analyzer | Naming and formatting conventions from the codebase | Style only, no architecture |
| ArchLint (UFMG, 2013–2015; TypeScript version) | Mines architecture patterns (association rules + version history) to find divergences/absences. Precision 41–89 % | Needs a component spec first; finds violations, doesn't emit rules |
| LintCFG (arXiv 2602.07783, FSE 2026) | Natural-language coding standard → linter config (LLM + DSL) | From prose, not from code; existing linter rules only |
| ArchUnit `FreezingArchRule`, PHPArkitect baseline | Records current violations as a baseline | Ratchet, not rule generation |

**What we can claim:**
- The pieces exist: pattern rules from examples, convention mining, architecture conformance.
- **We found no tool that derives layout, dependency and call-obligation rules by role from one hand-written reference feature.** That's our angle, stated as "we found none", not "none exists".

**Reuse:** Semgrep's good/bad example testing is our step 5 (self-test). ArchLint's absence/divergence terms are our wording for findings.

Sources:
- [Semgrep Assistant custom rules](https://semgrep.dev/blog/2024/easily-create-custom-sast-guardrails-with-human-language-and-semgrep-assistant-ai)
- [Trail of Bits skill](https://trailofbits.com/skills/semgrep-rule-creator/)
- [RhoSynth](https://www.arxiv.org/pdf/2204.08643)
- [MLinter](https://arxiv.org/abs/2301.10082v1)
- [style-analyzer](https://ar5iv.arxiv.org/html/1904.00935)
- [ArchLint (EMSE 2015)](https://www.llp.dcc.ufmg.br/Publications/Journal2016/2015_emse.pdf)
- [ArchLint for TypeScript](https://sol.sbc.org.br/index.php/sbes/article/download/37076/36861)
- [LintCFG](https://arxiv.org/html/2602.07783v1)
- [ArchUnit freeze (ArchTest docs)](https://hexdocs.pm/arch_test/freezing.html)

## Quality metrics beyond SonarQube and linters
*The references are from memory (author, year); verify them before citing. "Where it exists" is also from general knowledge.*

All metrics are computed as a **delta per PR** (base → head). A metric becomes a gate rule through a threshold or a "must not increase" condition, e.g. "approach entropy for HTTP must not increase".

### Consistency: "a second way"

| Metric | What it measures | Where it exists | Notes |
| :--- | :--- | :--- | :--- |
| **Approach entropy per concern** ★ | For each concern (HTTP client, config, errors, logging, dates, validation, dispatch rules): the distribution of the *ways* it's solved. Shannon entropy: 0 = one way; it grows with every new way | Not found | Concerns and their alternatives come from the owner, the template or mining. **Our core metric** |
| **Reuse ratio** ★ | In new code: calls to existing project symbols vs. newly defined functions and types. AI tends to write new code instead of reusing | Not found | Low ratio + DUP hit = re-implementation |
| **Vocabulary consistency** | New identifiers that use synonyms of terms in the owner's glossary (`client`/`customer`, `ship`/`dispatch`). DDD's "ubiquitous language" | Research on identifier quality (Lawrie et al.) | Needs an owner glossary; simple and explainable |
| **Type / schema clones** | Two DTOs or models with the same fields; the same validation in several places | Not in SonarQube CPD | Structural, normalised by field set |

### Changeability: cost of the next change

| Metric | What it measures | Where it exists | Notes |
| :--- | :--- | :--- | :--- |
| **Degree of scattering** ★ | How many modules or functions implement one concern or rule (Eaddy et al., 2008: scattering correlates with defects) | Research | Generalises our edit-sites count |
| **Propagation cost** | Share of the system that a change can reach through transitive dependencies (MacCormack et al., 2006) | DV8 / research | Delta per PR from the import graph |
| **Decoupling level** | How well the system splits into independently changeable modules (Mo et al., ICSE 2016) | DV8 (commercial) | Heavier; "next" |
| **Entry-point → decision depth** | How many hops and files a reader must follow from an entry point to where a rule is decided | Not found | Proxy for "where does the rule live" |
| **Speculative generality** | Interfaces with one implementation, unused parameters, wrappers that only forward calls. AI tends to over-engineer | Partly (dead-code tools) | Small `ast` checks |

### Hidden coupling (needs git history)

| Metric | What it measures | Where it exists | Notes |
| :--- | :--- | :--- | :--- |
| **Modularity violations** | Files that change together without any code dependency (Wong et al., ICSE 2011) | CodeScene (change coupling), DV8 | The PR touches a known co-change pair but only one side |
| **Architecture hotspot patterns** | Unstable interface, cross-module cycle, implicit cross-module dependency (Xiao et al., ICSE 2016) | DV8 | Pick 1–2 patterns |
| **Change entropy** | How scattered a change is over files (Hassan, ICSE 2009: predicts faults) | Research | Cheap, per PR |
| **Tangled PR** | One PR touching several unrelated concerns | Research | From the concern map |

### Tests

| Metric | What it measures | Where it exists | Notes |
| :--- | :--- | :--- | :--- |
| **Mutation score on changed lines** | Do tests notice behaviour changes in the diff? | mutmut / Stryker; not SonarQube | Slow; diff only |
| **Assertion density / strength** | Assertions per test; weak assertions (`is not None`) | Research / small linters | Simple `ast` |
| **Policy → test traceability** | Every policy or rule function has accept and reject tests | Not found | Fits the template idea |
| **Entry-point scenario coverage** | Every entry point has a scenario for each policy (the owner's table) | Not found | CHG-003 |

### Configuration and dependencies

| Metric | What it measures | Where it exists | Notes |
| :--- | :--- | :--- | :--- |
| **Config sprawl** | New env vars, flags and settings per PR; flags never removed | Not found | Diff + pattern |
| **Dependency weight** | New direct and transitive dependencies per PR; duplicate-purpose dependencies (DUP-004) | Partly (Dependabot, audit tools) | From the lockfile |

**Pick for the MVP:** approach entropy, reuse ratio and degree of scattering. They measure the declared risk directly and can be explained in one sentence each. **Next:** propagation cost, vocabulary consistency, policy → test traceability.

## Score: the "krab" inspiration
The name matches the **CRAP metric** (*Change Risk Anti-Patterns*, Savoia & Evans, 2007; tool crap4j). It is not from the 1970s, but it is built on McCabe's complexity (1976):

`CRAP(m) = comp(m)² × (1 − cov(m)/100)³ + comp(m)`
- **comp** is cyclomatic complexity; **cov** is test coverage in percent.
- **Full coverage:** the score equals the complexity.
- **No coverage:** the score is comp² + comp.
- The usual flag threshold is 30. Above complexity 30, no amount of coverage brings the score under it.
- A Rust port, cargo-crap, is used as a CI gate.

**Another candidate:** the Maintainability Index (Oman & Hagemeister, 1992). It combines the 1970s metrics (Halstead volume, McCabe complexity, lines of code): `MI = 171 − 5.2 ln V − 0.23 G − 16.2 ln LOC`. Ask which one the judges meant.

**Our score: same idea, with our risk built in.** A per-function change-risk score that extends CRAP with the cost of change:
```
risk(m) = CRAP(m) × (1 + dup(m)) × sites(m)
  dup(m)   = 1 if the function re-implements an existing policy/helper (DUP-*), else 0
  sites(m) = edit sites of the rules it touches (1 = canonical)
PR score = Σ risk over changed functions, plus approach-entropy delta × weight
```
- **The formula is published in the report and computed deterministically.**
- **Weights live in `policy.yaml`,** so they are owner-tunable and versioned.
- **The gate is decided by blockers, not by the score.** The score ranks issues and shows the trend. Thresholds on the score are optional, e.g. "PR score must not increase".

**Report layout:**
- Verdict (PASS / FAIL) and the score with its formula.
- Issues grouped **blocker → high → medium → low**, each with rule ID, file:line, evidence and fix hint.
- The owner's table, when a probe ran.

**Example on the owner's A/B case:** every function is complex 2 and fully covered, so CRAP = 2.
- **Patch A:** risk = 2, a single site.
- **Patch B:** each copy has risk 2 × 2 × 3 = 12, so three copies give 36.

## Fix loop: `check` → `fix` → `loop` → PR → CI
| Command | What it does | Deterministic? |
| :--- | :--- | :--- |
| `aicek verify` | Runs all rules, then prints the score and the issues by severity. Exit code = gate | **Yes** |
| `aicek patch [-b|-h|-m|-l|-nX]` | Spawns a coding agent with each finding as a task: rule, location, evidence, fix hint, and the matching excerpt from the reference package. Then reruns `check` | No (the agent); the result is judged by `check` |
| `aicek patch --max-iter 5` | Repeats fix → verify (default: one pass, no repeat) until no blockers remain and the score is under the threshold, or the budget runs out. Logs each iteration | No; every iteration's verdict is deterministic |
| CI step | Reruns `aicek verify` on the PR and confirms PASS. Optionally compares the report hash with the one committed locally | **Yes** |

**Guards:**
- **The agent may not edit the gate's rules or weaken tests.** GATE-001 and TST-001 catch it, so the gate also polices its own fixer.
- **Each fix is a separate commit** with the findings it addresses, so the developer can review it or revert it.
- **Agent options:**
  - Claude Code headless (`claude -p`).
  - An open agent (OpenCode, aider) on the PERUN API, e.g. `gpt-oss-120b`.
  - Or the agent just gets the findings as a task list.
- **The same pattern as AlphaEvolve and GenProg:** a non-deterministic generator, a deterministic evaluator.

Sources:
- [CRAP formula (cargo-crap source)](https://docs.rs/crate/cargo-crap/0.4.0/source/src/score.rs)
- [CRAP metric guide (Better Stack)](https://betterstack.com/community/guides/ai/crap-metric/)

## external-research.txt: what we take
Reviewed by Gemini and checked against challange.md.

**Take:**
- **Rule file:** one `rules.yaml`. Each rule has an ID, severity, path scope and fix hint.
- **Rule kinds:**
  - `pattern`: ast-grep
  - `boundary`: import-linter
  - `diff`: e.g. "a change to X needs a test change", "no new dependency outside the allow-list", "no edits in generated code"
  - `command`: any program with an exit code
- **Scoping and cache:** diff + reverse-dependency scoping; cache key = rule version + file hash + dependency hashes.
- **Baseline and ratchet for large existing repos:**
  - Old violations only warn; new ones block.
  - The baseline shrinks as old violations get fixed.
- **Honest coverage:** list owner practices that can't be checked deterministically, instead of pretending to cover them.
- **Scaling chart:** check time vs. repo size for a full scan, a diff-scoped run and diff + warm cache. Show only measured numbers.
- **Prior art to verify and name:** rulewarden, ruleproof, agents-md-ci-gate (small projects, "no model in the verdict"). Our additions: rule mining, duplicate-solution detection, stable fingerprints, scale.

**Skip:**
- Claude Code hooks and agent-token benchmarks. Our brief is a merge gate, not an agent loop.
- The 100M-LOC framing.
- The AGENTS.md→rules compiler.

**Don't cite without checking:**
- Most of the 2026 references: the ETH AGENTS.md study, OpenAI/InfoQ/Devoxx, LintEval.
- The Meta/Google/Uber statistics.
- The Claude Code hook internals.

## What human review actually delivers
Microsoft's study of code review [6]:
- Finding defects is the top *expectation*, but only a small share of review comments are about defects.
- **Knowledge transfer** and shared code ownership are major outcomes.
- Most reviewer time goes into understanding the context.

So an automated reviewer can take over the *mechanical* part (consistent policy enforcement), not all of what review does.

## Sources
1. [Thinking Machines: Defeating Nondeterminism in LLM Inference](https://thinkingmachines.ai/blog/defeating-nondeterminism-in-llm-inference/), [summary (Simon Willison)](https://simonwillison.net/2025/Sep/11/defeating-nondeterminism)
2. [Measuring Determinism in LLMs for Software Code Review (arXiv 2502.20747)](https://arxiv.org/pdf/2502.20747)
3. [State of AI code review 2026 (Semgrep's approach)](https://dev.to/rahulxsingh/the-state-of-ai-code-review-in-2026-trends-tools-and-whats-next-2gfh)
4. [Qodo rules system](https://www.qodo.ai/questions), [AI code review tools 2026](https://dev.to/heraldofsolace/the-best-ai-code-review-tools-of-2026-2mb3)
5. [OpenCodeReview (arXiv 2608.09290)](https://arxiv.org/abs/2608.09290v1)
6. [Bacchelli & Bird, ICSE 2013](https://web.eecs.umich.edu/~weimerw/2018-481/readings/codereview.pdf)
