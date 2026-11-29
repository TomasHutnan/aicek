<!-- aicek-report -->
## ✅ PASS · aicek change-risk score 4

**Score** base 0 → head 4 (+4) · formula `Σ CRAP × (1 + copy) × sites` · decision `51f0c251f0c251f0c251f0c251f0c251f0c251f0c251f0c251f0c251f0c251f0`

**Findings** 0 blocker · 0 high · 0 medium · 0 low

No findings.

<details>
<summary>Score breakdown</summary>

| Function | Location | CRAP | Copy | Sites | Risk |
| :-- | :-- | --: | :-- | --: | --: |
| `apiDispatch` | `src/api.ts:5` | 2 | – | 1 | 2 |
| `batchDispatch` | `src/batch.ts:5` | 2 | – | 1 | 2 |

</details>

**Owner's table** · one edit at `src/orders/policy.ts:3`

| Policy | portal | api | batch | Edit sites |
| :-- | :-- | :-- | :-- | --: |
| `canDispatch` | ✅ PASS | ✅ PASS | ✅ PASS | 1 |

Not checked: 0

**Coverage** measured

---
<sub>aicek 0.2.2 · config `aicek.yml@a3f9` · rerun: `aicek verify 1b2c3d1b2c3d..9e8d7c9e8d7c`</sub>
