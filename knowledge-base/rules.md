# Rule catalog

Every check aicek can run, with its code, method and priority. How a check is switched on is in [config-format.md](config-format.md).
**MVP** = build in the 24 h; **next** = if time allows; **later** = pitch only. ★ = especially relevant to AI-written code.

## Rule interface
A rule kind is an adapter: `(facts_base, facts_head, diff, config) → findings`. Each finding carries
`{rule, severity, file, line, symbol, message, evidence[], cost, fix, fingerprint}`.
- **The line comes from an AST node.** An inline condition gets its own line. A missing call has no line of its own, so it is flagged at the handler start:
  `FAIL api.ts:42 (apiDispatch) – handler does not use the shared canDispatch`.
- **The fingerprint** hashes rule + symbol path + normalised code + an occurrence ordinal (the k-th identical match inside that symbol), never the line. It survives moves and reformatting, and two identical violations in one function stay distinct.
- **Adapters wrap either our own checks or third-party tools.** The TypeScript interface is in [architecture.md](architecture.md#contracts).

**Finding format** (what, where, why, cost, fix, versions):
```
#1 BLOCKER  CHG-002 canDispatch  src/api.ts:5 (apiDispatch)              fp 7c1e…
   handler does not use the shared canDispatch
   why:  inline `!o.ready || o.hold` ≡ ¬canDispatch (src/orders/policy.ts:3)
   cost: rule has 3 edit sites; probe after 1 edit: Portal PASS, API FAIL, Batch FAIL
   fix:  if (!canDispatch(o)) return reject(o);
```
**The fix is generated, not configured** (CHG-002 and DUP-001, no LLM). For each inline copy the condition node is replaced by `canDispatch(<subject>)` (polarity "same") or `!canDispatch(<subject>)` ("negated"). The subject is the receiver the condition's field reads hang off, bound as in the probe (`o`, `order`, `job.order`). If the file doesn't import the policy, an import line is added after the last import (relative path, extension and quote style copied from the file's existing imports, `.js` by default). `fix` is the changed source line(s) as they read after the edit; `edits` holds the same change as positions for `patch` and SARIF `fixes`. **Limits:** no single subject (destructured parameter, several receivers), a policy with other than one parameter, or a name clash in the file give the message-only fix `call canDispatch(…) instead of repeating its condition` and no `edits`; so does a handler that doesn't call the policy at all and has no inline copy. The type of the subject is not checked against the policy's parameter. The owner's `hint` appears as a `note` evidence item.

## DUP: a second way to do what the project already does (the core risk)
| ID | Rule | Check | Priority |
| :--- | :--- | :--- | :--- |
| DUP-001 ★ | A condition outside every `used_by` handler is equivalent to a named policy's body, **or to its negation** (a reject-form copy). Inside a handler the same match is evidence for CHG-002 | Normalise, then compare by truth table (below) | **MVP** |
| DUP-002 ★ | **Drifted copy:** a condition that overlaps a named policy but is equivalent neither to its body nor to its negation, so it already disagrees. Blocker, with a counterexample and a runnable witness test | Truth-table counterexample over the policy's atoms, then a generated vitest file run in a throwaway copy (below) | **MVP** |
| DUP-003 | Same business constant in several places (VAT `0.21` ×3) | Literal values + where they're used | later |
| DUP-004 | New dependency duplicates an existing one (`axios` next to `fetch` wrapper) | Lockfile diff + owner's map of which library does which job | later |
| DUP-005 ★ | Own copy of a shared concern (retry, `process.env`, logging) when a project helper exists | Usage counts ("94 % go through `config`") | later |
| DUP-006 | Same `if status == …` chain in several places | Normalised branch structure | later |
| DUP-007 | New function near-identical to an existing one | jscpd baseline + own AST hash | next |

**DUP-002 drifted copy** (the realistic AI failure: a copy that forgot `hold`, `if (!o.ready) return reject(o)`). Per policy, a condition is a *candidate copy* when it is normalised, not inside the policy, in `source` (not `tests`/`exclude`), and
- (a) it sits inside a `used_by` handler and shares at least one atom with the policy body (the inline decision CHG-002 would flag if it were exact), or
- (b) it sits outside every handler, its atom set has Jaccard overlap >= 0.5 with the policy body's atoms, and it shares the policy's receiver type.

A candidate equivalent to the body or its negation is not DUP-002 (DUP-001 / CHG-002 own it). Otherwise:
1. **Direction.** The copy is compared with the body ("same") or with its negation ("negated", a reject-form copy), whichever it agrees with on more feasible truth-table rows (a tie is "same").
2. **Counterexample.** Rows are the truth table over the union of both atom sets; the first *feasible* row where copy and policy (in that direction) disagree is the counterexample. Order: fewest true atoms, then the sorted true-atom names compared lexicographically. A row is infeasible when no value of the declared types makes the atoms true and false as the row says (`x === "A"` and `x === "B"` both true, `p == null` true for a non-nullable `p`, `o.ready` and `o?.ready` differing). Atoms the model can't interpret (calls, other receivers, free variables) are unconstrained. No feasible disagreement: no finding. More than 12 atoms: `notChecked`.
3. **Finding.** Severity `blocker` (config `severity: { DUP-002: … }`), at the copy's condition. Evidence: the counterexample as field values, both results (`src/api.ts:5 dispatches, canDispatch says no`), the policy body. Fingerprint = rule + enclosing function + normalised condition + ordinal, no line. The `fix` is the same generated replacement as DUP-001 (`!canDispatch(o)`).
4. **Witness (runnable counterexample).** Each atom is mapped to a value by its declared type: a boolean path to `true`/`false`; `p == null` to `null` against a placeholder (string `"witness"`, number `1`, boolean `true`, object `{}`); `p === lit` to `lit` against another value of the same type (members of a literal union only); `p < lit` / `lit < p` to the midpoints and neighbours of the numeric literals; nested paths build nested objects. If any atom of the row isn't realisable (call, relation of two paths, other receiver, free variable, enum or unknown type), there is no witness: the finding keeps its counterexample and gets the note `witness not generated: <reason>`.
5. **Confirmation.** The witness is a vitest file that imports the policy, defines `const copy = (o: Order): boolean => (<the copy's condition text, receiver renamed to the parameter>)` from the AST and asserts `expect(copy(input)).toBe(canDispatch(input))` (or `!canDispatch(input)`). During verify (not with `--no-tests`) it runs in a throwaway copy of the snapshot, like the probe. **It must fail by that assertion with the values the model predicted.** That is the confirmation; the evidence gains `confirmed by running .aicek/witness/<fp12>.test.ts: on { hold: true, ready: true } the copy at src/api.ts:5 lets it through, canDispatch rejects it` (a `note`, so the terminal view and report.md show it; the raw values are in the witness assertion message) and the file is written to `<output.dir>/witness/<fp12>.test.ts` (imports relative to that location). A witness that passes, fails for another reason (load error, ReferenceError) or times out is dropped and the reason goes to `notChecked`; the model was wrong, and saying so is the self-check's point. Same input, same bytes: the witness file and the report are deterministic.

**DUP-002 hardening.** Feasibility rests on declared types: if a field read by the copy or the policy has a type the model can't enumerate (enum, mixed union, `any`) or the types are unknown, the disagreement is *not established*: no finding, and `notChecked` gets `DUP-002 <policy>: drift not established: <reason>`. A field and a path under it (`a`, `a.b`) constrain each other (`a == null` is impossible while `a.b` is read). Property names `__proto__`, `constructor` and `prototype` are never realised. The witness file asserts `typeof` boolean for both results before comparing, quotes every repo-derived string with `JSON.stringify` (comments have line terminators replaced) and refuses names that aren't identifiers. Witness files are named by the first 12 hex characters of the fingerprint, lengthened when two share a prefix. A drifted copy is an edit site for the score ([score.md](score.md)).

**DUP-002 limits.** Atoms are the same independent variables as in DUP-001, so the counterexample only knows what the atoms say; calls count as pure and unconstrained (no witness). Conditions that read local aliases of values outside the condition (`const { ready } = o`) get no witness (the condition text would not run alone). The witness relies on the policy being exported by name and taking one parameter.

**How DUP-001 normalises a condition** (`if`, `return`, `filter`/`some`/`every` callbacks, ternaries):
1. Attribute paths become typed symbols: `o.ready` and `order.ready` both become `Order.ready`; local names are erased.
   - **Receivers stay distinct.** The type name stands for the receiver only when the condition has a single receiver of that type; otherwise receivers are numbered by first occurrence: `a.ready && b.ready` → `Order#1.ready && Order#2.ready`, never `Order.ready`. Aliases of one receiver count once (`const ord = job.order` and `job.order` are the same receiver). Locals without a named type become `$N`, numbered over the whole top-level function, so two declarations never share a name. Type names are qualified by their declaring file (`src/orders/types.ts#Order.ready`), and module-level and imported names by their module (`src/orders/policy.ts#canDispatch`, `src/defA.ts#default`). Messages print atoms without the qualifiers (`displayText`). A computed receiver (`next().ready`) is a new receiver at every occurrence, unless it comes from one `const` alias.
   - **Single-assignment `const` aliases** (`const r = o.ready`, `const { ready } = o`) are unfolded first, but only when no binding the initializer reads (`this` included) may change in its scope: no write (`o = …`, `o.ready = …`, `o++`, `for (o of …)`) and, for objects, no call that gets it (`mutate(o)`, `o.reset()`, `this.reset()`). Otherwise the alias stays an opaque `$N` atom.
   - **Optional chaining is kept:** `o?.ready` is the atom `Order?.ready`, a different atom from `Order.ready`.
2. **Atoms are canonicalised** before anything else, or the truth table treats `x === "READY"` and `x !== "READY"` as unrelated variables:
   `a !== b` → `!(a === b)`, `a != null` → `!(a == null)`, `a >= b` → `!(a < b)`, `a > b` → `b < a`; literals go on the right of `===`; a bare `o.ready` is the atom `Order.ready`.
3. `&&` / `||` operands are sorted; negations are pushed inward (negation normal form).
4. Equivalence to the policy body **or its negation** is checked exactly by truth table over the union of atoms. **Cap: 12 atoms** (4,096 rows); above that the condition goes to `notChecked`. Business conditions have few atoms, so no solver is needed; z3 only if arithmetic shows up.
5. **Unsupported:** a condition with an assignment, `++`/`--`, `delete`, `await` or `yield` anywhere in it (the root included) is not normalised and goes to `notChecked`.
6. **Re-tests of one decision are one site.** In an `if … else if …` chain or a nested ternary, a later test equivalent to an earlier test of the same chain or to its negation (`if (c) … else if (!c) …`) repeats the decision. DUP-001 and DUP-002 report the chain once, at the first test, with a note naming the re-test line; `cost.sites` counts the chain once. Separate `if` statements stay separate sites. `switch (true)` cases are not decision sites (not extracted). A `const allowed = c; if (allowed)` is unfolded by the alias rule.
7. Equivalent conditions are grouped. Patch A has 1 site (inside `canDispatch`); Patch B has 3 (the policy plus the API and batch copies).

## CHG: the cost of the next change (the owner's table)
| ID | Rule | Check | Priority |
| :--- | :--- | :--- | :--- |
| CHG-001 | Edit sites per policy | Not a finding: the count is the `cost` of CHG-002 / DUP-001 findings and the last column of the owner's table | **MVP** |
| CHG-002 ★ | A `used_by` handler doesn't delegate to its policy. Flags the inline condition, or the handler start | Call graph from the handler (≤ 3 hops) and no inline decision | **MVP** |
| CHG-003 ★ | The experiment shows an entry point an edit at the policy doesn't reach, and no static finding explains it | [probe.md](probe.md) | **MVP** |
| CHG-004 | A small feature touches more than N modules | Diff statistics | next |
| CHG-005 | CRAP, complexity or nesting over the limit in a changed function | ts-morph facts + coverage | **MVP** (feeds the score) |

## ARC: architecture
| ID | Rule | Check | Priority |
| :--- | :--- | :--- | :--- |
| ARC-001 | An import breaks the owner's layer map | dependency-cruiser (`uses:` convention) | **MVP** |
| ARC-002 | New import cycle | dependency-cruiser | next |
| ARC-003 | Business condition outside the domain layer | Pattern + layer map | later |
| ARC-004 | DB access outside repositories | ast-grep pattern | later |
| ARC-005 | Coupling or god-class growth (fan-in/fan-out, classes gaining many methods) | Import graph + facts | later |

## CON: project conventions
| ID | Rule | Check | Priority |
| :--- | :--- | :--- | :--- |
| PAT-* | Owner pattern rule ("no raw SQL outside `repo/`") | ast-grep (`uses:` convention) | **MVP** |
| `conventions.<key>` | Owner's structural rule in the `where` / `must` / `except` vocabulary | Own vocabulary over facts | v2 |
| CON-001 ★ | Implicit rule broken ("handlers with `@auth` call `checkPermissions`", 47/50) | Co-occurrence mining, see [reconfig.md](reconfig.md) | next |
| CON-002 | Error convention broken (domain exceptions vs. returning `null`) | Mined usage | later |
| CON-003 | Money is not `number` | Type facts + ast-grep | later |
| CON-005 | Name breaks the project's naming pattern | Name statistics | later |

## TST: tests
| ID | Rule | Check | Priority |
| :--- | :--- | :--- | :--- |
| TST-001 ★ | Assertion removed or loosened; `skip` / `only` / `todo` added | AST diff of test files | **MVP** |
| TST-002 | A changed line can change without any test failing | Stryker on changed lines | next |
| TST-003 | New entry point without a test | Call graph + test map | later |
| TST-004 | Code changed without a matching test change | Diff rule | later |
| TST-005 | Changed lines that no test executes (diff coverage) | lcov + diff | next |
| COV-001 | A scored function without coverage data (no LCOV, file not in it, or no instrumentable lines). Severity `info`, never fails; the function counts 0 % in CRAP ([score.md](score.md#resolved-in-the-implementation-aicek-src-score)) | lcov + facts | **MVP** |

## GATE: the gate's own integrity (requested by the owner)
| ID | Rule | Check | Priority |
| :--- | :--- | :--- | :--- |
| GATE-001 | The PR changes the gate's config, rule files, requirement tests or protected paths. Blocks until approved, and shows what is checked before vs. after | Path diff against the derived protected set + config hash | **MVP** |

**The gate polices its own fixer:** an agent in `patch` that edits `aicek.yml` or weakens a test is caught by GATE-001 or TST-001 on the rerun.

## What these methods can and can't see
| Method | Detects | Limit |
| :--- | :--- | :--- |
| AST facts | Rule clones, complexity, test tampering | Syntax only, no meaning |
| Graphs (import, call) | Layer violations, cycles, rule sites per entry point | Dynamic dispatch, reflection, DI: we under-approximate and say so |
| Mined conventions | "This project does X like this"; a deviation is a second way | Needs consensus in the repo; the owner accepts each rule |
| Owner declarations | Where rules live, entry points, invariants | Only as good as what's written down; the report lists what isn't covered |
| Execution | Change propagation (the table), mutation on changed lines | Needs tests per entry point; slower; diff only |
| History (git) | Hotspots, co-change coupling, drift trend | Trends, not a gate |

**DUP-001 normalisation limits.**

*Can miss an equivalence* (safe: the copy goes unreported, never wrongly reported):
- Atoms are independent truth-table variables, so exclusive atoms (`status === "A"`, `status === "B"`) can hide a real equivalence.
- Arithmetic is not normalised: `a + 1 < b` and `a < b - 1` are different atoms.
- With several receivers of one type, numbering follows source order, so a reordered copy (`!b.hold && a.ready`) may not match.
- Alias unfolding is conservative: any call that gets the object, or any write through it, keeps the alias opaque.
- Same-shaped types declared in different files never match.

*Can falsely match* (known, accepted, listed so a reviewer can judge a finding):
- **Erasure is by design:** one receiver of a type is just `Order`, and locals without a named type are `$N` by position. So conditions over *different* objects or locals in different functions compare equal when they have the same shape. That is the point of DUP-001 (the same rule on another subject), but `$N` can also line up two unrelated locals. Within one function, `a.ready && !b.hold` and `b.ready && !a.hold` both become `Order#1.ready && !Order#2.hold`.
- **NaN:** `a >= b` → `!(a < b)` and `a <= b` → `!(b < a)` are wrong when an operand is NaN.
- **Calls are taken as pure:** `isOpen()` at two sites, or twice in one condition, is the same atom.
- **Mutation through another reference is not seen:** after `const r = o.ready; const p = o; p.ready = false`, `r` still unfolds to `Order.ready`. So does a mutation of shared state by a call that doesn't get `o`.

**Out of scope, stated in the report:** whether a requirement was understood, whether a name is meaningful, whether an abstraction is "right".

**Witness limits (DUP-002):** no witness, and a notChecked entry instead, when a container field's nested values are all absent (the input would omit the container), or when the policy, receiver type or parameter name collides with a name the witness file uses (`policy`, `copy`, `input`, `actual`, `describe`, `expect`, `it`). Both fail the witness self-check, so they can't produce a false confirmation.
