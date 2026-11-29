# Research: prior art and sources

Researched 2026-11-28. What other tools and papers do, and what we take from them. Our own design: [rules.md](rules.md), [score.md](score.md), [determinism.md](determinism.md).

## Existing tools
| Tool | Approach | Relevance |
| :--- | :--- | :--- |
| Semgrep | Deterministic YAML pattern rules; its AI only helps *write* rules [3] | Model for "LLM at authoring time, not review time" |
| ast-grep, import-linter, dependency-cruiser, ArchUnit *(details unverified)* | Pattern and architecture rules (allowed imports, layers) | We use ast-grep and dependency-cruiser as rule engines |
| Danger *(unverified)* | PR hygiene rules in code | Process hygiene, not our scope |
| Qodo, CodeRabbit, Greptile, Copilot review | LLM review with custom rules or guidelines [4] | Closest commercial match, but non-deterministic by design |
| OpenCodeReview (arXiv 2608.09290, Aug 2026) [5] | Rule-guided dispatch (deterministic) around an LLM reviewer: SEM-F1 25.1 % vs. 11.6 % for Claude Code with 5-15× fewer tokens; recall lower (20.0 % vs. 28.9 %) | Even the paper with "determinism" in its title doesn't measure run-to-run consistency of the reviewer (the authors list it as a threat to validity). Supports our design without an LLM |

## Non-LLM research we extend
| Work | What it does | Our use |
| :--- | :--- | :--- |
| PR-Miner (Li & Zhou, 2005) [7] | Frequent-itemset mining of implicit rules; 16 of the top 60 reported violations were confirmed Linux bugs | Mining the project's own rules; the owner accepts them (`reconfig`) |
| NATURALIZE (Allamanis et al., 2014) [8] | Learns naming/formatting conventions; suggests only on consensus | Naming conventions in `reconfig` |
| Getafix (Facebook, 2019) [9] | Mines fix patterns into lint rules and autofixes | Idea only: rules from fix history |
| Reflexion models (Murphy et al., 1995) *(general knowledge)* | Intended vs. actual architecture: convergences, divergences, absences | Wording for architecture drift findings |
| CRAP (Savoia & Evans, 2007) [10] | Change-risk metric: complexity vs. coverage | The base of our score ([score.md](score.md)) |

## SonarQube
*General knowledge; run it on A and B before claiming anything.*
- **It already has** (our baseline, not our pitch): a pass/fail quality gate on the PR, "clean as you code" on new code only (like our `only_new`), copy-paste detection (CPD), complexity, custom rules as plugins, and an AI-code gate and AI CodeFix (LLM-based).
- **Why A and B probably look the same to it:** CPD needs a block of roughly 10 lines / 100 tokens, and `o.ready && !o.hold` is a few tokens; AI copies are rarely textual (`!o.hold && o.ready`, `o.isReady() && !o.onHold`); no generic rule knows that `canDispatch` already exists; nothing counts edit sites.

## Rules from examples: prior art
We found no tool that derives layout, dependency and call-obligation rules by role from one hand-written reference feature. That is stated as "we found none", not "none exists". Not built yet ([reconfig.md](reconfig.md#not-built-ideas)).

| Tool / work | What it generates | Gap |
| :--- | :--- | :--- |
| Semgrep Assistant; Trail of Bits `semgrep-rule-creator` | One rule from a bad + good snippet; LLM-based | Single patterns, security-oriented |
| RhoSynth (arXiv 2204.08643), MLinter (2301.10082) | Rules or classifiers learned from labelled examples (Java) | Need labelled bad/good changes, not one exemplar |
| ArchLint (UFMG, 2013-2015; TypeScript version) | Mines architecture patterns; precision 41-89 % | Needs a component spec first; finds violations, emits no rules |
| LintCFG (arXiv 2602.07783) | Natural-language standard → linter config | From prose, not code |
| ArchUnit `FreezingArchRule` | Records current violations as a baseline | A ratchet, not rule generation (ours: `gate.only_new`) |

**Reuse:** Semgrep's good/bad example testing is our self-test step.

## From the team's external research notes (`sources/external-research.txt`)
- **Taken:** one rule file with ID, severity, path scope and fix hint; rule kinds pattern (ast-grep), boundary (dependency-cruiser) and command; diff + reverse-dependency scoping; a baseline so old violations don't block (our `only_new`); listing what can't be checked deterministically (our `notChecked`).
- **Skipped:** agent hooks and token benchmarks (our brief is a merge gate), the 100M-LOC framing, an AGENTS.md → rules compiler.
- **Don't cite without checking:** most 2026 references in those notes (the ETH AGENTS.md study, OpenAI/InfoQ/Devoxx, LintEval), the Meta/Google/Uber statistics, Claude Code hook internals.

## What human review delivers
Microsoft's study [6]: finding defects is the top expectation but a small share of comments; knowledge transfer and code ownership are major outcomes; most reviewer time goes into understanding context. So an automated reviewer can take over the mechanical part (consistent policy enforcement), not all of review.

## Sources
1. [Thinking Machines: Defeating Nondeterminism in LLM Inference](https://thinkingmachines.ai/blog/defeating-nondeterminism-in-llm-inference/)
2. [Measuring Determinism in LLMs for Software Code Review (arXiv 2502.20747)](https://arxiv.org/pdf/2502.20747)
3. [State of AI code review 2026 (Semgrep's approach)](https://dev.to/rahulxsingh/the-state-of-ai-code-review-in-2026-trends-tools-and-whats-next-2gfh)
4. [Qodo rules system](https://www.qodo.ai/questions), [AI code review tools 2026](https://dev.to/heraldofsolace/the-best-ai-code-review-tools-of-2026-2mb3)
5. [OpenCodeReview (arXiv 2608.09290)](https://arxiv.org/abs/2608.09290v1)
6. [Bacchelli & Bird, ICSE 2013](https://web.eecs.umich.edu/~weimerw/2018-481/readings/codereview.pdf)
7. [PR-Miner (FSE 2005)](https://www.cs.purdue.edu/homes/xyzhang/fall07/Papers/PRMiner.pdf)
8. [NATURALIZE (arXiv 1402.4182)](https://arxiv.org/pdf/1402.4182)
9. [Getafix (arXiv 1902.06111)](https://arxiv.org/abs/1902.06111v1)
10. [CRAP formula (cargo-crap source)](https://docs.rs/crate/cargo-crap/0.4.0/source/src/score.rs), [CRAP metric guide (Better Stack)](https://betterstack.com/community/guides/ai/crap-metric/)
11. Rules-from-examples: [Semgrep Assistant](https://semgrep.dev/blog/2024/easily-create-custom-sast-guardrails-with-human-language-and-semgrep-assistant-ai), [Trail of Bits skill](https://trailofbits.com/skills/semgrep-rule-creator/), [RhoSynth](https://www.arxiv.org/pdf/2204.08643), [MLinter](https://arxiv.org/abs/2301.10082v1), [ArchLint (EMSE 2015)](https://www.llp.dcc.ufmg.br/Publications/Journal2016/2015_emse.pdf), [ArchLint for TypeScript](https://sol.sbc.org.br/index.php/sbes/article/download/37076/36861), [LintCFG](https://arxiv.org/html/2602.07783v1), [ArchUnit freeze](https://hexdocs.pm/arch_test/freezing.html)
