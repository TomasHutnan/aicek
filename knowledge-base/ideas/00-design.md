# Final design: deterministic quality gate CLI

`aicek verify` checks a diff against the owner's frozen rules and outputs one change-risk score, the issues sorted by severity, and an exit code. CI reruns the same command.

[▶ Interactive pipeline](00-design.html)

**Pipeline:** Owner's policy → Diff → Parse → facts → Rule pipeline → Probe (optional) → Score → Report → Exit code → CI step

**LLM used for:** none in verify; agents only in patch (04) and optionally for drafting rules in reconfig.

**For**
- One command, one score, one exit code: easy to demo and to gate on.
- Third-party tools plug in as rule kinds; our effort goes into the new checks.
- Deterministic by construction: pinned tools, sorted output, --verify.

**Against**
- The call graph misses dynamic dispatch and DI; we say so in the report.
- The score weights are a choice, not a law.

**Verdict**
- Build this. Everything else feeds it.
