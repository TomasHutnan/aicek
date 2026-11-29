# The probe (CHG-003)

Configured by `policies.<name>.probe` ([config-format.md](config-format.md#policiesname)). The probe is a change experiment: it confirms the static findings by running tests: inject the next requirement at a site, run each entry point's tests, see which entry points it reached. It produces the owner's table and the "sites needed" number. Code: `aicek/src/probe/`.

## The owner's table
| Tests after one edit | Portal | API | Batch | Sites needed for all to pass |
| :--- | :--- | :--- | :--- | :--- |
| Patch A | PASS | PASS | PASS | 1 |
| Patch B | PASS | FAIL | FAIL | 3 |

- **"One edit"** is the injection at the canonical site: the policy function (if it doesn't exist at head, the decision site in the first `used_by` handler). In our demo, editing `canDispatch` reaches only the portal, and the sites are the policy plus 2 copies, so 3. The owner's literal variant (no policy, three copies) gives the same table.
- **"Sites needed"** is the size of the minimal set of sites whose injection makes every entry point pass.
- **Behavioural evidence** names the input and expected vs. actual ("API accepted an order without a label").
- The result is stored in `Report.probes`, not inside findings, so Patch A's all-PASS table prints even with no findings.

## Why it isn't a text append
1. **Conditions point either way.** A copy may be a reject condition (`if (order.status !== "READY" || order.onHold) return reject(order)`); appending `&& label` there would make it weaker. The tool must know whether each site is allow or reject.
2. **The subject's name differs per site** (`order`, `o`, `job.order`), hence `$subject`, bound at each site.

## Algorithm
Inputs: the decision sites from the static step, sorted by file then line, and the head snapshot.
0. **Sanity run on the unmodified head:** the requirement tests must fail for every entry point. If the tests don't load, or an entry point has no tests or already passes, the probe is invalid: `probes` stays empty and the reason goes to `notChecked`.
1. **Subject:** the receiver the condition's policy-field reads hang off (`job.order.onHold` → `job.order`); in the policy itself, the parameter. A destructured parameter has none: `notChecked`.
2. **Direction** from the AST. *Reject*: the true branch ends in `return reject(…)`, `return false`, `continue`, `throw` or `res.status(4xx)`. *Allow*: a `return <expr>` inside the policy; a `filter`/`some`/`every` callback; an `if` whose true branch doesn't reject while the `else` or next statement does. Anything else: unknown direction, reported, never guessed.
3. **Rewrite the condition node** (ts-morph, not text replace), with `R` = the requirement with the parenthesised subject:
   - allow: `C → (C) && (R)`; reject: `C → (C) || !(R)`
4. **Compile check in memory:** an edit that adds a type error to the edited file marks the site **not injectable** (reported, no crash).
5. **Run in an isolated copy per site** (`$TMPDIR/aicek/<treeHash>/probe-…/site-N`): write the edited file, run the requirement tests with the repo's vitest (`--pool=forks --maxWorkers=1 --no-file-parallelism --reporter=json --outputFile=…`). Vitest has no `--include` flag and the repo's config doesn't match `*.req.ts`, so the probe writes its own `vitest.aicek-probe.config.ts` into the copy. Record PASS/FAIL per entry point (top-level `describe` = `used_by` label), then delete the copy.
6. **Matrix and minimal set:** rows are sites, columns entry points. Exact minimal cover for up to 12 sites (ties by sorted site order); greedy above that, marked `approximate`. An entry point no single-site edit fixes is reported in `notChecked` and not counted.
7. **Confirm:** apply the minimal set together in one fresh copy; the requirement tests must all pass. If `probe.regression` is set it runs here once; its result is evidence only and never changes the table (existing tests that build orders without a label are expected to need updating). A failed confirm adds a `notChecked` entry.

`expected` / `actual` are parsed from vitest's assertion message, since its JSON reporter has no structured values.

## Determinism and limits
- Sites are processed in sorted order, each from a fresh copy; the exact rewritten condition goes into the report (`src/api.ts:5  reject  (!o.ready || o.hold) || !((o).shippingLabel != null)`). `aicek probe --site src/api.ts:5` reapplies one edit and reruns. Test runs follow [determinism.md](determinism.md#mechanisms).
- **Declared limits** (all in `Report.notChecked`): a decision that isn't a single condition (early returns over several `if`s, a `switch`); unknown direction; no subject; not injectable. The static findings still stand.
