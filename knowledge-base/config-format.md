# Config format: `aicek.yml`

The repo's quality rules, one file at the repo root. It states **what must hold**; the tool knows **how to check it**. Written once per repo by the owner, or proposed by `aicek reconfig` and reviewed. Any change to it is held by GATE-001 until someone approves explicitly. The schema is `aicek/src/config/schema.ts` (zod 4). Check codes are explained in [rules.md](rules.md), the probe in [probe.md](probe.md).

## Example (the demo repo)
```yaml
version: 1
requires: aicek 0.2.2                 # exact; another running version exits 2
language: typescript                  # only typescript
source:  ["src/**/*.ts"]
tests:   ["src/**/*.spec.ts", "tests/**/*.spec.ts"]
exclude: ["src/legacy/**"]

policies:                             # named decisions that must live in ONE place
  canDispatch:
    file: src/orders/policy.ts        # symbol = the key, unless `symbol:` says otherwise
    used_by:                          # label → handler; labels are the table columns, in this order
      portal: src/portal.ts#portalDispatch
      api:    src/api.ts#apiDispatch
      batch:  src/batch.ts#batchDispatch
    hint: "rejected orders must go through reject() for the audit log"   # optional owner note
    probe:                       # optional; confirms the static finding by running tests
      requirement: "$subject.shippingLabel != null"
      tests: tests/requirements/label.req.ts   # one top-level describe() per used_by label
  canRefund:
    file: src/payments/policy.ts
    used_by: ["src/payments/**/*.ts#*Refund"]  # list form, globs allowed; labels are the symbol names
    severity: { DUP-001: blocker }    # override one check's default

conventions:                          # structural rules through third-party engines
  no-raw-sql:  { uses: ast-grep, rule: rules/no-raw-sql.yml, severity: high }
  layers:      { uses: dependency-cruiser, rule: .dependency-cruiser.cjs, severity: blocker }

metrics:
  coverage:                           # optional
    command: "vitest run --coverage --coverage.reporter=lcov"   # run by aicek in each snapshot
    lcov: coverage/lcov.info          # default
  crap: { max: 30 }                   # CHG-005 above this (severity: medium by default)
  score: { formula: crap_dup_sites, max_increase: null }   # a number makes the score a gate condition

builtins:                             # on unless set to false
  test_tampering: blocker             # TST-001
  gate_integrity: blocker             # GATE-001
  empty_tests: medium                 # TST-006
  diff_coverage: low                  # TST-005
  protected: ["Dockerfile", ".github/workflows/**"]   # added to the derived set

gate:
  fail_on: blocker                    # blocker | high
  only_new: true                      # findings already present at base don't fail

output:                               # all optional; defaults shown. Never changes verdict, score, findings or decision hash
  dir: .aicek/
  formats: [text, json, sarif]        # also md; html is not implemented
  terminal: { color: auto, evidence: true, fix: true, not_checked: true }
  markdown: { max_findings: 50, max_evidence_blocks: 10, owner_table: true, not_checked: true }
  sarif:    { min_severity: info }
  witness:  true                      # write <dir>/witness/*.test.ts

ci:                                   # read by the workflow through `aicek config --github-output`
  pr_comment: always                  # always | on-failure | never
  sarif_upload: true
  annotations: false

reconfig:                             # advisory: written by `reconfig --dismiss`; verify never reads it
  dismissed:
    - { id: "near-miss:3f9a1c0b7d2e", reason: "sort comparators, not a business rule" }
```
Every object is strict: an unknown key is a config error with its line. YAML aliases are rejected. Only `source`, `tests`, `version`, `requires` and `language` are required; `conventions.<name>.severity` has no default.

## Top level
- `requires` pins the exact tool version, so "same tool version" is enforced, not hoped for.
- **Which config is used:** the one at **head**, never the working tree. In diff mode the base config is read too, for GATE-001.
- **Config hash:** sha256 over the RFC 8785 canonical JSON of the document as written (without `reconfig`), before defaults. Comments, formatting and key order don't change it; any value edit does.

## `policies.<name>`
A policy is a business decision with one home. One entry switches on these checks:

| Check | Default | Fires when |
| :--- | :--- | :--- |
| CHG-002 | blocker | A `used_by` handler doesn't delegate to the policy, or calls it without using the result |
| DUP-001 | high | A copy of the policy's condition sits **outside** every `used_by` handler (a new entry point, a helper). Searches all of `source` |
| DUP-002 | blocker | A condition overlaps the policy but is equivalent neither to it nor to its negation: a drifted copy, with a counterexample and a witness test |
| CHG-003 | blocker | The probe shows an entry point an edit at the policy doesn't reach, and no static finding explains it |

| Field | Meaning |
| :--- | :--- |
| `file`, `symbol` | Where the decision lives. `symbol` defaults to the key |
| `used_by` | Handlers that must delegate: map `label: file#symbol` (order = table columns) or a list of refs (label = symbol name; `*` allowed in the symbol). Must not be empty |
| `fields` | Optional. Fields that make up the decision (default: property reads on the policy's parameter) |
| `severity` | Optional. One value for all checks of this policy, or a map per check code |
| `hint` | Optional owner text, shown as a `note` in findings and given to `patch`; never used as the fix (the fix is generated from the AST, [rules.md](rules.md#rule-interface)) |
| `probe.requirement` | The simulated next requirement as a boolean expression; must contain `$subject`, bound at each site to the expression the decision reads from |
| `probe.tests` | Tests for the new requirement, one top-level `describe` per `used_by` label. They fail on current code by design, so they must not match the normal test glob (hence `.req.ts`) |
| `probe.regression` | Optional command run once at the confirmation step ([probe.md](probe.md#algorithm)) |

`policies.<name>.probe` was called `experiment` before. The old key is a config error (`policies.<name>.experiment was renamed to policies.<name>.probe`), not an alias.

**Policy body** must be one `return` expression whose `&&`/`||`/`??` are the function's only branches; anything else goes to `notChecked`. **Decision-site candidates** are conditions in `source` minus `exclude` and `tests` that share an atom with the body or read one of `fields`; one that can't be normalised or has more than 12 atoms goes to `notChecked`. **Delegation** may be transitive: at most 3 resolved calls through helpers inside `source`.

## `conventions.<name>`
The key is the rule ID shown in findings. A convention is a third-party rule file:
- `uses: ast-grep`: a standard ast-grep rule file, run with `ast-grep scan --rule <file> --json=stream` on the snapshot.
  Naming example (demo): `service-naming: { uses: ast-grep, rule: rules/service-naming.yml, severity: blocker }` with a rule `kind: type_identifier`, `inside: {any: [class_declaration, abstract_class_declaration], field: name}`, `not: {regex: "Service$"}`, `files: ["src/services/**/*.ts"]`: every class in `src/services/` must end in `Service`.
- `uses: dependency-cruiser`: a dependency-cruiser config, run with `depcruise --output-type json`.

Other linters could plug in as further `uses:` engines; only these two exist. A refused, missing or invalid rule file, a failed analyser run, unparseable output or a timeout is a `notChecked` entry (the verdict is unaffected); an analyser that can't start at all is a tool error (exit 2). A rule file must be a regular file whose real path stays inside the snapshot. **Declared limit:** a dependency-cruiser config is JS from the analysed repo and may `require` anything, so it runs at the same trust level as the repo's own tests. A richer `where` / `must` / `except` vocabulary is reserved for a later version.

## `metrics`
- `coverage` is optional. Without it, or with `verify --no-tests`, coverage is **not measured**: no command runs, every function counts cov = 100 % and the report says `score.coverage: "not-measured"`. A configured command that fails is different: 0 % plus a COV-001 info finding ([score.md](score.md#coverage-per-function)).
- `coverage.command` runs in a copy of each snapshot (base and head); aicek never reads a coverage file lying around in the working tree, so local and CI numbers agree. Commands are split POSIX-style without a shell; binaries resolve from `node_modules/.bin`; `npx` is refused.
- `crap.max` is the per-function limit for CHG-005; `crap.severity` defaults to `medium`.
- `score.formula` is always `crap_dup_sites`; `w_entropy` is accepted but ignored ([score.md](score.md)).

## `builtins`
- TST-001 needs nothing beyond `tests`. Each built-in takes a severity or `false`; TST-005 also needs `metrics.coverage` and produces nothing under `--no-tests`.
- **GATE-001's protected set is derived:** `aicek.yml`, every file it references (requirement tests, ast-grep rules, the dependency-cruiser config) plus `builtins.protected`. In diff mode it is the **union of base and head**, so a PR can't unprotect a file by dropping its reference. Paths are canonical repo-relative; an absolute path or one leaving the repo is a config error.
- **Approval:** `verify --approve <hash>` (CI: `--approve-head`, set when a human adds the review label). A matching hash downgrades every GATE-001 finding to `info` with message `approved` and records the hash in `config.approved`; a wrong hash approves nothing.
- **Who can switch GATE-001 off:** the base config, never the head of the same change. If the base config exists but doesn't validate, GATE-001 runs at `blocker`. Deleting or moving `aicek.yml` is itself a blocker.

## `gate`
- `fail_on`: `blocker` (default) or `high`. Severities: `blocker > high > medium > low`, plus `info` for tool notes (never fails); the same levels as the `patch -B/-H/-M/-L` flags.
- `only_new`: compares fingerprints with the base snapshot **as a multiset** (three identical findings at head against two at base: one is new). Pre-existing findings are dropped from `report.findings` entirely, so the report lists only what this change introduces. No baseline file is needed for PRs.

## `output`
Controls what is written and how it is rendered from the finished report; it never changes the verdict, score, findings, fingerprints or decision hash.

| Key | Meaning |
| :--- | :--- |
| `dir` | Where files go (repo-relative) |
| `formats` | `text` (terminal view), `json`, `sarif`, `md`, `html` (not implemented). `report.json` is always written because `patch`, `probe` and the summary read it |
| `terminal.color` | `auto` (TTY and `NO_COLOR` unset), `always`, `never`. `always` beats `NO_COLOR` |
| `terminal.evidence` / `fix` / `not_checked` | `false` drops the `why:` lines / the `fix:` lines and `next:` hint / the not-checked list from the terminal view (the report keeps them) |
| `markdown.*` | `max_findings` (50) and `max_evidence_blocks` (10) cap the PR comment; `owner_table` and `not_checked` switch sections off |
| `sarif.min_severity` | Lowest severity kept in `report.sarif` (default `info`: everything) |
| `witness` | `false`: no witness files written; the witness test still runs and the finding still says it was confirmed |

**Precedence:** CLI flags, then `aicek.yml`, then the defaults.

## `ci`
Switches for the workflow, read with `aicek config --github-output` ([cli.md](cli.md#aicek-config)); the CLI itself never posts or uploads anything. `pr_comment`: `always`, `on-failure` (only when verify exited 1), `never`. `sarif_upload`: `false` skips the code-scanning upload. `annotations`: `true` makes `verify` print `::error` / `::warning` commands. The demo workflow reads `ci.*` from the **base** branch's config, so a PR can't switch off its own comment.

**Decision: `output` and `ci` are not exempt from GATE-001.** They can't change the verdict, but `ci.pr_comment: never`, `markdown.max_findings: 0` or `sarif.min_severity: blocker` hide findings from the reviewers who approve the PR. Cost: a cosmetic edit needs the same `aicek-approved` label as a rule edit. That is cheap next to a PR that quietly mutes its own report.

## `reconfig`
Dismissals for `aicek reconfig` ([reconfig.md](reconfig.md#dismissing)): a list of `{id, reason}` (`policy:<name>`, `convention:<key>`, `probe:<policy>` or `near-miss:<hex>`; reason required; a duplicate id is a config error). Advisory only: `verify` never reads it, and it is **left out of the config hash** so a dismissal doesn't change the approval hash. A PR adding one is still held by GATE-001 and shows the raw diff.
