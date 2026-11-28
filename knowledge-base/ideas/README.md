# Challenge 4 — Final ideas

**Chosen:** a deterministic quality gate CLI. `aicek verify` outputs **one score**, the **issues sorted by severity**, and an **exit code**. Handoff for the project repo: [../HANDOFF.md](../HANDOFF.md).

| Part | Role | Priority |
| :--- | :--- | :--- |
| [00 Final design](00-design.md) ([pipeline](00-design.html)) | The product: policy → rule pipeline → score → report → exit code; CI reruns it | **Must** |
| [01 One rule, many copies](01-change-amplification.md) ([pipeline](01-change-amplification.html)) | Core check for the owner's Patch A / Patch B, with the one-edit probe table | **Must** |
| [04 patch](04-fix-loop.md) ([pipeline](04-fix-loop.html)) | Agents fix the findings; the gate judges | Should |
| [02 Reference package → rules](02-reference-package.md) ([pipeline](02-reference-package.html)) | `reconfig`: the owner's model feature becomes rules | Stretch (pitch it anyway) |
| [03 Slow-decay history](03-drift-history.md) ([pipeline](03-drift-history.html)) | Demo storyline: the score rises over green commits | If time allows |

**Dropped:**
- Ranking SWE-bench patches: it's Python-only and doesn't show the owner's risk.
- Test strength as a separate idea: now rule TST-002.
- The LLM extension probe: judges reject an LLM in the verdict; the one-edit probe keeps its measurable part.

**Background:**
- [../challange.md](../challange.md): brief and organizer answers.
- [../research.md](../research.md): research, rule catalog, metrics, score.
- [../analysis-steps.md](../analysis-steps.md): full list of checks.
