# `aicek reconfig`: proposing rules (stretch)

Rescans the codebase and proposes new entries for [aicek.yml](config-format.md). The owner accepts or rejects each one; accepted entries are written to the config, which then needs GATE-001 approval like any other config change. **After that no AI is involved.**

Proposals come from three sources. Each proposal shows its hit count on the repo and a few example hits.

## 1. Mining (deterministic, no LLM)
Mining only counts facts. The gate itself uses only the frozen, accepted config.

1. **Facts** per function and class (the same ts-morph facts `verify` uses): calls, decorators, base classes, caught and thrown errors, imports, module path, name tokens.
2. **Implicit rules, PR-Miner style:** count which facts co-occur ("a function that has X also has Y"). Keep a rule with support ≥ 10 and confidence ≥ 90 %. Example: "handlers with `@auth` call `checkPermissions` (47/50)". Becomes CON-001.
3. **Named-policy candidates:** conditions that DUP-001 finds equivalent in several places become a proposed `policies` entry with the sites as `used_by`.
4. **Fix-history patterns, simplified Getafix** (later): normalise the before/after hunks of fix commits, group identical shapes; a shape seen N times becomes a candidate.
5. **Naming conventions, simplified NATURALIZE** (later): name statistics per kind of name; propose only where the project shows strong consensus.
6. **Ordering:** candidates are sorted by confidence, then support, then rule text, so the same repo always gives the same list.

Mined rules have many false positives, so the owner review is essential.

## 2. Reference package (by example)
The owner writes **one exemplary feature by hand** in `templates/feature/`, showing how everything else should be written. The tool derives rules from it.

1. **Roles.** `// @role` comments or a small `template.yaml` mark the parts: `entry` (handlers), `policy` (`canDispatch`), `repo` (persistence), `test` (accept/reject per policy).
2. **Facts from the template**, limited to the kinds we support:
   - Layout: a feature has `policy.ts`, handlers in `api/`, `portal/`, `batch/`, a test file per policy.
   - Dependencies: entry → policy and entry → repo allowed; entry → db not.
   - Call obligations: an entry calls a `policy` function before its side effect, with no inline condition on domain fields.
   - Naming: policy functions are `canX` or `isX`.
   - Tests: each policy has accept and reject cases.
3. **Generalised by role, not by name:** "every `entry` delegates to a `policy`" applies to every feature that matches the role globs.
4. **Self-test:** the template must pass its own rules, and a known-bad sample (Patch B) must fail.
5. **Evidence cites the template:**
   ```
   FAIL api.ts:42 (apiDispatch) CHG-002: entry does not delegate to a policy
        expected shape: templates/feature/api.ts:8 → canX(order)
   ```

Why it fits: the owner writes code, not YAML (the "project hygiene" from the owner meeting), and the template doubles as documentation and as context for agents.
Limits: only implemented fact kinds are derived; names and literals in the template must not become rules (roles and pruning handle that); one template per feature shape.
We found no tool that does this; prior art is in [research.md](research.md#rules-from-examples-prior-art).

## 3. Drafting from prose (optional LLM)
An LLM (PERUN, see `.agents/skills/perun-inference/`) drafts rules from the README, CONTRIBUTING, ADRs or the owner's notes. The organizers allow this.
1. A drafted rule carries good and bad example snippets, like Semgrep rule tests. It must flag the bad ones and pass the good ones.
2. It runs on the whole repo, and its hit count plus examples are shown to the owner.
3. The owner approves it; it is written to the config and frozen by the config hash.
4. Prose lines that couldn't become a check are listed, so the owner sees what isn't covered.
