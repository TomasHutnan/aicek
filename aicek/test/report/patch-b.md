<!-- aicek-report -->
## ❌ FAIL · aicek change-risk score 36

**Score** base 0 → head 36 (+36) · formula `Σ CRAP × (1 + copy) × sites` · decision `51f0c251f0c251f0c251f0c251f0c251f0c251f0c251f0c251f0c251f0c251f0`

**Findings** 2 blocker · 0 high · 0 medium · 0 low

| # | Severity | Rule | Location | Message |
| --: | :-- | :-- | :-- | :-- |
| 1 | blocker | `CHG-002 canDispatch` | `src/api.ts:5` | handler does not use the shared canDispatch |
| 2 | blocker | `CHG-002 canDispatch` | `src/batch.ts:5` | handler does not use the shared canDispatch |

<details>
<summary>#1 CHG-002 canDispatch · src/api.ts:5 · evidence</summary>

```
inline `!o.ready || o.hold` ≡ ¬canDispatch (src/orders/policy.ts:3)
fix: if (!canDispatch(o)) return reject(o);
```

</details>

<details>
<summary>#2 CHG-002 canDispatch · src/batch.ts:5 · evidence</summary>

```
inline `!o.ready || o.hold` ≡ ¬canDispatch (src/orders/policy.ts:3)
fix: if (!canDispatch(o)) return reject(o);
```

</details>

<details>
<summary>Score breakdown</summary>

| Function | Location | CRAP | Copy | Sites | Risk |
| :-- | :-- | --: | :-- | --: | --: |
| `apiDispatch` | `src/api.ts:4` | 3 | `canDispatch` | 3 | 18 |
| `batchDispatch` | `src/batch.ts:4` | 3 | `canDispatch` | 3 | 18 |

</details>

**Owner's table** · one edit at `src/orders/policy.ts:3`

| Policy | portal | api | batch | Edit sites |
| :-- | :-- | :-- | :-- | --: |
| `canDispatch` | ✅ PASS | ❌ FAIL | ❌ FAIL | 3 |

<details>
<summary>2 failing requirements after one edit</summary>

```
api: rejects a ready order without a label → expected rejected, got dispatched [tests/requirements/label.req.ts]
batch: rejects a ready order without a label → expected rejected, got dispatched [tests/requirements/label.req.ts]
```

</details>

Not checked: 0

**Coverage** measured

---
<sub>aicek 0.2.2 · config `aicek.yml@a3f9` · rerun: `aicek verify 1b2c3d1b2c3d..9e8d7c9e8d7c`</sub>
