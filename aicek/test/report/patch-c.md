<!-- aicek-report -->
## ❌ FAIL · aicek change-risk score 10

**Score** base 0 → head 10 (+10) · formula `Σ CRAP × (1 + copy) × sites` · decision `51f0c251f0c251f0c251f0c251f0c251f0c251f0c251f0c251f0c251f0c251f0`

**Findings** 2 blocker · 0 high · 0 medium · 0 low

| # | Severity | Rule | Location | Message |
| --: | :-- | :-- | :-- | :-- |
| 1 | blocker | `CHG-002 canDispatch` | `src/api.ts:4` | handler does not use the shared canDispatch |
| 2 | blocker | `DUP-002 canDispatch` | `src/api.ts:5` | condition copies canDispatch but already disagrees with it |

<details>
<summary>#1 CHG-002 canDispatch · src/api.ts:4 · evidence</summary>

```
no call path to src/orders/policy.ts#canDispatch within 3 calls (src/orders/policy.ts:3)
fix: call canDispatch(…) instead of repeating its condition
```

</details>

<details>
<summary>#2 DUP-002 canDispatch · src/api.ts:5 · evidence</summary>

```
`!Order.ready` is equivalent to neither canDispatch nor ¬canDispatch; it agrees with ¬canDispatch on most inputs (src/orders/policy.ts:3)
counterexample: { hold: true, ready: true }
src/api.ts:5 dispatches, canDispatch says no
inside the api handler
confirmed by running .aicek/witness/3a607ec13b08.test.ts: on { hold: true, ready: true } the copy at src/api.ts:5 lets it through, canDispatch rejects it
fix: if (!canDispatch(o)) return reject(o);
```

</details>

<details>
<summary>Score breakdown</summary>

| Function | Location | CRAP | Copy | Sites | Risk |
| :-- | :-- | --: | :-- | --: | --: |
| `apiDispatch` | `src/api.ts:4` | 2 | `canDispatch` | 2 | 8 |
| `batchDispatch` | `src/batch.ts:5` | 2 | – | 1 | 2 |

</details>

**Owner's table** · one edit at `src/orders/policy.ts:3`

| Policy | portal | api | batch | Edit sites |
| :-- | :-- | :-- | :-- | --: |
| `canDispatch` | ✅ PASS | ❌ FAIL | ✅ PASS | 1 |

<details>
<summary>1 failing requirement after one edit</summary>

```
api: rejects a ready order without a label → expected rejected, got dispatched [tests/requirements/label.req.ts]
```

</details>

<details>
<summary>Not checked (2)</summary>

- `tests/requirements/label.req.ts`: CHG-003 canDispatch: no single-site edit makes api pass; not counted in sites needed
- `tests/requirements/label.req.ts`: CHG-003 canDispatch: the minimal set applied together did not pass all requirement tests

</details>

**Coverage** measured

---
<sub>aicek 0.2.3 · config `aicek.yml@a3f9` · rerun: `aicek verify 1b2c3d1b2c3d..9e8d7c9e8d7c`</sub>
