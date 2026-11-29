# Score

One number per run, reported as base → head → delta. Lower is better. Configured in `metrics` of [aicek.yml](config-format.md).
**The gate is decided by blockers.** The score ranks risk and shows the trend; `metrics.score.max_increase` optionally makes it a gate condition too.

## CRAP, the base
The judges cited a "krab/crab" metric. We read it as **CRAP** (*Change Risk Anti-Patterns*, Savoia & Evans, 2007; tool crap4j; built on McCabe's 1976 complexity):

`CRAP(m) = comp(m)² × (1 − cov(m)/100)³ + comp(m)`

- `comp` is cyclomatic complexity, `cov` is test coverage in percent.
- Full coverage: CRAP equals the complexity. No coverage: comp² + comp.
- The usual flag threshold is 30; above complexity 30 no coverage brings it under. A Rust port, cargo-crap, is used as a CI gate.
- **Missing coverage counts as 0 %**, flagged with an INFO finding.
- **Alternative reading:** the Maintainability Index (Oman & Hagemeister, 1992), `MI = 171 − 5.2 ln V − 0.23 G − 16.2 ln LOC`. Still an open question for the judges ([challenge.md](challenge.md#open-questions)).

## Our extension: the declared risk built in
```
risk(m) = CRAP(m) × (1 + dup(m)) × sites(m)
  dup(m)   = 1 if m contains a copy of a policy's condition (a CHG-002, DUP-001 or DUP-002 finding), else 0
  sites(m) = edit sites of the policy m copies (policy + copies); 1 when m copies nothing
             A drifted copy (DUP-002) is a copy too: it must be updated on every policy change, so it counts as a site.
             Re-tests of one decision in an if / else-if or ternary chain count once.
score    = Σ risk(m) over the scored functions
```
Candidate extension, **not implemented**: `+ w_entropy × Δ approach entropy` (see candidate metrics below). `w_entropy` exists in the config but is ignored and never shown in the score.

**Scored functions** (the same rule for base and head, so base → head is a fair comparison):
- **Diff mode** (`verify a..b`): functions added or changed in the diff. A function that exists only on one side counts as 0 on the other.
- **Full scan** (`verify at`, `verify`): every function in `source`. The demo always uses diff mode, so the numbers on stage come from one rule.

The formula name lives in `aicek.yml` and is printed in every report, with the per-function breakdown (see Resolved in the implementation).

**On the demo** ([roadmap.md](roadmap.md#demo-setup)): base has `canDispatch` and the portal; the patches add `apiDispatch` and `batchDispatch`, both with full coverage.
| | Handler body (each of the two) | comp | CRAP | dup | sites | risk per handler | score (base → head) |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| Patch A | `if (!canDispatch(o)) return reject(o); return dispatch(o);` | 2 | 2 | 0 | 1 | 2 | 0 → **4** |
| Patch B | `if (!o.ready \|\| o.hold) return reject(o); return dispatch(o);` | 3 | 3 | 1 | 3 | 18 | 0 → **36** |

`comp` counts the `if` and the `||`. These numbers hold only if the demo code has exactly these shapes; a golden test on the demo repo pins them, and the slides quote the test's output, not this table.

## Resolved in the implementation (`aicek/src/score/`)
- **Coverage per function** = DA lines with hits > 0 / DA lines inside the function's span (inclusive; lines of nested functions count for the outer one too). Fallbacks: no DA line in the span but an `FN` record starts in it → 100 % if its `FNDA` hits > 0, else 0 %. No DA and no FN in the span, the file missing from LCOV, or no LCOV at all → 0 % and an INFO **COV-001** finding at the function (evidence: the run-level coverage notes).
- **Coverage is optional.** If `metrics.coverage` is absent from `aicek.yml`, or `verify --no-tests` is given, coverage is **not measured**: the command never runs, every scored function uses cov = 100 % (CRAP = complexity, so the score measures structure only), no COV-001 findings are produced, and `score.coverage` is `"not-measured"` (`"measured"` otherwise). 100 % is the neutral value: it adds nothing beyond complexity, so the number is comparable across repos with and without tests and never penalises a repo for having no test setup. Skipping is explicit and recorded in the report and the terminal header.
- **A configured command that fails keeps 0 % + COV-001.** A broken test setup must not score better than a working one, so only an explicit choice (no config, or `--no-tests`) skips coverage; a failure does not.
- **Where coverage runs:** in a throwaway copy `$TMPDIR/aicek/<treeHash>/coverage-<side>-<random>` of the snapshot (shared snapshots stay pristine), deleted afterwards. A committed LCOV at the configured path is removed from the copy first. Command failure, timeout or missing/empty LCOV → `lcovHash: null` and a note, never a crash. For vitest, the command itself should pass `--pool=forks --maxWorkers=1 --no-file-parallelism`.
- **LCOV hash** = sha256 over the canonical *parsed* LCOV (repo-relative paths, records sorted, TN/summary lines dropped), so the temp directory and record order don't change it.
- **Diff-mode domain:** only functions in files of the diff; changed = new, deleted (scored on base only) or `bodyHash` differs. A renamed file maps `old#f` to `new#f`, so a pure rename scores 0.
- **Rounding:** base and head are sums of 4-decimal risks, `delta = round(head − base)`; sums run in function-id order.
- **CHG-005** fires when CRAP, rounded to 4 decimals as printed, is > `crap.max` (equal does not), on scored head functions, at the function's name line. Fingerprint = rule + function id + bodyHash.
- **Entropy term:** not implemented; `w_entropy` is accepted in the config but has no effect, and the score formula shown everywhere is `Σ CRAP × (1 + copy) × sites`.
- **Breakdown (`report.score.terms`):** one term per scored **head** function, sorted by function id: `fn`, `file`, `line` (name line, AST), `symbol`, `complexity`, `coverage` (0–100, `null` when not measured), `crap`, `dup`, `copies` (policy name, only when dup = 1; with several policies the one that gives the function its sites, ties in config order), `sites`, `risk`; all rounded to 4 decimals. `head` is the rounded sum of the rounded term risks, so the terms add up to `head` exactly (the engine throws otherwise). The base side is a single number (`base`), no `baseTerms`. The terms are explanation only: they are not in `decisionHash`. Demo: patch A 4 = 2 + 2, patch B 36 = 18 + 18, patch C 10 = 8 + 2.
- **How the breakdown is shown** (terminal and `report.md`; the report keeps all terms): rows sorted by risk descending (ties by function id), at most 10, then `+N more in report.json`. When more than 5 functions have no copy (dup 0, sites 1: risk = CRAP) they are not listed but summed in one line (`+ 7 functions without copies: 23`). Pretty: `Score 36 (+36 from 0)  Σ CRAP × (1 + copy) × sites` and one row per function (`apiDispatch  18 = CRAP 3 × 2 copies canDispatch × 3 sites   src/api.ts:4`; `2 copies` is the factor 1 + dup). Plain: `SCORE 36 base=0 delta=+36 formula=sum(CRAP*(1+dup)*sites)` and one `  term: …` line per row. Markdown: a collapsed `Score breakdown` table (Function, Location, CRAP, Copy, Sites, Risk). Text from the repo (names, paths, policy names) goes through the terminal sanitiser or Markdown escaping.
- **Rounding detail:** `head` and `base` are the sum of per-function risks each rounded to 4 decimals (not the rounded sum of raw risks); identical for integers.

## Candidate metrics (beyond the MVP formula)
All computed as a delta per PR. A metric becomes a gate rule through a threshold or "must not increase".
*References are from memory; verify before citing.*

**Consistency: "a second way"**
| Metric | Measures | Exists elsewhere? |
| :--- | :--- | :--- |
| Approach entropy per concern ★ | For each declared concern (HTTP client, config access, errors, dispatch rule): Shannon entropy over the ways it's solved. 0 = one way | Not found. **Our core metric, stretch** |
| Reuse ratio ★ | Calls to existing project symbols vs. newly defined functions in new code | Not found |
| Vocabulary consistency | New identifiers using synonyms of glossary terms (`client`/`customer`) | Identifier-quality research (Lawrie et al.) |
| Type / schema clones | Two DTOs with the same fields; the same validation twice | Not in SonarQube CPD |

**Changeability: the cost of the next change**
| Metric | Measures | Exists elsewhere? |
| :--- | :--- | :--- |
| Degree of scattering ★ | How many places implement one concern (Eaddy et al., 2008: correlates with defects) | Research; generalises our site count |
| Propagation cost | Share of the system a change can reach transitively (MacCormack et al., 2006) | DV8 / research |
| Decoupling level | How well modules can change independently (Mo et al., ICSE 2016) | DV8 (commercial) |
| Entry point → decision depth | Hops from an entry point to where a rule is decided | Not found |
| Speculative generality | Single-implementation interfaces, forward-only wrappers | Partly (dead-code tools) |

**Hidden coupling (needs git history)**
| Metric | Measures | Exists elsewhere? |
| :--- | :--- | :--- |
| Modularity violations | Files that change together without a code dependency (Wong et al., ICSE 2011) | CodeScene, DV8 |
| Architecture hotspots | Unstable interface, cross-module cycle (Xiao et al., ICSE 2016) | DV8 |
| Change entropy | How scattered a change is over files (Hassan, ICSE 2009) | Research |
| Tangled PR | One PR touching unrelated concerns | Research |

**Tests and dependencies**
| Metric | Measures | Exists elsewhere? |
| :--- | :--- | :--- |
| Mutation score on changed lines | Do tests notice behaviour changes in the diff? | Stryker (TST-002) |
| Assertion density / strength | Weak assertions (`toBeDefined()` only) | Small linters |
| Policy → test traceability | Every policy has accept and reject tests | Not found |
| Config sprawl, dependency weight | New env vars / flags; new and duplicate-purpose dependencies | Partly (Dependabot) |

**Pick after the MVP:** approach entropy, reuse ratio, degree of scattering. Each measures the declared risk and fits in one sentence.
