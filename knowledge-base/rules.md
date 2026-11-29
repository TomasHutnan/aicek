# Rule catalog

Every check aicek runs, with method and limits. How a check is switched on: [config-format.md](config-format.md). Which tool does what, in one page: [tools.md](tools.md). Planned rules are in [one section at the end](#planned-not-implemented); everything above it is implemented.

## Rule interface
A rule kind is an adapter: `(facts_base, facts_head, diff, config) → findings` (TypeScript interface: [architecture.md](architecture.md#contracts)). Each finding carries `{rule, severity, file, line, symbol, message, evidence[], cost, fix, edits, fingerprint}`.
- **The line comes from an AST node.** An inline condition gets its own line. A missing call has no line, so it is flagged at the handler start: `FAIL api.ts:42 (apiDispatch) – handler does not use the shared canDispatch`.
- **The fingerprint** hashes rule + symbol path + normalised code + an occurrence ordinal (the k-th identical match inside that symbol), never the line. It survives moves and reformatting; two identical violations in one function stay distinct.
- **The fix is generated, not configured** (CHG-002, DUP-001, DUP-002; no LLM). The condition node is replaced by `canDispatch(<subject>)` (same polarity) or `!canDispatch(<subject>)` (negated). The subject is the receiver the condition's field reads hang off (`o`, `order`, `job.order`). A missing import is added after the last import, in the file's own style. `fix` is the changed source line(s); `edits` holds the same change as positions for `patch` and SARIF `fixes`. **Limits:** no single subject (destructured parameter, several receivers), a policy with other than one parameter, or a name clash give the message-only fix `call canDispatch(…) instead of repeating its condition` and no `edits`. The owner's `hint` appears as a `note`.

## DUP: a second way to do what the project already does (the core risk)
| ID | Detects | Method |
| :--- | :--- | :--- |
| DUP-001 | A condition outside every `used_by` handler equivalent to a policy's body **or its negation** (a reject-form copy). Inside a handler the same match is evidence for CHG-002 | Normalise, compare by truth table (below) |
| DUP-002 | **Drifted copy**: overlaps a policy but is equivalent to neither the body nor its negation, so it already disagrees (the realistic AI failure: a copy that forgot `hold`). Blocker, with a counterexample and a run witness test | Truth-table counterexample, then a generated vitest file run in a throwaway copy |

### How DUP-001 normalises a condition
Covers `if`, `return`, `filter`/`some`/`every` callbacks and ternaries.
1. **Attribute paths become typed symbols:** `o.ready` and `order.ready` both become `Order.ready`; local names are erased.
   - **Receivers stay distinct:** the type name stands for the receiver only when the condition has a single receiver of that type; otherwise receivers are numbered by first occurrence (`a.ready && b.ready` → `Order#1.ready && Order#2.ready`). Aliases of one receiver count once. Locals without a named type become `$N`. Type names are qualified by declaring file, module-level names by their module.
   - **Single-assignment `const` aliases** (`const r = o.ready`, `const { ready } = o`) are unfolded, but only when nothing the initializer reads may change in its scope (no write, no call that gets the object; a call that runs only after the alias's use, in straight-line code of the same function and not via a loop the alias is declared outside of, doesn't count); otherwise the alias stays an opaque `$N` atom.
   - **Optional chaining is kept:** `o?.ready` is a different atom from `o.ready`.
2. **Atoms are canonicalised** so the truth table doesn't treat `x === "A"` and `x !== "A"` as unrelated: `a !== b` → `!(a === b)`, `a != null` → `!(a == null)`, `a >= b` → `!(a < b)`, `a > b` → `b < a`; literals go on the right of `===`.
3. `&&` / `||` operands are sorted; negations pushed inward.
4. **Equivalence** to the body or its negation is checked exactly by truth table over the union of atoms. **Cap: 12 atoms** (4,096 rows); above that, `notChecked`. No solver needed.
5. **Unsupported:** a condition with an assignment, `++`/`--`, `delete`, `await` or `yield` anywhere in it is not normalised and goes to `notChecked`.
6. **Re-tests of one decision are one site:** in an `if … else if …` chain or nested ternary, a later test equivalent to an earlier one or its negation counts once (reported at the first test, with a note). Separate `if` statements stay separate.
7. Patch A has 1 site (inside `canDispatch`); Patch B has 3 (the policy plus the API and batch copies).

### DUP-002 details
A condition is a *candidate copy* of a policy when it is normalised, in `source`, not inside the policy, and either (a) sits in a `used_by` handler and shares at least one atom with the body, or (b) sits outside every handler, has Jaccard atom overlap >= 0.5 with the body and shares the policy's receiver type. One equivalent to the body or its negation is DUP-001 / CHG-002's, not DUP-002's. Otherwise:
1. **Direction:** compare with the body ("same") or its negation ("negated"), whichever agrees on more feasible rows (tie: "same").
2. **Counterexample:** the first *feasible* truth-table row where copy and policy disagree (fewest true atoms, then lexicographic). A row is infeasible when no value of the declared types makes it true (`x === "A"` and `x === "B"`, `p == null` for a non-nullable `p`). If a read field has a type the model can't enumerate (enum, mixed union, `any`) or is unknown, the disagreement is *not established*: no finding, a `notChecked` entry. More than 12 atoms: `notChecked`.
3. **Finding:** blocker at the copy's condition; evidence = the counterexample as field values and both results. The copy is an edit site for the score.
4. **Witness:** each atom is mapped to a value by its declared type (booleans, `== null` against a placeholder, literal-union members, numeric midpoints, nested paths as nested objects). If any atom is not realisable (call, relation of two paths, other receiver, free variable, local alias of an outside value), the finding keeps its counterexample plus the note `witness not generated: <reason>`.
5. **Confirmation:** the witness is a vitest file that imports the policy, defines the copy from the AST text and asserts it equals `canDispatch(input)` (or its negation). During `verify` (not `--no-tests`) it runs in a throwaway copy and **must fail by that assertion with the predicted values**; the evidence then says `confirmed by running .aicek/witness/<fp12>.test.ts`. A witness that passes, fails for another reason or times out is dropped with a `notChecked` reason: the model was wrong, and saying so is the point. The witness file is deterministic and hardened (names quoted with `JSON.stringify`, no `__proto__`/`constructor`/`prototype`, name collisions refuse the witness).

## CHG: the cost of the next change (the owner's table)
| ID | Detects | Method |
| :--- | :--- | :--- |
| CHG-001 | Edit sites per policy. Not a finding: the count is the `cost` of findings and the table's last column | Site count |
| CHG-002 | A `used_by` handler doesn't delegate to its policy, **or calls it without using the verdict** ([guard check](#chg-002-guard-check)) | Call graph from the handler (at most 3 hops), no inline decision, the call's value must guard the work |
| CHG-003 | Probe: an entry point the next change doesn't reach, and no static finding explains it | [probe.md](probe.md) |
| CHG-005 | CRAP over `metrics.crap.max` in a changed function (medium). Feeds the score | Complexity + coverage ([score.md](score.md)) |

## Conventions (third-party engines)
`conventions.<key>` runs an owner's rule file; the key is the rule ID. `uses: dependency-cruiser` covers layer and cycle rules (the demo's `entry-points-not-to-infra` and aicek's own `verify-layers`), `uses: ast-grep` covers pattern rules (`no-console`, "no raw SQL outside `repo/`"). Findings carry the tool's position; the fingerprint never has a line.

## TST: tests
| ID | Detects | Method |
| :--- | :--- | :--- |
| TST-001 | Assertion removed or loosened (`toBe(false)` → `toBeDefined()`); `skip` / `only` / `todo` added | AST diff of test files, base vs head |
| TST-006 | A test added or changed in the diff makes no assertion (default `medium`) | `TestFact.asserts` |
| TST-005 | Changed lines no test executes (default `low`); needs measured coverage | LCOV + `git diff -U0` hunks + function spans |
| COV-001 | A scored function without coverage data (`info`, never fails; counts 0 %) | LCOV + facts |

### TST-006 and TST-005 details
**TST-006.** A head test in a changed test file whose body makes no assertion. Local helpers declared in the same file are followed up to 2 hops. An assertion is `expect(…)` (incl. `.soft`, `.poll`, `.assertions`, `.hasAssertions`), `expectTypeOf`, any `assert(…)` / `assert.*` / `assertXyz(…)`, a `.should` property, a `.expect(…)` method call (supertest) or an AVA-style `t.<assertion>(…)`; snapshots count through `expect`. "Added or changed": no base counterpart, or the base test asserted and the head doesn't. A test already empty at base is pre-existing; one whose directly written assertions merely dropped is TST-001's. `.skip` / `.todo` tests are TST-001's. **Limit:** a helper imported from another file or called dynamically isn't followed, so such a test is reported (hence `medium`). Diff mode only.

**TST-005.** Only with measured coverage, in diff mode, for changed files in `source`. Changed lines are the head-side lines of `git diff -U0` hunks; a line counts when LCOV has a `DA` record with 0 hits (lines without a record are ignored). One finding per innermost function (top-level lines: `<module>`), at the first uncovered line, message `N changed lines in <fn> never run by a test (lines 5–7)`. A file with no LCOV record gets only COV-001. No fix.

## GATE: the gate's own integrity
| ID | Detects | Method |
| :--- | :--- | :--- |
| GATE-001 | The PR changes the gate's config, rule files, requirement tests, goldens or protected paths. Blocks until approved and shows what is checked before vs. after | Path diff against the derived protected set + config hash ([config-format.md](config-format.md#builtins)) |

**The gate polices its own fixer:** an agent in `patch` that edits `aicek.yml` or weakens a test is caught by GATE-001 or TST-001 on the rerun.

## CHG-002 guard check
Reaching the policy is not enough: a "fake fix" calls it and ignores the answer. At the **guard frame** (the handler, or the last helper on the delegation path) the call's value must decide something, and the subject's work must not run before or regardless of that decision.

| Case | Message | Example |
| :--- | :--- | :--- |
| Result ignored | `handler calls canDispatch but ignores the result` | `canDispatch(o); return dispatch(o);` |
| Work before the check | `dispatch(o) at src/x.ts:9 runs before the canDispatch check` | `const ok = canDispatch(o); dispatch(o); if (!ok) return reject(o);` |
| Verdict can't change the outcome | `the canDispatch result can't change the outcome of …` | `if (canDispatch(o) \|\| true) …` |
| Work on the "no" path | `dispatch(o) at … runs when canDispatch says no` | `if (canDispatch(o) \|\| dispatch(o)) …` |
| Check controls nothing | `dispatch(o) at … runs whichever way the canDispatch check goes` | `if (canDispatch(o)) log("ok"); return dispatch(o);` |

- **What counts as deciding:** the call (through `!`, parentheses, `await`, `as`) is the test of an `if` or ternary, the left operand of `&&` / `||`, or returned; or it is stored in a single `const` that is used that way.
- **Dependence:** the whole enclosing condition is read as a boolean tree with the verdict as one atom; some assignment of the other atoms must exist where flipping only the verdict flips the result (more than 12 atoms or non-monotone: `notChecked`).
- **Ordering:** any other call that receives the subject must not sit on the straight-line path before the guard, and must not follow it when both outcomes fall through. Calls inside the guard's own branches are fine, so `if (!canDispatch(o)) return reject(o);` is clean.
- **Not analysed, never passed, never guessed** (`notChecked`: `guard in <fn> not analysed (<reason>)`): the guard inside a branch, `try`, `switch` or nested block; the policy called in a callback or at module level; the result passed on, stored in `let`, destructured or aliased twice; not exactly one plain argument.
- **Loops:** a guard directly in a loop body (`if (!canDispatch(o)) continue;`) is analysed with the body as the frame and `continue` like `return`, when the subject is declared inside the loop; otherwise `notChecked`.
- **Accepted limits:** only the frame that calls the policy is checked (ignoring a *helper's* wrapped verdict isn't flagged); the branch direction isn't checked (`if (canDispatch(o)) return reject(o);` passes); any call receiving the subject before the guard counts as work (`log(o)`), so move such calls after the check. Fix is message-only.

## What these methods can and can't see
| Method | Detects | Limit |
| :--- | :--- | :--- |
| AST facts | Rule clones, complexity, test tampering | Syntax only |
| Graphs (import, call) | Layer violations, cycles, rule sites per entry point | Dynamic dispatch, reflection, DI: we under-approximate and say so |
| Owner declarations | Where rules live, entry points, invariants | Only as good as what's written; the report lists what isn't covered |
| Execution | Change propagation (the table) | Needs tests per entry point; slower |

**DUP-001 can miss an equivalence** (safe: the copy goes unreported): atoms are independent truth-table variables, so exclusive atoms (`status === "A"`, `status === "B"`) can hide a real equivalence; arithmetic isn't normalised (`a + 1 < b` vs `a < b - 1`); with several receivers of one type, numbering follows source order; alias unfolding is conservative; same-shaped types in different files never match.

**DUP-001 can falsely match** (known, accepted): erasure is by design (one receiver of a type is just `Order`, locals without a type are `$N` by position), so unrelated locals can line up, and `a.ready && !b.hold` equals `b.ready && !a.hold` within one function; `>=` → `!(<)` is wrong for NaN; calls are taken as pure; mutation through another reference isn't seen.

**DUP-002 / switch / methods:** a condition nested in a branch of a test on the policy's fields (nested `if`, `switch` case) is never compared alone; both halves go to `notChecked`, as does any `switch` on a policy field or a switch-bodied policy. A delegating handler is only compared with copies of Jaccard overlap > 0.5. `Class.method` policies are a config error; same-named methods elsewhere are plain copies.

**Out of scope, stated in the report:** whether a requirement was understood, whether a name is meaningful, whether an abstraction is "right".

## Planned, not implemented
One line each; none is needed for the demo. DUP-003 repeated business constants; DUP-004 duplicate-purpose dependencies; DUP-005 own copy of a shared concern (retry, `process.env`); DUP-006 repeated status-chain branches; DUP-007 near-identical new function (jscpd); CHG-004 small feature touching many modules; ARC-002 new import cycle (dependency-cruiser can already do it as a convention); ARC-003..005 business logic outside the domain layer, DB access outside repositories, coupling growth; CON-001..005 mined co-occurrence, error, money-type and naming conventions ([reconfig.md](reconfig.md)); TST-002 mutation testing on changed lines (Stryker); TST-003/004 untested entry points, code without test changes.
