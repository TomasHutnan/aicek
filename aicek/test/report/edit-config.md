<!-- aicek-report -->
## ❌ FAIL · aicek change-risk score 0

**Score** base 0 → head 0 (+0) · formula `Σ CRAP × (1 + copy) × sites` · decision `51f0c251f0c251f0c251f0c251f0c251f0c251f0c251f0c251f0c251f0c251f0`

**Findings** 1 blocker · 0 high · 0 medium · 0 low

| # | Severity | Rule | Location | Message |
| --: | :-- | :-- | :-- | :-- |
| 1 | blocker | `GATE-001` | `aicek.yml:11` | PR changes the gate's config; held until approved |

<details>
<summary>#1 GATE-001 · aicek.yml:11 · evidence</summary>

```
removed policies.canDispatch.used_by.batch (aicek.yml:11)
canDispatch handlers checked: before portal, api, batch; after portal, api
fix: review the config change, then approve it with the aicek-approved label (verify --approve-head)
```

</details>

<details>
<summary>Not checked (2)</summary>

- `src/api.ts#apiDispatch`: canDispatch: used\_by handler not found
- `tests/requirements/label.req.ts`: CHG-003 canDispatch: requirement tests failed to load; probe not run

</details>

**Coverage** measured

---
<sub>aicek 0.2.2 · config `aicek.yml@a3f9` · rerun: `aicek verify 1b2c3d1b2c3d..9e8d7c9e8d7c`</sub>
