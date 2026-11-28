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
  dup(m)   = 1 if m re-implements an existing policy or helper (a DUP finding), else 0
  sites(m) = decision sites of the policy m implements (1 = canonical; default 1)
score    = Σ risk(m) over changed and affected functions  +  w_entropy × Δ approach entropy
```
- The formula name and weights live in `aicek.yml` and are printed in every report.
- **On the owner's example** (complexity 2, full coverage, so CRAP = 2):
  - Patch A: score **2**.
  - Patch B: each copy scores 2 × 2 × 3 = 12; three copies give **36**.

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
