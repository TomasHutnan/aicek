# Rules from a reference package

The owner writes one model feature by hand, showing how everything else should be written. `aicek reconfig` derives structural rules from it; the owner prunes and freezes them.

[▶ Interactive pipeline](02-reference-package.html)

**Pipeline:** Reference feature → Extract facts → Generalise by role → Self-test → Owner prunes → Evidence cites the template

**For**
- The owner writes code, not YAML: the 'project hygiene' from the meeting.
- We found no tool that derives these rules from a reference feature.

**Against**
- Only fact kinds we implement are derived.
- One template per feature shape.

**Verdict**
- Stretch goal (`reconfig`). A strong pitch even if only partly built.
