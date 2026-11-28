# Core check: one rule, many copies

Detects the owner's Patch B: a business rule re-implemented in several entry points instead of delegating to the shared policy. Proves it statically and with the one-edit probe.

[▶ Interactive pipeline](01-change-amplification.html)

**Pipeline:** Patch A / Patch B → Normalise conditions → Equivalence → Delegation check → Edit sites → One-edit probe → Evidence

**For**
- The owner's own example, automated: the strongest evidence for the 40-point criterion.
- Catches copies SonarQube's copy-paste detection can't (too short, reordered).

**Against**
- Equivalence is reliable for simple conditions only.
- The probe needs one scenario per entry point (written once, AI may help).

**Verdict**
- The core check. Build first.
