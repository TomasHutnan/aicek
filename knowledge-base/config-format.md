# Config format: `aicek.yml`

The repo's quality rules, one file at the repo root. It states **what must hold**; the tool knows **how to check it**.
Written once per repo, by the owner or proposed by `aicek reconfig` and then reviewed.
Any change to it is held by GATE-001 until someone reviews it explicitly.

Status: **v1 proposal**. Derived from the team draft (riskcheck.yml), with the changes listed at the end.
How the experiment runs is in [probe.md](probe.md). What each check code means is in [rules.md](rules.md).

## Example (the demo repo)

```yaml
version: 1
requires: aicek 0.1.0                 # exact; another version exits 2
language: typescript                  # selects the extractor (typescript → ts-morph)
source:  ["src/**/*.ts"]
tests:   ["src/**/*.spec.ts", "tests/**/*.spec.ts"]
exclude: ["src/legacy/**"]

# 1. POLICIES: named business decisions that must live in ONE place.
#    Risk: a rule enforced separately at several entry points, so the next
#    requirement change has to be repeated in several places.
policies:
  canDispatch:
    file: src/orders/policy.ts        # symbol = the key, unless `symbol:` says otherwise
    used_by:                          # label → handler; labels become the table columns, in this order
      portal: src/portal.ts#portalDispatch
      api:    src/api.ts#apiDispatch
      batch:  src/batch.ts#batchDispatch
    hint: "rejected orders must go through reject() for the audit log"   # optional owner note, shown as evidence

    experiment:                       # optional; confirms the static finding by running tests
      requirement: "$subject.shippingLabel != null"
      tests: tests/requirements/label.req.ts   # one top-level describe() per used_by label

  canRefund:
    file: src/payments/policy.ts
    used_by: ["src/payments/**/*.ts#*Refund"]  # a glob; labels are the symbol names
    severity: { DUP-001: blocker }    # override one check's default

# 2. CONVENTIONS: structural rules through third-party engines.
conventions:
  no-raw-sql:
    uses: ast-grep                    # runs `sg scan` with this rule file
    rule: rules/no-raw-sql.yml
    severity: high
  layers:
    uses: dependency-cruiser
    rule: .dependency-cruiser.cjs
    severity: blocker

# 3. METRICS: the score, plus optional per-function limits.
metrics:
  coverage:
    command: "vitest run --coverage --coverage.reporter=lcov"   # run by aicek in each snapshot
    lcov: coverage/lcov.info
  crap:
    max: 30                           # per scored function → CHG-005
  score:
    formula: crap_dup_sites           # Σ CRAP × (1 + dup) × sites, see score.md
    max_increase: null                # a number makes the score a gate condition too

# 4. BUILT-IN CHECKS: on unless switched off.
builtins:
  test_tampering: blocker             # TST-001
  gate_integrity: blocker             # GATE-001
  empty_tests: medium                 # TST-006: a changed test makes no assertion (or false)
  diff_coverage: low                  # TST-005: changed lines no test runs, needs coverage (or false)
  protected: ["Dockerfile", ".github/workflows/**"]   # added to the derived set

# 5. GATE: how findings become PASS / FAIL.
gate:
  fail_on: blocker                    # this severity or higher fails
  only_new: true                      # in diff mode, findings already present at base don't fail

# 6. OUTPUT: what is written and shown. All keys optional; the values below are the defaults
#    (formats and dir as in the demo repo). None of it changes the verdict, score, findings or decision hash.
output:
  dir: .aicek/
  formats: [text, json, sarif]       # files written; text = terminal. Also md (report.md, the PR comment body); html is not implemented
  terminal: { color: auto, evidence: true, fix: true, not_checked: true }
  markdown: { max_findings: 50, max_evidence_blocks: 10, owner_table: true, not_checked: true }
  sarif:    { min_severity: info }   # findings below it are left out of report.sarif
  witness:  true                     # write <dir>/witness/*.test.ts

# 7. CI: which integrations the demo workflow (and any workflow using `aicek config --github-output`) runs.
ci:
  pr_comment: always                 # always | on-failure | never
  sarif_upload: true
  annotations: false                 # ::error/::warning workflow commands from verify

# 8. RECONFIG: advisory only. Proposals and near-misses `aicek reconfig` should stop showing.
#    Written by `aicek reconfig --dismiss <id>... --reason "<text>"`; never read by verify.
reconfig:
  dismissed:
    - id: near-miss:3f9a1c0b7d2e
      reason: sort comparators, not a business rule
```

## Field reference

### Top level
| Field | Required | Meaning |
| :--- | :--- | :--- |
| `version` | yes | Format version. The tool rejects versions it doesn't know |
| `requires` | yes | Exact aicek version. A mismatch is a config error (exit 2), so "same tool version" is enforced, not hoped for |
| `language` | yes | Extractor. Only `typescript` in the PoC |
| `source` / `tests` / `exclude` | yes / yes / no | Globs, relative to the repo root. `tests` is separate because TST-001 and the experiment need to know what a test is |

**Which config is used:** always the one at **head** (the commit being checked), never the working tree. In diff mode the base config is read too, for GATE-001.

### `policies.<name>`
A policy is a business decision with one home. One entry switches on these checks ([rules.md](rules.md#chg-the-cost-of-the-next-change)):

| Check | Default severity | Fires when |
| :--- | :--- | :--- |
| CHG-002 | blocker | A `used_by` handler doesn't delegate to the policy. Evidence: its inline copy, the equivalence, the probe row |
| DUP-001 | high | A copy of the policy's condition sits **outside** every `used_by` handler (a new entry point, a helper) |
| DUP-002 | blocker | A condition that overlaps the policy but is equivalent neither to it nor to its negation: a drifted copy ([rules.md](rules.md#dup-a-second-way-to-do-what-the-project-already-does-the-core-risk)). Evidence: a counterexample and, with tests enabled, a witness test that was run and failed |
| CHG-003 | blocker | The experiment shows an entry point that an edit at the policy doesn't reach, **and no static finding explains it** (a static blind spot, e.g. dynamic dispatch) |

| Field | Meaning |
| :--- | :--- |
| `file`, `symbol` | Where the decision lives. `symbol` defaults to the key |
| `used_by` | Handlers that must delegate. A map `label: file#symbol` (order = table column order), or a list of refs where the label is the symbol name. `#` patterns may use `*` |
| `fields` | Optional. The fields that make up the decision. Default: the property reads on the policy's parameter (`order.ready`, `order.hold`). A condition that reads these fields outside the policy is a **decision site** |
| `severity` | Optional. One value for all checks of this policy, or a map per check code |
| `hint` | Optional free text from the owner (why the policy exists, how to apply it). Shown in findings as a `note` evidence item and given to `patch`; never used as the fix. The fix itself is generated per site from the AST ([rules.md](rules.md#rule-interface)) |
| `experiment.requirement` | The simulated next requirement, as a boolean expression. `$subject` is bound at each site to the expression the decision reads from (`order`, `o`, `job.order`) |
| `experiment.tests` | Tests for the new requirement: accept with a label, reject without, one top-level `describe` per `used_by` label. **They fail on current code by design,** so they must not match the normal test glob (hence `.req.ts`) |
| `experiment.regression` | Optional command for existing behaviour, run once at the confirmation step ([probe.md](probe.md#algorithm)). Binaries resolve from `./node_modules/.bin`, never through `npx` |

**DUP-001 searches all of `source`, not just `used_by`.** The most likely AI mistake is a new fourth entry point that copies the condition, and that one isn't in any list yet.

### `conventions.<name>`
The key is the rule ID shown in findings. In v1 a convention is a third-party rule file:
- `uses: ast-grep`: a standard ast-grep rule file (`id`, `rule`, `files`, `message`, `fix`), run with `sg scan --json=stream` on the snapshot.
- `uses: dependency-cruiser`: a dependency-cruiser config, run with `depcruise --output-type json` on the snapshot.

**Styling checks are conventions too** (team decision, 2026-11-28): a linter or formatter plugs in as another `uses:` engine (e.g. `uses: eslint` with the repo's config file), with its own severity, not as a separate config section. Only `ast-grep` and `dependency-cruiser` adapters exist so far.

**Rule-file safety and failures:** the `rule` file must be a regular file whose real path stays inside the analysed snapshot (a symlink leaving the tree is refused, since a dependency-cruiser config is executed JS). A refused, missing or invalid rule file, a failed analyser run or unparseable output is a `notChecked` entry for `conventions.<name>` (not a config error; the verdict is unaffected). A run that exceeds its timeout is also `notChecked`; an analyser that cannot start at all is a tool error (exit 2). **Declared limit:** only the entry rule file is contained in the snapshot. A dependency-cruiser config is JS from the analysed repo and may `require` or extend anything, so it runs at the same trust level as the repo's own tests for coverage.

The team draft's own `where` / `must` / `except` vocabulary is **reserved for v2** (see [roadmap.md](roadmap.md)). The two engines cover the demo's structural and layer rules, and the decorator examples didn't fit the demo app, which uses plain functions.

### `metrics`
- `coverage` is **optional**. Without it (or with `verify --no-tests`) coverage is not measured: no command runs, every function counts cov = 100 % and the report says `score.coverage: "not-measured"`. A configured command that fails is not the same thing: it counts 0 % with an INFO finding (score.md).
- `coverage.command` runs in each snapshot (base and head) that needs a score. `coverage.lcov` is where it writes LCOV. aicek never reads a coverage file lying around in the working tree, so local runs and CI get the same numbers. Function coverage is computed from the line hits inside each function's span; the LCOV hash goes into the report. No command, or it fails: 0 % and an INFO finding.
- `crap.max` is a per-function limit (CHG-005, default severity medium). `score` defines the single reported number; see [score.md](score.md).

### `builtins`
- TST-001 needs no settings beyond `tests`. TST-006 (`empty_tests`, default `medium`) and TST-005 (`diff_coverage`, default `low`) are on by default, switched off with `false`; TST-005 also needs `metrics.coverage` and produces nothing under `--no-tests` ([rules.md](rules.md#tst-006-and-tst-005-details)).
- GATE-001's protected set is **derived**, so nobody has to keep a list up to date: `aicek.yml`, every file it references (requirement tests, ast-grep rules, the dependency-cruiser config), plus `builtins.protected`. In diff mode it is the **union of base and head**, so a PR can't unprotect a file by dropping its reference.
- **How a reviewed change passes:** `verify --approve <hash>`, where `<hash>` is the head config hash. CI sets it when the PR has the review label. The approved hash is recorded in the report, so the input that changed the verdict is visible.
  - A matching hash downgrades every GATE-001 finding to `info` with message `approved` (same fingerprint, no `fix`, a note naming the hash). The findings stay in the report as the audit trail; `info` never fails, so the verdict can pass. `config.approved` holds the hash.
  - A hash that doesn't match the head config hash approves nothing: the findings stay blockers with a note, and `config.approved` is not set.
- **Who can switch GATE-001 off:** the base config, never the head of the same change. If a base `aicek.yml` exists and validates, its `gate_integrity` applies (when it is `false`, the head may switch the check on). If it exists but doesn't validate, GATE-001 runs at `blocker`. Only a PR that adds `aicek.yml` takes the head's setting. Deleting or moving `aicek.yml` is itself a GATE-001 blocker, and the files the base config references stay protected.
- **Paths in the protected set** are canonical repo-relative: `//` and `/./` collapse, `..` resolves, a leading `./` and a trailing `/` are dropped. A path that is absolute or leaves the repo is a config error.

### `gate`
- `fail_on`: `blocker` (default) or `high`. Severities are `blocker > high > medium > low`, plus `info` for tool notes. The same four levels as the `patch -B/-H/-M/-L` flags.
- `only_new`: compares fingerprints with the base snapshot, which diff mode extracts anyway, **as a multiset**. Three identical findings at head against two at base means one is new. No baseline file is needed for PRs; a committed `.aicek/baseline.json` for `verify at` is a later option. **Pre-existing findings are dropped from `report.findings`** (not shown, not numbered, not in the decision hash), so the report lists only the findings this change introduces.

### `output`
Everything is optional; omitted keys take the defaults in the example. **Output options never change the verdict, score, findings, fingerprints or decision hash**: they only decide what is written and how it is rendered from the finished report. The one visible trace is the DUP-002 confirmation text, which names the witness file the test ran from, whether or not `witness` writes it.

| Key | Meaning |
| :--- | :--- |
| `dir` | Where the files go (repo-relative) |
| `formats` | Any of `text` (terminal view), `json`, `sarif` (`report.sarif`), `md` (`report.md`: the GitHub-flavoured PR comment body with the `<!-- aicek-report -->` marker, layout in [cli.md](cli.md#output-files)), `html` (not implemented). **`report.json` is always written**, whatever `formats` says, because `patch`, `probe` and the terminal summary read it; `json` in the list only documents the intent. `formats` controls the other files and whether the terminal view is printed |
| `terminal.color` | `auto` (colour when stdout is a TTY and `NO_COLOR` is unset or empty), `always`, `never` |
| `terminal.evidence` | `false` drops the `why:` evidence lines under each finding (the `cost:` line stays) |
| `terminal.fix` | `false` drops the `fix:` lines and the `next:` hint |
| `terminal.not_checked` | `false` drops the `not checked (N)` list from the terminal view (the report keeps it) |
| `markdown.max_findings` | Rows of the findings table, then `+N more in report.json`. Integer >= 0, default 50 |
| `markdown.max_evidence_blocks` | Blockers that get a `<details>` evidence block. Integer >= 0, default 10 |
| `markdown.owner_table` | `false` leaves out the owner's table sections |
| `markdown.not_checked` | `false` leaves out the not-checked section (also the `Not checked: 0` line) |
| `sarif.min_severity` | Lowest severity kept in `report.sarif` (`blocker`, `high`, `medium`, `low`, `info`). Default `info`: everything, as before. Rules in the SARIF are those of the kept results |
| `witness` | `false`: no `<dir>/witness/*.test.ts` files are written (a stale directory is still removed). The witness test still runs and the DUP-002 finding still carries the confirmation |

**Status:** `terminal.color` is applied now; `evidence`, `fix` and `not_checked` are validated and resolved (`aicek/src/config/terminal-options.ts`) but take effect when the terminal renderer on `feat/terminal` is wired to them.

**Precedence:** CLI flags, then `aicek.yml`, then the defaults above. `--format` replaces `output.formats`; `--color` / `--no-color` replace `terminal.color`; `--annotations` / `--no-annotations` replace `ci.annotations`. `terminal.color: always` beats `NO_COLOR`; an explicit choice wins over the environment hint.

### `reconfig`
Optional. Dismissals for `aicek reconfig` ([reconfig.md](reconfig.md#dismissing)). **Advisory only: `verify` never reads it.**

| Key | Meaning |
| :--- | :--- |
| `dismissed` | List of `{id, reason}`, default empty. `id` is a proposal id (`policy:<name>`, `convention:<key>`, `experiment:<policy>`) or a near-miss id (`near-miss:<hex>`). `reason` is required and non-empty. Every object is strict; a duplicate `id` is a config error (exit 2) pointing at the second entry's line. `--dismiss` appends and keeps the list sorted by `id` |

**Verdict and hash (decision):** `reconfig` is **excluded from the config hash**, so adding or removing a dismissal changes neither `report.json` (`config.hash` included) nor the decision hash. It cannot hide anything from `verify`: a dismissal only mutes what a later `reconfig` prints. **GATE-001** still protects `aicek.yml`, so a PR that adds a dismissal is held and reviewed like any config change (the raw diff shows the added `reconfig.dismissed` item with its reason); only the approval hash no longer depends on it.

### `ci`
Switches for the CI integration. The CLI does not post comments or upload anything itself; the workflow reads these values with `aicek config --github-output` ([cli.md](cli.md#aicek-config)) and branches on them.

| Key | Meaning |
| :--- | :--- |
| `pr_comment` | `always` (sticky comment on every run), `on-failure` (only when verify exited 1, so a PASS posts nothing; an already posted comment stays as it was), `never` |
| `sarif_upload` | `false`: the workflow skips the code-scanning upload |
| `annotations` | `true`: `verify` prints GitHub `::error` / `::warning` workflow commands for findings (blocker and high as errors, medium as warnings; low and info none), positioned by the finding's AST line. Default `false`: off, so local runs and other CI systems never see stray command lines |

`aicek config --github-output` also derives `verify_formats`: `formats` plus `md` when `pr_comment` is not `never` and plus `sarif` when `sarif_upload` is true, so the workflow's `--format` always produces what its later steps need.

**Which config the workflow trusts:** the demo workflow reads `ci.*` from the **base** branch's `aicek.yml` (`aicek config --from origin/<base>`), falling back to the checkout only when the base has none (a PR that adds the config). Otherwise a PR could switch its own comment and upload off.

**GATE-001 and the output keys (decision):** `output` and `ci` are **not exempt**; any edit to `aicek.yml` is still held. The tempting argument for an exemption (they cannot change the verdict) is true for the verdict but not for what reviewers see: `ci.pr_comment: never`, `markdown.max_findings: 0` or `sarif.min_severity: blocker` hide findings from the people who approve the PR, and `output.dir` moves where reports go. Cost of keeping it: a cosmetic output edit needs the same `aicek-approved` label as a rule edit. That is cheap next to a PR that quietly mutes its own report. The config hash is therefore still over the whole document as written, `output` and `ci` included. The one exception is `reconfig`, which is left out of the hash (see above).

## Resolved in the implementation
Decisions made while writing the schema (`aicek/src/config/schema.ts`):
- **`output` and `ci`** are described under their own headings above. Their defaults reproduce the behaviour before they existed; `sarif.min_severity` defaults to `info` (not `low`) for that reason.
- **Config hash** is sha256 over the RFC 8785 canonical JSON of the document **as written** (without the advisory `reconfig` key), before defaults. Comments, formatting and key order don't change it; any value edit does. `requires` pins the tool version, so defaults can't drift under the hash.
- **Every object is strict:** an unknown key is a config error with its line. YAML aliases are rejected.
- **`conventions.<name>.severity` is required;** there is no default.
- **`builtins.test_tampering` / `gate_integrity` / `empty_tests` / `diff_coverage`** accept a severity or `false` to switch the check off.
- **`metrics.score.w_entropy`** exists, default `0`, but the entropy term is not implemented: the value is ignored ([score.md](score.md)).
- **List-form `used_by` with a glob symbol** (`#*Refund`) has no label until matching; the matched symbol name becomes the label.
- **`experiment.requirement` must contain `$subject`.** `used_by` must not be empty.
- **Commands** (`coverage.command`, `regression`) are split POSIX-style without a shell (`--flag="a b"` is one argument), and binaries resolve from `node_modules/.bin`; `npx` is refused.
- **Delegation (CHG-002)** may be transitive: handler → helper → policy, at most 3 resolved calls, helpers inside `source`; calls from functions nested in a handler count as the handler's. A handler that delegates but also copies the condition inline is still flagged at the copy, with the call path as evidence (`aicek/src/rules/own/`).
- **Policy body** must be one `return` expression whose `&&`/`||`/`??` are the function's only branches; anything else (early returns, `if`, `switch`, a ternary) goes to `notChecked` and no sites are searched for that policy.
- **Decision-site candidates** are conditions in `source` minus `exclude` and `tests` that share an atom with the body or read one of `fields` (matched on the property path after the receiver: `order.ready` ≡ `Order.ready`). A candidate that can't be normalised or has more than 12 atoms goes to `notChecked`.

## Changes from the draft (riskcheck.yml), and why
| Draft | Now | Why |
| :--- | :--- | :--- |
| `riskcheck.yml` | `aicek.yml` | The team chose the name `aicek` |
| `severity: error / warning` | `blocker / high / medium / low`, with defaults per check | Matches the judges' "blockers" and the `patch` flags. One problem should not print at two severities |
| `policies.<name>.fix: "<code>"` | `hint: "<text>"`, and the fix is generated | A literal code string fits one shape (`if (!canDispatch(o)) return reject(o)`) and is wrong for a filter callback or another variable name. The fix is now computed per site from the AST; the owner's text is a hint |
| `max_sites: 1` | dropped | A policy has one site by definition; every extra site is already a CHG-002 or DUP-001 finding. The site count is reported as cost |
| `used_by:` list | map `label: ref` (list still allowed) | The owner's table needs column names, in order |
| `experiment.tests: label.spec.ts` | `label.req.ts`, one `describe` per label | These tests fail on current code. A `.spec.ts` name would make `npm test` red. The `describe` names map results to table columns |
| `experiment.regression: npm test` per site | optional, once at confirmation | Existing tests that create orders without a label fail after **any** correct injection, so per-site regression would mark every site red |
| `where` / `must` / `except` | reserved for v2 | ast-grep and dependency-cruiser cover the demo; the decorator examples didn't fit it |
| `metrics.crap.scope: changed` | dropped | Scope comes from the CLI (`verify a..b` vs. `verify at`), not the config |
| `coverage: coverage/lcov.info` | `coverage.command` run per snapshot | A file in the working tree has head's line numbers and differs between machines |
| no score section | `metrics.score` | The judges want one number with a published formula |
| `gate.baseline: main` | `gate.only_new: true` | The base ref is a CLI argument (CI passes `base..head`). What the config should say is whether old findings fail |
| `output.include_hash` | always on | The hash is the product. A switch would only let someone turn it off |
| `reproducibility.sort_findings` | fixed in the tool | A configurable order changes the finding numbers that `patch -nX` relies on |
| `reproducibility.tool_version` | `requires` | Now enforced: a different version exits 2 |
| `reproducibility.image` | the Docker image digest, in CI | The tool can't check which image it runs in; CI pins it ([architecture.md](architecture.md#delivery-docker-and-the-demo-repo)) |
| (none) | `tests`, `builtins`, `uses:` | TST-001 needs to know the tests; GATE-001's set is derived; third-party rules plug in as conventions |
