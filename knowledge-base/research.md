# Research: prior art and sources

Researched 2026-11-28. What other tools and papers do, and what we take from them.
Our own design lives elsewhere: rules in [rules.md](rules.md), score in [score.md](score.md), why no LLM in the verdict in [determinism.md](determinism.md).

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


## SonarQube
*From general knowledge. Run it on A/B before claiming anything.*

**It already has (our baseline, not our pitch):**
- Quality gate with pass/fail on the PR.
- "Clean as you code": the gate checks new code only, like our `only_new`.
- Copy-paste detection (CPD), complexity, a generic rule set.
- Custom rules, written as plugins.
- An AI-code quality gate and AI CodeFix (LLM-based).

**Why A and B probably look the same to it:**
- CPD needs a block of roughly 10 lines / 100 tokens. `o.ready && !o.hold` is a few tokens.
- AI copies are rarely textual: `!o.hold && o.ready` or `o.isReady() && !o.onHold`.
- No generic rule knows that `canDispatch` already exists.
- Nothing counts edit sites.

## Rules from examples: prior art
For our design see [reconfig.md](reconfig.md#2-reference-package-by-example).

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

**Reuse:** Semgrep's good/bad example testing is our self-test step. ArchLint's absence/divergence terms are our wording for findings.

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

## sources/external-research.txt: what we take
Reviewed by Gemini and checked against challenge.md.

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
7. [PR-Miner (FSE 2005)](https://www.cs.purdue.edu/homes/xyzhang/fall07/Papers/PRMiner.pdf)
8. [NATURALIZE (arXiv 1402.4182)](https://arxiv.org/pdf/1402.4182), [project page](https://groups.inf.ed.ac.uk/naturalize/)
9. [Getafix (arXiv 1902.06111)](https://arxiv.org/abs/1902.06111v1)
10. [CRAP formula (cargo-crap source)](https://docs.rs/crate/cargo-crap/0.4.0/source/src/score.rs), [CRAP metric guide (Better Stack)](https://betterstack.com/community/guides/ai/crap-metric/)
