---
name: aicek-rules
description: Use when asked to add, change, review or debug rules in aicek.yml (policies, conventions with ast-grep or dependency-cruiser, builtins, metrics, gate, output, ci), to write a requirement experiment, or to run `aicek reconfig` to mine or draft rule proposals. Covers writing the config, validating it with a failing and a passing branch, and the human approval that every config change needs.
---

# Authoring aicek rules

`aicek.yml` at the repo root is the owner's statement of what must hold. You propose changes; a human approves them. Any edit to `aicek.yml`, a rule file or a requirement test is held by `GATE-001` until a human adds the `aicek-approved` label. Never approve your own change.

## Procedure
1. Get proposals instead of guessing: `aicek reconfig` (deterministic, no LLM). It writes `.aicek/reconfig/proposals.json`, `proposed-aicek.yml` and `rules/`. Read the hit counts and examples. `aicek reconfig --show-dismissed` lists what was muted.
2. From prose (README, ADRs, the human's words): `aicek reconfig --draft "<rule in prose>"`, or for a policy's experiment `aicek reconfig --draft-experiment canDispatch "every order needs a shipping label"`. These use the LLM and need `LLM_API_KEY` and `LLM_BASE_URL`; the draft is checked deterministically and rejected drafts are listed with a reason. Never trust a draft you have not validated (step 4).
3. Accept what the human wants: `aicek reconfig --accept policy:canDispatch convention:layer-a-no-b` (ids from `proposals.json`). Refuse noise: `aicek reconfig --dismiss near-miss:3f9a1c0b7d2e --reason "sort comparators, not a business rule"` (writes `reconfig.dismissed` into `aicek.yml`; a reason is required). Or write the entry by hand with the schema below.
4. Validate (never skip):
   - `aicek config` prints the resolved config; exit 2 means invalid (message has the line).
   - Branch that must FAIL: introduce the violation the rule is for (an inline copy of the policy, a forbidden import), commit it, `aicek verify --plain main..HEAD` must exit 1 with your rule id.
   - Branch that must PASS: the compliant version exits 0 with no finding for the rule.
   A rule nobody has seen fail is untested. Put both branch names in your report.
5. Hand over: commit config and rule files together, say that `GATE-001` will hold the PR, and name what the human should review (`aicek config --json` shows what the tool sees).

## Schema (full reference: [reference.md](reference.md))
```yaml
version: 1
requires: aicek 0.2.2           # exact installed version, another version exits 2
language: typescript
source: ["src/**/*.ts"]
tests:  ["src/**/*.spec.ts", "tests/**/*.spec.ts"]
policies:
  canDispatch:                  # a business decision that must live in ONE function
    file: src/orders/policy.ts  # function name = key (or `symbol:`); body must be one `return` expression
    used_by:                    # label: file#function (labels become the owner's table columns)
      portal: src/portal.ts#portalDispatch
      api:    src/api.ts#apiDispatch
    hint: "rejected orders must go through reject() for the audit log"
    experiment:                 # optional: the next requirement, confirmed by running tests
      requirement: "$subject.shippingLabel != null"
      tests: tests/requirements/label.req.ts   # one top-level describe() per used_by label
conventions:
  no-console:
    uses: ast-grep              # or dependency-cruiser
    rule: rules/no-console.yml
    severity: low               # required: blocker | high | medium | low
builtins: { test_tampering: blocker, gate_integrity: blocker, protected: [".github/workflows/**"] }
gate: { fail_on: blocker, only_new: true }
```
Every object is strict: an unknown key is exit 2 with its line.

## Conventions
- ast-grep: a standard rule file (`id`, `language: typescript`, `rule`, `message`, `files`, optional `ignores`). Only `files` globs inside the repo count; the finding severity comes from `conventions.<key>.severity`, not from the file's own `severity`; in dependency-cruiser a rule with severity `ignore` is skipped. Try a rule on its own first with `ast-grep scan --rule rules/x.yml src` if ast-grep is installed (aicek ships one in its own `node_modules/.bin`).
- dependency-cruiser: a config with `forbidden` rules; `from.path` / `to.path` are regexes on repo-root-relative paths (`^src/orders/`). It is JS executed at the repo's trust level.
- A missing or invalid rule file is a `notChecked` entry, not an error: after adding a rule check `aicek verify --plain` prints no `NOT_CHECKED` line naming it.

## Experiment (policy)
`requirement` is a boolean TypeScript expression containing `$subject`; `tests` hold the new requirement and must FAIL on current code (accept with the new input, reject without), so they use the `.req.ts` suffix and a vitest config that includes them (`vitest.req.config.ts`). Run them by hand to see the failure: `./node_modules/.bin/vitest run --config vitest.req.config.ts`. If a handler has no test, CHG-003 reports `notChecked` instead of a table.

## Do not
- Switch a check off (`builtins.x: false`, lower `severity`, add `exclude`) to make a finding disappear.
- Edit rules and the code they judge in one commit without saying so: the reviewer must see the rule change as a rule change.
- Add a rule that is neither failing nor passing on any real branch.
- Put secrets into `aicek.yml`; commands in `metrics.coverage.command` run without a shell and never through `npx`.
