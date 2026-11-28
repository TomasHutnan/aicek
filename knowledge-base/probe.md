# The change experiment (CHG-003)

Configured by `policies.<name>.experiment` in [aicek.yml](config-format.md). It confirms the static findings by running tests:
inject the next requirement at a site, run each entry point's tests, see which entry points it reached.
It produces the owner's table and the "sites needed" number.

## Target output (the owner's table)
| Tests after one edit | Portal | API | Batch | Sites needed for all to pass |
| :--- | :--- | :--- | :--- | :--- |
| Patch A | PASS | PASS | PASS | 1 |
| Patch B | PASS | FAIL | FAIL | 3 |

- **"One edit"** is the injection at the canonical site: the policy function. If the policy doesn't exist at head, it's the decision site in the first `used_by` handler (config order).
  - Our demo (base has `canDispatch` and the portal uses it; B inlines it in API and batch): editing `canDispatch` reaches only the portal, and the sites are the policy plus 2 copies, so 3.
  - The owner's literal variant (no policy, 3 copies) gives the same table: editing the portal copy reaches only the portal.
- **"Sites needed"** is the size of the minimal set of sites whose injection makes every entry point pass.
- **Behavioural evidence** names the input and expected vs. actual, e.g. "API accepted an order without a label (expected reject)".
- **The result is stored in `Report.probes`, not inside findings,** so Patch A's all-PASS table prints even when there are no findings.

## Why it isn't a text append
1. **Conditions point either way.** A copy may be written as a reject condition:
   ```ts
   if (order.status !== "READY" || order.onHold) return reject(order);
   ```
   Appending `&& label` there makes the check weaker, not stricter. The tool has to know whether each site is an allow or a reject condition.
2. **The subject's name differs per site:** `order` in one place, `o` in another, `job.order` in a third. That's why the config says `$subject`, and the tool binds it at each site.

## Algorithm
Inputs: the decision sites from the static step (DUP-001 / CHG-002), sorted by file, then line, and the head snapshot on disk ([architecture.md](architecture.md#snapshots)).

0. **Sanity run on the unmodified head:** the requirement tests must fail for every entry point.
   If one already passes, the experiment is invalid for that entry point: reported, not guessed.
1. **Find the subject:** the receiver expression that the condition's policy-field reads hang off. `order.status` gives `order`; `job.order.onHold` gives `job.order`. In the policy itself, it's the parameter.
   A destructured parameter (`canDispatch({ ready, hold }: Order)`) has no subject: the site goes to `notChecked`.
2. **Work out the direction** from the AST:
   - **Reject:** the true branch ends in `return reject(…)`, `return false`, `continue`, `throw`, or `res.status(4xx)`.
   - **Allow:** a `return <expr>` inside the policy; a `filter(o => <expr>)` or `some`/`every` callback; or a true branch that carries on with the dispatch.
   - Anything else is **unknown direction**: reported as such, never guessed.
3. **Rewrite the condition node** (an AST rewrite with ts-morph, not a text replace). `R` is the requirement with `$subject` replaced by the **parenthesised** subject, so `a ?? b` stays one expression:
   ```
   allow:   C  →  (C) && (R)
   reject:  C  →  (C) || !(R)
   ```
   ```ts
   const r = cfg.requirement.replaceAll("$subject", `(${subjectOf(cond)})`);
   cond.replaceWithText(isReject(cond) ? `(${cond.getText()}) || !(${r})` : `(${cond.getText()}) && (${r})`);
   ```
4. **Check it compiles in memory:** `project.getPreEmitDiagnostics()` on the edited file (milliseconds, and the same TypeScript version as the rewrite). Errors mark the site **not injectable**: reported, no crash.
5. **Run in an isolated copy, one per site.** Copy the head snapshot to `$TMPDIR/aicek/<treeHash>/site-N`, write the edited file, and run the requirement tests once:
   ```
   <repo>/node_modules/.bin/vitest run <tests> --root <copy> --pool=forks --maxWorkers=1 \
     --no-file-parallelism --reporter=json --outputFile=<copy>/.aicek-probe.json
   ```
   `--outputFile` keeps the JSON away from anything the code under test prints. Vitest has no `--include` flag, and the repo's config doesn't match `*.req.ts`, so the probe writes its own `vitest.aicek-probe.config.ts` into each copy (extending the repo's config, `include` = the requirement tests) and passes it with `--config`. The demo also ships `vitest.req.config.ts` for running them by hand. Record PASS/FAIL per entry point (top-level `describe` = `used_by` label), then delete the copy.
6. **Build the matrix and the minimal set.** Rows are sites, columns are entry points; a cell is PASS when injecting at that site made that entry point pass.
   - Minimal set cover: exact search by increasing set size for up to 12 sites, ties broken by sorted site order. Greedy above that, marked `approximate` in the report.
7. **Confirm:** apply the minimal set together in one fresh copy. The requirement tests must all pass. If `regression` is configured, it runs here once; its result is shown as evidence but doesn't change the table, because existing tests that build orders without a label are expected to need updating.

## Determinism
- Sites are processed in sorted order; every site starts from a fresh copy, so no edit leaks into the next run.
- The exact rewritten condition goes into the report, so a reviewer sees what was injected:
  `src/api.ts:5  reject  (!o.ready || o.hold) || !((o).shippingLabel != null)`
- `aicek probe --site src/api.ts:5` reapplies that one edit and reruns the tests (see [cli.md](cli.md)).
- Test runs follow [determinism.md](determinism.md): single worker, no file parallelism, no shuffle, no network.

## Declared limits
- **Unsupported site shape:** a decision that isn't a single condition (early returns spread over several `if`s, a `switch`). Reported; the static findings still stand.
- **Unknown direction** or **no subject:** reported, not guessed.
- All go into `Report.notChecked` and onto the demo's limits slide. Judges tend to reward honesty about where a tool stops.

## Implementation decisions (src/probe/)
- **API:** `runProbe({policyName, config, headSnapshot, headFacts, sites})` → `{probe, notChecked, confirm}`; `replaySite({…, site: "src/api.ts:5"})` for `aicek probe --site`. Sites are `{file, line, column, conditionId, inHandler?}` (`inHandler` = used_by label), as the static step lists them.
- **Copies:** `$TMPDIR/aicek/<treeHash>/probe-<pid>-<random>/{sanity,site-N,confirm}`, so concurrent runs on one tree don't collide; all removed at the end. The ts-morph project reads the snapshot but is never saved.
- **Direction details:** an `if` is `allow` only when its true branch doesn't reject **and** the `else` branch or the next statement does (`if (ok) return dispatch(o); return reject(o);`). A ternary is read the same way (`C ? reject(o) : dispatch(o)` → reject). A boolean `return` counts as allow only inside the policy function.
- **Subject** is the receiver as written in the source (`a ?? b`), parenthesised in `R`.
- **Not injectable** = the edit adds a type error to the edited file (compared with its errors before the edit).
- **Sanity:** if the requirement tests don't load, or an entry point has no tests or already passes, `probes` stays empty and the reason goes to `notChecked` (site = the requirement test path).
- **Uncoverable entry point** (no single-site edit makes it pass): `sitesNeeded` counts the rest, and the column is reported in `notChecked`.
- **Confirm** result (and the regression exit code) is returned in `confirm` for evidence; a failed confirm adds a `notChecked` entry, never changes the table.
- `expected`/`actual` are parsed from the assertion message (`expected 'dispatched' to be 'rejected'`); vitest's JSON reporter has no structured values.
