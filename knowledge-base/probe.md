# The change experiment (CHG-003)

Configured by `policies.<name>.experiment` in [aicek.yml](config-format.md). It confirms the static site count by running tests:
inject the next requirement at a site, run each entry point's tests, see which entry points it reached.
It produces the owner's table and the "sites needed" number.

## Target output (the owner's table)
| Tests after one edit | Portal | API | Batch | Sites needed for all to pass |
| :--- | :--- | :--- | :--- | :--- |
| Patch A | PASS | PASS | PASS | 1 |
| Patch B | PASS | FAIL | FAIL | 3 |

- **"One edit"** is the injection at the canonical site: the policy function if it exists, otherwise the first decision site in sorted order.
- **"Sites needed"** is the size of the minimal set of sites whose injection makes every entry point pass.
- **Behavioural evidence** names the input and expected vs. actual, e.g. "API accepted an order without a label (expected reject)".

## Why it isn't a text append
1. **Conditions point either way.** Patch B may write the rule as a reject condition:
   ```ts
   if (order.status !== "READY" || order.onHold) return reject();
   ```
   Appending `&& label` there makes the check weaker, not stricter. The tool has to know whether each site is an allow or a reject condition.
2. **The subject's name differs per site:** `order` in one place, `o` in another, `job.order` in a third. That's why the config says `$subject`, and the tool binds it at each site.

## Algorithm
Inputs: the decision sites from the static step (DUP-001 / CHG-001), sorted by file, then line.

0. **Sanity run on the unmodified head.** `regression` must pass and the requirement tests must fail for every entry point.
   If a requirement test already passes, the experiment is invalid for that entry point: reported, not guessed.
1. **Find the subject.** The receiver expression that the condition's policy-field reads hang off: `order.status` gives `order`, `job.order.onHold` gives `job.order`. In the policy function itself, it's the parameter.
2. **Work out the direction** from the AST:
   - **Reject:** the true branch ends in `return reject()`, `return false`, `continue`, `throw`, or `res.status(4xx)`.
   - **Allow:** a `return <expr>` inside the policy; a `filter(o => <expr>)` or `some`/`every` callback; or a true branch that carries on with the dispatch.
   - Anything else is **unknown direction**: reported as such, never guessed.
3. **Rewrite the condition node** (an AST rewrite, not a text replace). `R` is the requirement with `$subject` replaced:
   ```
   allow:   C  →  (C) && (R)
   reject:  C  →  (C) || !(R)
   ```
   ```ts
   const r = cfg.requirement.replaceAll("$subject", subjectOf(cond));
   cond.replaceWithText(isReject(cond) ? `(${cond.getText()}) || !(${r})` : `(${cond.getText()}) && (${r})`);
   ```
4. **Run in an isolated copy, one per site.**
   - A fresh copy of the head snapshot in the OS temp dir (`$TMPDIR/aicek-<treehash>/site-N`), not inside the repo, so no test runner or glob ever picks it up.
     `git worktree add` works for commits; the working-tree mode copies files. `node_modules` is symlinked, not reinstalled.
   - `tsc --noEmit` first. If it doesn't compile, the site is **not injectable**: reported, no crash.
   - Run the requirement tests (vitest JSON reporter, single fork, fixed seed) and `regression`.
   - Record PASS/FAIL per entry point (by top-level `describe` = `used_by` label), then delete the copy.
5. **Build the matrix and the minimal set.** Rows are sites, columns are entry points, a cell is PASS when injecting at that site made that entry point pass.
   - Minimal set cover: exact search by increasing set size for up to 12 sites, ties broken by sorted site order. Greedy above that, marked "approximate" in the report.
   - **Confirm:** apply the minimal set together in one fresh copy. Requirement tests and `regression` must all pass.

## Determinism
- Sites are processed in sorted order (file, then line); every site starts from a fresh copy, so no edit leaks into the next run.
- The exact rewritten condition goes into the report, so a reviewer sees what was injected:
  `api.ts:42  reject  (order.status !== "READY" || order.onHold) || !(order.shippingLabel != null)`
- `aicek probe --site api.ts:42` reapplies that one edit and reruns the tests (see [cli.md](cli.md)).
- Test runs follow the rules in [determinism.md](determinism.md): single worker, fixed seed, no network.

## Declared limits
- **Unsupported site shape:** a decision that isn't a single condition (early returns spread over several `if`s, a `switch`). The PoC reports it and falls back to the static count.
- **Unknown direction:** the branch calls an unknown function. Reported, not guessed.
- Both go into the report's "not checked" list and into the demo's limits slide. Judges tend to reward honesty about where a tool stops.
