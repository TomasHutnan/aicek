<!-- aicek-report -->
## ✅ PASS · aicek change-risk score 328

**Score** base 165 → head 328 (+163) · formula `Σ CRAP(m) × (1 + dup(m)) × sites(m)` · decision `e086000b53d6`

**Findings** 0 blocker · 0 high · 2 medium · 0 low

| # | Severity | Rule | Location | Message |
| --: | :-- | :-- | :-- | :-- |
| 1 | medium | `CHG-005` | `aicek/src/cli.ts:128` | CRAP 43 is over the limit 30 |
| 2 | medium | `CHG-005` | `aicek/src/engine.ts:479` | CRAP 52 is over the limit 30 |

Not checked: 0

**Coverage** not measured (every function counts as 100 % covered; the change experiment is skipped)

---
<sub>aicek 0.2.1 · config `aicek.yml@a00a` · rerun: `aicek verify eb227daaec79..a76edb128f7d`</sub>
