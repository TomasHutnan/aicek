# aicek rules: reference

Full spec: `knowledge-base/config-format.md` and `knowledge-base/rules.md` in the aicek repo. This file is the short version an agent needs.

## Which config is used
Always the one at head (the commit being checked), never the working tree. In diff mode the base config is read too, for `GATE-001`. `aicek config --from <rev>` reads a revision. `requires: aicek <x.y.z>` must equal the installed version, otherwise exit 2.

## policies.<name>
| Field | Meaning |
| :--- | :--- |
| `file`, `symbol` | Where the decision lives; `symbol` defaults to the key. The body must be one `return` expression whose `&&`/`\|\|`/`??` are its only branches, else the policy goes to `notChecked` |
| `used_by` | Map `label: file#symbol` (order = table columns) or a list of refs (`#` may use `*`; the label is the symbol name). Must not be empty |
| `fields` | Optional: the decision fields; default the property reads on the policy parameter |
| `severity` | One severity for all checks of the policy, or a map `{DUP-001: blocker}` |
| `hint` | Optional text shown as evidence and given to `patch`; never used as the fix |
| `experiment.requirement` | Boolean expression with `$subject`, the simulated next requirement |
| `experiment.tests` | Test file (`*.req.ts`), one top-level `describe` per `used_by` label, must fail on current code |
| `experiment.regression` | Optional command run once at confirmation, binaries from `node_modules/.bin`, no `npx` |

Checks a policy switches on: CHG-002 (handler does not delegate, blocker), DUP-001 (copy outside every handler, high), DUP-002 (drifted copy, blocker, with counterexample and a witness test), CHG-003 (experiment reaches fewer entry points than expected, blocker). Delegation may be transitive, at most 3 resolved calls, helpers inside `source`.

## conventions.<key>
`uses: ast-grep | dependency-cruiser`, `rule: <file>`, `severity` (required). The key is the rule id shown in findings. The rule file must be a regular file inside the repo (a symlink leaving it is refused). Failure to run it is `notChecked`, not an error; an analyser that cannot start is exit 2.

ast-grep rule file:
```yaml
id: no-raw-sql
language: typescript
severity: warning        # ignored: aicek.yml decides
message: "Use the repository layer"
rule:
  pattern: db.query($$$)
files: ["src/**/*.ts"]
ignores: ["src/repo/**"]
```
dependency-cruiser config:
```js
module.exports = {
  forbidden: [{ name: "domain-not-to-entry-points", severity: "error",
    from: { path: "^src/orders/" }, to: { path: "^src/(portal|api|batch)\\.ts$" } }],
  options: { tsPreCompilationDeps: true, doNotFollow: { path: "node_modules" } },
};
```

## metrics, builtins, gate
- `metrics.coverage: {command, lcov}` run in each snapshot; without it coverage is not measured. `crap.max` is a per-function limit (CHG-005). `score.formula: crap_dup_sites` (sum of CRAP x (1 + dup) x sites); `max_increase` makes the score a gate condition.
- `builtins`: `test_tampering` (TST-001) and `gate_integrity` (GATE-001) take a severity or `false`; `empty_tests` (TST-006, medium) and `diff_coverage` (TST-005, low) likewise; `protected: [globs]` extends the protected set (which also always contains `aicek.yml` and every file it references).
- `gate: {fail_on: blocker|high, only_new: true}`: in diff mode only findings new at head count and are listed.

## output and ci
`output: {dir, formats: [text, json, sarif, md], terminal, markdown, sarif.min_severity, witness}` only changes rendering, never the verdict. `ci: {pr_comment: always|on-failure|never, sarif_upload, annotations}` is read by the workflow with `aicek config --github-output`. These keys are protected by GATE-001 as well, because they decide what reviewers see.

## GATE-001 and approval
A change to `aicek.yml`, any file it references, or `builtins.protected` is a blocker until approved with `--approve <config hash>` or `--approve-head`; CI passes `--approve-head` only when the PR carries the `aicek-approved` label. Approved findings stay in the report as `info` for the audit trail. A PR cannot switch GATE-001 off: the base config decides. You never apply the label.

## reconfig details
- `aicek reconfig [at <commit>]` mines proposals (policies from equivalent conditions in several functions, layers from one-way imports, naming conventions) into `.aicek/reconfig/`. `aicek.yml` changes only with `--accept` or `--dismiss`.
- Ids: `policy:<name>`, `convention:<key>`, `experiment:<policy>`, `near-miss:<hex>` (dismiss only).
- Exit 1: a draft was rejected or an id is unknown (nothing is accepted then). Exit 2: `--dismiss` without `--reason`, or the same id in `--accept` and `--dismiss`.
- `--draft` and `--draft-experiment` call the LLM (env `LLM_API_KEY`, `LLM_BASE_URL`, model `LLM_MODEL_FAST`). Output is validated: the policy and `used_by` refs must exist, rule files must run, experiment tests must fail on the unmodified code and pass once the requirement is injected.
