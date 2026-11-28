# patch: agents fix, verify judges

`aicek patch` hands the selected findings (-a, -B, -H, -M, -L, -nX) to a coding agent in one pass; `--max-iter N` repeats fix → verify. The developer opens the PR only when verify passes.

[▶ Interactive pipeline](04-fix-loop.html)

**Pipeline:** Findings → Agent fixes → aicek verify → Developer reviews → CI confirms

**For**
- The AI proposes, a deterministic checker decides.
- The gate polices its own fixer.

**Against**
- The agent's output varies between runs: record a backup video.

**Verdict**
- Should-have after check works.
