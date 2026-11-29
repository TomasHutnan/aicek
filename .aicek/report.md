<!-- aicek-report -->
## ✅ PASS · aicek change-risk score 4419

**Score** 4419 · formula `Σ CRAP(m) × (1 + dup(m)) × sites(m)` · decision `10a799a72831`

**Findings** 0 blocker · 0 high · 12 medium · 0 low

| # | Severity | Rule | Location | Message |
| --: | :-- | :-- | :-- | :-- |
| 1 | medium | `CHG-005` | `aicek/src/cli.ts:129` | CRAP 43 is over the limit 30 |
| 2 | medium | `CHG-005` | `aicek/src/engine.ts:479` | CRAP 52 is over the limit 30 |
| 3 | medium | `CHG-005` | `aicek/src/facts/conditions.ts:622` | CRAP 33 is over the limit 30 |
| 4 | medium | `CHG-005` | `aicek/src/patch/index.ts:152` | CRAP 66 is over the limit 30 |
| 5 | medium | `CHG-005` | `aicek/src/reconfig/index.ts:63` | CRAP 44 is over the limit 30 |
| 6 | medium | `CHG-005` | `aicek/src/reconfig/mine.ts:135` | CRAP 48 is over the limit 30 |
| 7 | medium | `CHG-005` | `aicek/src/rules/own/drift.ts:261` | CRAP 50 is over the limit 30 |
| 8 | medium | `CHG-005` | `aicek/src/rules/own/guard.ts:161` | CRAP 37 is over the limit 30 |
| 9 | medium | `CHG-005` | `aicek/src/rules/own/guard.ts:403` | CRAP 34 is over the limit 30 |
| 10 | medium | `CHG-005` | `aicek/src/rules/own/guard.ts:458` | CRAP 41 is over the limit 30 |
| 11 | medium | `CHG-005` | `aicek/src/rules/own/policy.ts:156` | CRAP 49 is over the limit 30 |
| 12 | medium | `CHG-005` | `aicek/src/score/lcov.ts:95` | CRAP 41 is over the limit 30 |

Not checked: 0

**Coverage** not measured (every function counts as 100 % covered; the change experiment is skipped)

---
<sub>aicek 0.2.1 · config `aicek.yml@a00a` · rerun: `aicek verify`</sub>
