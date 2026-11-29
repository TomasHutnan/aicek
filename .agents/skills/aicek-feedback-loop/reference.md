# aicek feedback loop: reference

## `.aicek/report.json`
Written by every `aicek verify` (canonical: sorted keys, repo-relative paths, no timestamps). Top-level keys: `config`, `coverage`, `decisionHash`, `findings`, `input`, `notChecked`, `probes`, `score`, `tool`, `verdict`.

| Field | Meaning |
| :--- | :--- |
| `verdict` | `PASS` or `FAIL` (same as exit 0 / 1) |
| `score` | `{base, head, delta, formula, coverage}`; `coverage` is `measured` or `not-measured` (then every function counts as 100 % covered) |
| `input` | `{mode: diff\|at\|tree, base, head, treeHash}`; `patch` refuses `-n<k>` when `HEAD`'s tree differs from `treeHash` |
| `findings[]` | Sorted by severity, file, line, rule. Number `#N` = index + 1 |
| `findings[].rule` | `CHG-002`, `DUP-001`, `DUP-002`, `CHG-003`, `CHG-005`, `TST-001`, `TST-005`, `TST-006`, `COV-001`, `GATE-001`, or a `conventions.<key>` |
| `findings[].fingerprint` | sha256, never contains the line; stable across moves. The plain view shows the first 4 hex |
| `findings[].subject` | The policy name for policy rules |
| `findings[].symbol` | `file#function` of the enclosing function |
| `findings[].evidence[]` | `{kind: location\|equivalence\|probe\|path\|note, message, loc?, snippet?}` |
| `findings[].fix` | Generated code line(s), or a message-only text when no code fix exists |
| `findings[].edits[]` | `{file, line, column, endLine, endColumn, replacement}` (1-based, end exclusive). Present only when aicek can fix the finding deterministically; `aicek patch -n<k> --agent none` applies exactly these |
| `findings[].cost.sites` | Edit sites the next change to this policy needs |
| `probes[]` | The owner's table: `{policy, canonicalSite, columns, oneEdit, sitesNeeded, failures[]}` |
| `notChecked[]` | `{site, reason}`: what aicek declined to judge (unsupported shape, more than 12 atoms, tests not run, ...) |
| `decisionHash` | Hash of verdict, score and sorted (rule, severity, fingerprint). Same code and config give the same value |

Handy one-liners:
```
node -e 'const r=require("./.aicek/report.json");for(const f of r.findings)console.log(f.rule,f.file+":"+f.line,f.edits?"edits":"manual")'
node -e 'const r=require("./.aicek/report.json");for(const n of r.notChecked)console.log(n.site,n.reason)'
```

## Which rule means what
| Rule | Meaning | Usual fix |
| :--- | :--- | :--- |
| CHG-002 | A `used_by` handler does not delegate to its policy, or calls it and ignores the verdict | Call the policy and let it guard the work |
| DUP-001 | A copy of a policy's condition outside every handler | Replace by a call to the policy |
| DUP-002 | A drifted copy: overlaps the policy but disagrees (`input` is the counterexample, `proof` a test that was run) | Replace by a call to the policy; do not patch the copy |
| CHG-003 | The change experiment reached fewer entry points than expected and no static finding explains it | `aicek probe --site <file:line>`, route that entry point through the policy |
| CHG-005 / COV-001 | Function over the CRAP limit / no coverage data | Simplify or add real tests |
| TST-001 | Assertion removed or loosened, `skip`/`only`/`todo` added | Restore the test; a human decides otherwise |
| TST-005 / TST-006 | Changed lines no test runs / a test without assertion | Add or fix the test |
| GATE-001 | `aicek.yml`, a rule file, a requirement test or a protected path changed | Revert, or ask the human to review and approve |
| `<convention key>` | An ast-grep or dependency-cruiser rule from `conventions` | Change the code to satisfy the rule |

## Modes
- `aicek verify --plain main..HEAD`: the diff, changed files and their importers. Only findings new at head fail (`gate.only_new`).
- `aicek verify --plain at <commit>`: the whole codebase at a commit.
- `aicek verify --plain`: the working tree, fully. Uncommitted work is checked; `patch` still needs a clean tree.
- `--json` prints the report bytes to stdout instead of the terminal view. `--max-findings <n>` limits the printed findings; the report keeps all.

## `probe`
`aicek probe --site src/orders/policy.ts:3` replays one injection of the experiment (the policy's `requirement` applied at that site) and reruns the requirement tests: it prints the rewritten condition and PASS/FAIL per entry point with the failing test. Use it to see why an entry point is not covered. It changes nothing in your tree.

## `patch` safety (why it may refuse)
Works on the current branch only, never pushes, needs a clean tree, refuses a stale report (HEAD's tree differs from `input.treeHash`; run `verify` again), skips `GATE-001` and `TST-001`, one commit per fix (`aicek patch: fix #N <rule> <file:line> (fp <8 hex>)`), writes `.aicek/patch-log.json`. `--agent none` applies only `edits`; findings without edits are listed as not fixed, and you fix them by hand.
