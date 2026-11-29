# Score

One number per run, reported as base → head → delta. Lower is better. Configured in `metrics` ([config-format.md](config-format.md#metrics)). **The gate is decided by blockers.** The score ranks risk and shows the trend; `metrics.score.max_increase` optionally makes it a gate condition too. Code: `aicek/src/score/`.

## Why this formula
The judges named a "krab/crab" metric; we read it as **CRAP** (*Change Risk Anti-Patterns*, Savoia & Evans, 2007, built on McCabe's 1976 complexity): `CRAP(m) = comp(m)² × (1 − cov(m)/100)³ + comp(m)`. With full coverage CRAP equals the complexity; with none it is comp² + comp; the usual flag threshold is 30. We could not confirm which metric the judges meant ([challenge.md](challenge.md#open-questions-and-how-we-answered-them)). The alternative reading, the Maintainability Index (Oman & Hagemeister, 1992), ignores tests and so ignores whether a change is safe to make.

CRAP alone doesn't see the declared risk: two copies of a simple rule score no higher than one. So we multiply by what the analysis proves about the *next change*:

```
risk(m) = CRAP(m) × (1 + dup(m)) × sites(m)
  dup(m)   = 1 if m contains a copy of a policy's condition (a CHG-002, DUP-001 or DUP-002 finding), else 0
  sites(m) = edit sites of the policy m copies (policy + copies); 1 when m copies nothing.
             A drifted copy (DUP-002) is a site; re-tests of one decision in an if/else-if or ternary chain count once
score    = Σ risk(m) over the scored functions
```
- A function that copies a policy is costlier to change (`1 + dup`) and every copy multiplies the places a requirement change must reach (`sites`). A function that delegates scores plain CRAP.
- Every number traces to code: the report lists each function's term ([breakdown](#breakdown)). A candidate entropy term (`w_entropy`) is accepted in the config but **not implemented** and ignored.

**Scored functions** (same rule for base and head): in diff mode, functions added or changed in the diff (one that exists only on one side counts 0 on the other; a pure rename scores 0); in a full scan, every function in `source`. The demo always uses diff mode.

## On the demo
Base has `canDispatch` and the portal; the patches add `apiDispatch` and `batchDispatch` with full coverage.

| | Handler body (each of two) | comp | CRAP | dup | sites | risk each | score (base → head) |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| Patch A | `if (!canDispatch(o)) return reject(o); return dispatch(o);` | 2 | 2 | 0 | 1 | 2 | 0 → **4** |
| Patch B | `if (!o.ready \|\| o.hold) return reject(o); return dispatch(o);` | 3 | 3 | 1 | 3 | 18 | 0 → **36** |

`comp` counts the `if` and the `||`. Patch C scores 10 (8 + 2). The golden reports pin these numbers; the slides quote the test's output.

## Implementation details
### Coverage per function
- Coverage = `DA` lines with hits > 0 / `DA` lines inside the function's span (nested functions count for the outer one). Fallbacks: no `DA` line but an `FN` record in the span → 100 % if `FNDA` > 0, else 0 %. No data at all (no LCOV, file missing) → 0 % plus a COV-001 info finding.
- **Coverage is optional.** Without `metrics.coverage`, or with `--no-tests`, it is not measured: the command never runs, every function uses cov = 100 % (CRAP = complexity, so the score measures structure only), no COV-001, and `score.coverage` is `"not-measured"`. 100 % is the neutral value: it never penalises a repo for having no test setup. **A configured command that fails keeps 0 % + COV-001**: a broken test setup must not score better than a working one.
- **Where coverage runs:** a throwaway copy of the snapshot; a committed LCOV at the configured path is removed first. Failure, timeout or missing LCOV → `lcovHash: null` and a note, never a crash. The LCOV hash is over the canonical parsed LCOV, so the temp path and record order don't matter.
### Rounding and CHG-005
- **Rounding:** base and head are sums of per-function risks each rounded to 4 decimals, summed in function-id order; `delta = round(head − base)`.
- **CHG-005** fires when CRAP (4 decimals) is > `crap.max` (equal doesn't), on scored head functions, at the function's name line. Fingerprint = rule + function id + `bodyHash`.
### Breakdown
`report.score.terms`: one term per scored head function, sorted by id: `fn`, `file`, `line`, `symbol`, `complexity`, `coverage` (null when not measured), `crap`, `dup`, `copies`, `sites`, `risk`. `head` equals the sum of the term risks (the engine throws otherwise). The terms are explanation only and not in `decisionHash`. The terminal and `report.md` show at most 10 rows by risk; with more than 5 copy-free functions they are summed in one line.

## Candidate metrics (not implemented)
Ideas that would measure the declared risk further; references are from memory, verify before citing. **Approach entropy** per concern (Shannon entropy over the ways one concern, such as dispatch or HTTP calls, is solved; 0 = one way) and **reuse ratio** (calls to existing symbols vs. newly defined functions) are the two we would build first. Others: degree of scattering (Eaddy et al., 2008), propagation cost (MacCormack et al., 2006), modularity violations and change entropy from git history (Wong 2011, Hassan 2009), mutation score on changed lines, assertion strength.
