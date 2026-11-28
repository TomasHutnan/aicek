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
    used_by:                          # label → handler; labels become the table columns
      portal: src/portal.ts#portalDispatch
      api:    src/api.ts#apiDispatch
      batch:  src/batch.ts#batchDispatch
    max_sites: 1                      # more decision sites than this → CHG-001
    severity: blocker
    fix: "return canDispatch(order)"  # shown in findings, given to `patch`

    experiment:                       # optional; confirms the static finding by running tests
      requirement: "$subject.shippingLabel != null"
      tests: tests/requirements/label.req.ts   # one top-level describe() per used_by label
      regression: "npx vitest run"

  canRefund:
    file: src/payments/policy.ts
    used_by: ["src/payments/**/*.ts#*Refund"]  # a glob; labels are the symbol names
    max_sites: 1
    severity: blocker

# 2. CONVENTIONS: structural rules. where = what it applies to,
#    must = what has to hold, except = exclusions.
conventions:
  controllers-no-repository:
    where:  { class: { decorated: Controller } }
    must:   { methods: { notCalls: { matches: "Repository\\." } } }
    severity: blocker
    message: "Controllers go through a service, not a repository"

  service-methods-naming:
    where:  { class: { decorated: Service } }
    must:   { methods: { name: { endsWith: Service } } }
    except: { methods: { visibility: private } }
    severity: low

  no-raw-sql:                         # escape hatch: a third-party rule file
    uses: ast-grep
    rule: rules/no-raw-sql.yml
    severity: high

  layers:
    uses: dependency-cruiser
    rule: .dependency-cruiser.cjs
    severity: blocker

# 3. METRICS: the score, plus optional per-function limits.
metrics:
  coverage:
    file: coverage/lcov.info          # missing → 0 % and an INFO finding
  crap:
    max: 30                           # per changed function → CHG-005
    severity: medium
  score:
    formula: crap_dup_sites           # Σ CRAP × (1 + dup) × sites, see score.md
    max_increase: null                # a number makes the score a gate condition too

# 4. BUILT-IN CHECKS: on unless switched off.
builtins:
  test_tampering: blocker             # TST-001
  gate_integrity: blocker             # GATE-001
  protected: ["Dockerfile", ".github/workflows/**"]   # added to the derived set

# 5. GATE: how findings become PASS / FAIL.
gate:
  fail_on: blocker                    # this severity or higher fails
  only_new: true                      # in diff mode, findings already present at base don't fail

# 6. OUTPUT
output:
  formats: [text, json, sarif]
  dir: .aicek/
```

## Field reference

### Top level
| Field | Required | Meaning |
| :--- | :--- | :--- |
| `version` | yes | Format version. The tool rejects versions it doesn't know |
| `requires` | yes | Exact aicek version. A mismatch is a config error (exit 2), so "same tool version" is enforced, not hoped for |
| `language` | yes | Extractor. Only `typescript` in the PoC |
| `source` / `tests` / `exclude` | yes / yes / no | Globs, relative to the repo root. `tests` is separate because TST-001 and the experiment need to know what a test is |

### `policies.<name>`
Each policy is a business decision with one home. One entry switches on four checks (codes in [rules.md](rules.md)):
CHG-002 (each handler delegates), DUP-001 (no inline copy anywhere in `source`), CHG-001 (site count) and, with `experiment`, CHG-003.

| Field | Meaning |
| :--- | :--- |
| `file`, `symbol` | Where the decision lives. `symbol` defaults to the key |
| `used_by` | Handlers that must delegate. A map `label: file#symbol`, or a list of refs where the label is the symbol name. `#` patterns may use `*` |
| `fields` | Optional. The fields that make up the decision. Default: the property reads on the policy's parameter (`order.ready`, `order.hold`). A condition that reads these fields outside the policy is a **decision site** |
| `max_sites` | Allowed decision sites. The policy itself counts as one |
| `severity`, `fix` | For all findings from this policy |
| `experiment.requirement` | The simulated next requirement, as a boolean expression. `$subject` is bound at each site to the expression the decision reads from (`order`, `o`, `job.order`) |
| `experiment.tests` | Tests for the new requirement: accept with a label, reject without, one top-level `describe` per `used_by` label. **They fail on current code by design,** so they must not match the normal test glob (hence `.req.ts`) |
| `experiment.regression` | Command for existing behaviour. Must pass before and after the injection |

**DUP-001 scope is the whole of `source`, not just `used_by`.** A new fourth entry point that copies the condition is the most likely AI mistake, and it isn't in any list yet.

### `conventions.<name>`
The key is the rule ID shown in findings. Either the built-in vocabulary (`where` / `must` / `except`) or `uses:` with a third-party rule file.

Built-in vocabulary for the PoC, kept small on purpose:
- **Selectors:** `class`, `function`, `methods`, `file`.
- **Predicates:** `decorated`, `inFolder`, `name: { endsWith | startsWith | matches | in }`, `calls` / `notCalls`, `imports` / `notImports`, `visibility`, `exported`.
- Anything else goes through `uses: ast-grep` or `uses: dependency-cruiser`. An unknown predicate is a config error, never a silent pass.

### `metrics`
- `coverage.file` is LCOV, since every language's coverage tool can write it. Function coverage is computed from the line hits inside each function's span. The report records the file's hash.
- `crap.max` is a per-function limit (CHG-005). `score` defines the single reported number; see [score.md](score.md).

### `builtins`
- TST-001 needs no settings beyond `tests`.
- GATE-001's protected set is **derived**, so nobody has to keep a list up to date: `aicek.yml`, every file it references (experiment tests, ast-grep rules, the dependency-cruiser config), plus `builtins.protected`.
- **How a reviewed change passes:** `verify --approve <hash>` (CI sets it when the PR has the review label) where `<hash>` is the new config hash. The approval is an input, so the result stays deterministic.

### `gate`
- `fail_on`: `blocker` (default) or `high`. Severities are `blocker > high > medium > low`, plus `info` for tool notes. The same four levels as the `patch -B/-H/-M/-L` flags.
- `only_new`: compares fingerprints with the base snapshot, which diff mode extracts anyway. No baseline file is needed for PRs. A committed `.aicek/baseline.json` for `verify at` is a later option.

## Changes from the draft (riskcheck.yml), and why
| Draft | Now | Why |
| :--- | :--- | :--- |
| `riskcheck.yml` | `aicek.yml` | The team chose the name `aicek` |
| `severity: error / warning` | `blocker / high / medium / low` | Matches the judges' "blockers" and the `patch` flags. `error` would be `blocker`, `warning` would be `medium` |
| `used_by:` list | map `label: ref` (list still allowed) | The owner's table needs column names (Portal, API, Batch) |
| `experiment.tests: label.spec.ts` | `label.req.ts`, one `describe` per label | These tests fail on current code. A `.spec.ts` name would make `npm test` red. The `describe` names map results to table columns |
| `metrics.crap.scope: changed` | dropped | Scope comes from the CLI (`verify a..b` vs. `verify at`), not the config |
| no score section | `metrics.score` | The judges want one number with a published formula |
| `gate.baseline: main` | `gate.only_new: true` | The base ref is a CLI argument (CI passes `base..head`). What the config should say is whether old findings fail |
| `output.include_hash` | always on | The hash is the product. A switch would only let someone turn it off |
| `reproducibility.sort_findings` | fixed in the tool | A configurable order changes the finding numbers that `patch -nX` relies on |
| `reproducibility.tool_version` | `requires` | Now enforced: a different version exits 2 |
| `reproducibility.image` | moved to the Dockerfile / CI | The tool can't check which image it runs in; CI pins it by digest |
| (none) | `tests`, `builtins`, `uses:` | TST-001 needs to know the tests; GATE-001's set is derived; third-party rules plug in as conventions |

## Open points
- Allow per-check severity inside a policy (e.g. DUP-001 `high`, CHG-002 `blocker`)? One severity per policy is enough for the PoC.
- Is a transitive call enough for delegation (handler → helper → `canDispatch`)? Proposal: yes, up to 3 hops inside `source`, with the path shown as evidence.
- The decorator-based conventions don't fit the demo app (plain functions). Either the demo gets a small controller/service layer, or the demo conventions use `function` selectors.
- Should coverage be produced by the tool (run a configured command per snapshot) or only read? Reading is simpler; base → head scores then need coverage for both, which CI can produce.
