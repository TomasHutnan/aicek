# 4 — Green CI Lies

**Owner:** Michal Kovacik ("Mizo", TELIT)

**Goal:** a **deterministic quality gate** for AI-generated code.
- **Rules:** clear, checkable quality rules defined for the project.
- **Same inputs, same decision:** the same code, rules and tool versions give the same decision, and the gate names the rule that was violated.
- **A failed gate blocks the merge,** even when all functional tests pass.
- **Core problem:** AI writes good code but introduces a **new way to solve something the project already handles**.
  - As these patterns pile up, people and agents spend time working out which approach to follow, where a rule lives, and what a change affects.
  - Quality **degrades slowly** while CI stays green, and implementation becomes the bottleneck again.
  - **Aim:** the codebase stays readable, consistent and easy to change as it grows.
- **Delivery is open:** a CLI, a VS Code extension, or a CI check. It does not have to run in CI.
- Declare **one risk**, show that the tool separates lower- from higher-risk code, and back the result with evidence pointing to code.

## Judging

| Criterion | Points |
| :--- | :--- |
| Risk assessment: distinguishes higher- and lower-risk changes in the declared scope | 40 |
| Reproducibility: same code, rules and tool versions → same result | 30 |
| Evidence: shows the measurement behind the result | 20 |
| Usability: developers can run and use it | 10 |

Each team declares its risk. The judges check that the tool separates two cases in that scope, that they can rerun it, and that the report explains the evidence.

## Deliverables
- Source code, rules and configuration.
- **One run command** plus a short setup guide.
- An evidence report.
- A demo comparing lower- vs. higher-risk code. **Both must pass the existing tests or CI.**

## Owner's example and hint
Two AI patches enforce the same dispatch rule (portal, API, batch):
- **Patch A** names one policy (`canDispatch`).
- **Patch B** copies `o.ready && !o.hold` three times.

Both pass CI.

Suggested experiment:
1. New requirement: every order needs a shipping label. Write the same accept/reject tests for each path.
2. Add the label check at **one** location in each patch and rerun the tests. Expected: Patch A passes on all paths and needs 1 edit site; Patch B passes on the portal only and needs 3 edit sites.
3. Report the exact diff and the failing test for each missed path.

Other angles: how traceable a rule is from each entry point, and which small behaviour changes the tests would miss. SonarQube (duplication, coverage) is fine as a *baseline*; show what we add on top.

## Data
None provided. We hand-write the demo patches ([roadmap.md](roadmap.md#demo-setup)).

## Clarified by organizers
**General:**
- Judges evaluate **our demo only**. They watch it; they don't run the tool themselves. A **PoC** is enough.
- **Third-party tools are allowed.** What counts is a good idea, presented well; the solution doesn't have to be complete.
- **Score + fix loop (later consultation):**
  - The tool outputs a **score** that combines metrics with a mathematical function. Judges named a "krab/crab" metric as inspiration; probably **CRAP**, see [score.md](score.md).
  - It also outputs issues listed by severity, with blockers.
  - The developer either fixes the issues by hand or runs a **`fix`** command that spawns agents to fix them, or **`loop`**, which repeats fix + check until the result is satisfactory. We ship both as `aicek patch` (`--max-iter N` for the loop, [cli.md](cli.md#patch)).
  - The developer opens a PR only once the result is satisfactory. **CI just reruns `check` and confirms.**
- They value **deterministic** assessment, **extensible** code, and **large repos and large changes**.
- **Delivery:** a CLI that runs on pull requests. The **code** must be deterministic, not an AI's answer.

**Owner meeting:**
- The **project owner defines good practices and "hygiene"** that keep the code extensible over years.
- Same diff 10× → same findings and error codes.
- Goal: replace human review so code gets produced faster.

**Judge statement:**
- They want a **gate**: PASS/FAIL plus the violated rule. A failed gate blocks the merge even when tests pass.
- The central risk: a second way of doing what the project already does.

**Consultations (Slack):**
- **What's allowed:**
  - Static analysis is fine. Style, project structure rules and test coverage of new features are "the right direction".
  - **AI may help design rules or tests.**
  - The **merge decision** must run a concrete check that gives the same PASS/FAIL for the same code, inputs, rules and tool versions.
- **Rules per repo:**
  - Initialising a rule set for the repo (when the tool is added) is a good direction.
  - **Owner's example:**
    - The config states that portal, API and batch delegate the dispatch decision to the shared policy `canDispatch`.
    - A static AST check verifies all three paths use it.
    - When the label requirement arrives, only the policy's body changes; the same check keeps guarding.
- **Behavioural tests (optional):**
  - Endpoints, inputs and expected results go in config or test files; AI may write them.
  - When requirements change, the expectations are updated together with the code.
- **PoC scope:** **one such scenario** plus evidence of why the tool rejected a patch despite green CI.
- **The runner itself may be a simple loop over the config.** The value is **what a check detects and how it proves it**.
- **Evidence:**
  - Static: the location where the decision bypasses the policy, with the line taken from the AST node (e.g. `api.ts:42`).
  - Behavioural: the concrete input with expected vs. actual result (e.g. "API accepted an order without a label").
  - **Where a missing call is flagged:** a missing call has no line of its own.
    - If the parser finds the handler's own dispatch condition, flag that condition's line.
    - Otherwise flag the start of the handler, e.g. `FAIL api.ts:42 (apiDispatch) – handler does not use the shared canDispatch`.
    - The line is taken from the AST node's position on every run.
  - **One check may simply be written by hand:**
    - The config names the handlers and the expected policy.
    - The check finds them in the current code and produces the evidence. **That is the part that matters.**
    - Generating tests from human input is optional.
- **Rule changes:**
  - Code and tests may change in the same PR.
  - If a PR changes **the gate's own rules**, flag that explicitly for review.

## Open questions and how we answered them
| Question | Our answer |
| :--- | :--- |
| Must the demo patches be AI-generated, with saved prompts? | Unanswered. Ours are hand-written ([roadmap.md](roadmap.md#demo-setup)); we can regenerate them with saved prompts if asked |
| Is Python fine for the demo? | Unanswered. We use TypeScript, like the owner's `api.ts` example |
| Which metric is "krab"? | Unanswered. We read it as **CRAP** and explain why in [score.md](score.md) |
| May old violations go on a baseline so only new ones block? | We did it without asking: `gate.only_new` compares fingerprints against the base snapshot ([config-format.md](config-format.md#gate)) |
