# CLI: `aicek`

`aicek` is the Docker image's entrypoint (`aicek/bin/aicek` in this repo), so the demo, local runs and CI run the same command.
Global flags: `--config <path>` (default `aicek.yml`), `--json`, `--color` / `--no-color` (override `output.terminal.color`; without either, the config decides, default `auto`).
Every output is configurable in `aicek.yml` (`output:` and `ci:`, [config-format.md](config-format.md#output)); flags win over the config, the config over the defaults.

## Commands
| Command | Deterministic | What it does |
| :--- | :--- | :--- |
| `aicek verify <from>..<to>` | Yes | Checks a **diff** (e.g. `main..HEAD`): changed files plus their importers. Score shown as base → head |
| `aicek verify at <commit>` | Yes | Checks the **whole codebase at a commit** |
| `aicek verify` | Yes | Checks the **current working tree**, fully |
| `aicek probe --site <file:line>` | Yes | Replays one experiment injection and reruns its tests ([probe.md](probe.md)) |
| `aicek config [--json] [--github-output] [--from <rev>]` | Yes | Prints the resolved config (defaults applied); see [below](#aicek-config) |
| `aicek perturb <from>..<to> --runs 10` | Yes | Reproducibility demo: reruns verify 10× plus reformatted, rebased, file-reordered and local-rename variants. One line per run with two hashes: the **report hash** (must match across the 10 exact reruns) and the **decision hash** (must match on every line, variants included). See [determinism.md](determinism.md#two-hashes) |

**`perturb` behaviour (implemented in `aicek/src/perturb/`).** Resolves `<from>..<to>` to the merge base and head in the user's repo (read only). Each variant is its own throw-away git repo in the OS temp dir, built from `git archive` of the merge base and head with a transform applied to both sides to the TS files the range touches (`pt-base`, then `pt-head` on top; `node_modules` linked afterwards, never committed). Every run is a fresh child process `node cli.js --json verify pt-base..pt-head`, and the report hash is the sha256 of its stdout (the bytes of `report.json`). Order: `--runs N` rows `exact rerun` (identical repo), then one row each: `reformatted` (ts-morph `formatText`, 4-space indent, braces on their own line: lines shift), `rebased onto a newer base` (an unrelated file added to both sides, later commit date: new SHAs), `files and functions reordered` (unrelated non-code files that sort first in every top-level directory, plus reversed top-level function declarations in the changed files), `local variables renamed` (every parameter and local variable inside a function gets a fresh name `<name>_r`, `_r2`, … that no identifier in the file uses; constructor parameter properties are skipped). The last column is ✓/✗ against run 1: exact rows must match report and decision hash, variant rows the decision hash (report hash may differ). Prints the table, writes `.aicek/perturb.json` (canonical: `command`, `runs[{run, variant, verdict, score, reportHash, decisionHash, inputHead, effective}]`, `exactReportsMatch`, `allDecisionsMatch`, `variantsEffective`; full hashes, `inputHead` = the variant's head SHA, to show the inputs differ). `--json` prints the same JSON. Exit 0 when `exactReportsMatch && allDecisionsMatch && variantsEffective`, 1 when not, 2 on error. Runtime on the demo: about 50 s for `--runs 3`, about 12 s per run (the CHG-003 probe dominates). Needs the built CLI (`dist/cli.js`).
| `aicek patch [selection]` | No (the agents) | Agents fix findings, then `verify` reruns on the result |
| `aicek reconfig` | Proposal step yes | `aicek reconfig [at <commit>] [--draft "<prose>"] [--draft-experiment <policy> "<next requirement>"] [--accept <id>... \| --accept-all]`: mines proposals into `.aicek/reconfig/` (`proposals.json`, `proposed-aicek.yml`, `rules/`); `--accept` writes chosen ones into `aicek.yml`; `--draft` uses the LLM, validated deterministically; `--draft-experiment` drafts a policy's `experiment` (requirement + `.req.ts` tests, checked by running them: fail on head, pass once the requirement is injected). Exit 1 on a rejected draft or unknown id ([reconfig.md](reconfig.md)) |

### `verify` flags
- `--verify`: run twice in-process and compare report hashes; a mismatch is exit 2.
- `--fail-on high`: overrides `gate.fail_on`.
- `--approve <hash>`: approves a config change for GATE-001 (CI sets it when the PR has the review label).
- `--approve-head`: the same, for the head config's hash. CI passes it only when the PR has the `aicek-approved` label.
- `--no-tests`: do not run the repo's tests: coverage is not measured (cov = 100 % in CRAP, no COV-001) and the probe is skipped like `--no-probe`, with notChecked reason `CHG-003 skipped (--no-tests)`. `perturb` accepts and forwards it. The terminal header then reads `score 36  (base 0, +36) · coverage not measured`.
- `--no-probe`: skips CHG-003 for a fast static-only run; each skipped experiment is listed in `notChecked`.
- `--format text,sarif,md`: overrides `output.formats` (`text` = terminal view, `sarif` = `.aicek/report.sarif`, `md` = `.aicek/report.md`; `report.json` is always written; `html` is not implemented yet). `--json` prints `report.json`'s exact bytes to stdout instead of the terminal view. `--format md` **without** `text` prints the Markdown to stdout (the terminal view is not printed); with `text` the terminal view is printed and `report.md` is only written.
- `--annotations` / `--no-annotations`: print GitHub workflow commands (`::error`, `::warning`) for blocker, high (errors) and medium (warnings) findings; overrides `ci.annotations` (default off). Positions are the findings' AST file and line. Every value is escaped per GitHub's rules (`%` `\r` `\n` in data; also `:` and `,` in properties), because repo text is untrusted. They go to stdout after the terminal view, or to stderr with `--json` so the JSON stays clean.
- Errors (config, git, tool) print one line `aicek: …` to stderr and exit 2. `--verify` prints the shared report hash to stderr; on a mismatch it writes nothing and exits 2.

### `aicek config`
Prints the config as the tool sees it: schema defaults applied, keys sorted, no network, no clock, no checks run. YAML by default, JSON with `--json`. Exit 2 when the config is invalid.
- `--from <rev>`: read `aicek.yml` from that git revision instead of the working tree (validated against the version the file itself requires, so an older base still parses). A revision with no config falls back to the working tree. The demo workflow uses this to take `ci.*` from the base branch, so a PR cannot turn off its own comment.
- `--github-output`: appends `key=value` lines to the file named by `$GITHUB_OUTPUT` (exit 2 when unset): `pr_comment`, `sarif_upload`, `annotations`, `formats` (comma list, as configured) and `verify_formats` (`formats` plus `md` when `pr_comment` is not `never`, plus `sarif` when `sarif_upload` is true). Values come from enums and booleans, so they cannot inject lines. A workflow branches on them with `steps.<id>.outputs.*`.

### Exit codes
`0` PASS · `1` FAIL (a blocker, or the score limit exceeded) · `2` tool or config error.

## `patch`
**Selection:**
- `-a` / `--all`: the default, every finding.
- `-B` / `--blocker`, `-H` / `--high`, `-M` / `--medium`, `-L` / `--low`: a threshold, that level or higher. `-B` = blockers only; `-L` = everything. If several are given, the lowest threshold wins. Upper case keeps `-h` free for `--help`.
- `-nX`: finding number X from the last `verify`. Findings are sorted (severity → file → line → rule), so numbers repeat between runs; each also shows its fingerprint, which never changes.
  **`patch` refuses `-nX` if the code changed since the last `verify`** (tree hash in the report) and asks for a rerun.
- `--max-iter N`: repeat fix → verify up to N times until the selected findings are gone. **Default: one pass.**
- `--agent none|claude|opencode`: who fixes findings **without** `edits`. Default: `none` when every selected finding has edits, else `claude`. `none` = deterministic edits only.
- `--dry-run`: print the tasks and the edits that would be applied; changes nothing, writes no log.

**Behaviour:**
- **Deterministic first.** A finding with `edits` is fixed without any LLM: its edits (identical ones deduplicated, applied bottom-up per file) are written and committed. Only findings without `edits` become agent tasks.
- **Safety:** works on the current branch only, refuses a dirty working tree and never pushes. It refuses a stale report (tree hash of `HEAD` ≠ `report.input.treeHash`) for `-nX` and whenever edits are involved, since edit positions would be wrong.
- `GATE-001` / `TST-001` findings are skipped (they need an owner decision).
- Each finding becomes a task: rule, location, evidence, generated fix (`fix`, `edits`) and the owner's `hint`, the files the agent must not touch, and (stretch) the matching excerpt from the reference package.
- **One commit per fix**: `aicek patch: fix #N <rule> <file:line> (fp <8 hex>)`, so each can be reviewed or reverted. Two findings in one file get cumulative commits (the shared import is added once).
- **After each pass `verify` reruns in-process** (same mode; diff mode against the report's merge base, head = `HEAD`). `--max-iter N` repeats until the selected fingerprints are gone or a pass commits nothing. Exit code: the final verdict (0 PASS, 1 FAIL).
- **Output:** `.aicek/patch-log.json` (canonical JSON, no timestamps): per iteration and finding its fingerprint, method (`edits`, `claude`, `opencode`), commit sha or rejected/skipped reason, and the verdict, score and remaining fingerprints after the rerun.
- **The agent may not edit the config or weaken tests.** The task lists the protected set (GATE-001's files plus the test globs); if the agent touches one, everything it changed is reverted and the fix is logged as rejected. GATE-001 and TST-001 would also block it on the rerun.
- Agents: Claude Code headless (`claude -p <task> --permission-mode acceptEdits`), or `opencode run --model perun/gpt-oss-120b` on the PERUN API (key from the environment: `set -a; . ./.env; set +a` before a local run) (see `.agents/skills/perun-inference/`). **Model IDs differ by client:** opencode wants `perun/gpt-oss-120b`; direct API calls (the openai SDK in `reconfig`) want the bare `gpt-oss-120b` and return 400 with the prefix.
- The same pattern as AlphaEvolve and GenProg: a non-deterministic generator, a deterministic evaluator.

## Workflow
1. The developer runs `verify` and fixes the issues by hand, or runs `patch`.
2. The developer reviews the commits and opens the PR when satisfied.
3. **CI reruns `./aicek verify base..head` and confirms**, uploads SARIF and comments on the PR. A PR that edits `aicek.yml` is held by GATE-001 until approved.

## Terminal output (target)
Patch B on the demo repo. Paths and numbers match [roadmap.md](roadmap.md#demo-setup) and [score.md](score.md); line numbers are the real ones from `demo/`.
```
aicek verify main..patch-b            aicek.yml@a3f9  aicek 0.1.0
FAIL   score 36  (base 0, +36)   2 blocker · 0 high · 0 medium · 0 low

#1 BLOCKER  CHG-002 canDispatch  src/api.ts:5 (apiDispatch)             fp 7c1e…
   handler does not use the shared canDispatch
   why:  inline `!o.ready || o.hold` ≡ ¬canDispatch (src/orders/policy.ts:3)
   cost: rule has 3 edit sites; probe after 1 edit: Portal PASS, API FAIL, Batch FAIL
   fix:  if (!canDispatch(o)) return reject(o);
#2 BLOCKER  CHG-002 canDispatch  src/batch.ts:5 (batchDispatch)   … same rule   fp 41ad…

Probe canDispatch (one edit at src/orders/policy.ts:3)
           Portal  API   Batch  sites needed
           PASS    FAIL  FAIL   3
   api  rejects a ready order without a label → expected rejected, got dispatched   tests/requirements/label.req.ts

score = Σ CRAP(m) × (1 + dup(m)) × sites(m)   (aicek.yml → metrics.score)
next:  ./aicek patch -B      or   ./aicek patch -n1
report:   .aicek/report.json  sha256 9c2e…
decision: 51f0…
```

## Output files
- `.aicek/report.json`: canonical JSON (sorted keys, relative paths, no timestamps). The source for everything else; `patch` reads it.
- `.aicek/report.sarif`: for VS Code and GitHub code scanning; `output.sarif.min_severity` leaves lower findings out.
- `.aicek/witness/<fp12>.test.ts`: one vitest file per confirmed DUP-002 counterexample (`fp12` = first 12 hex characters of the finding's fingerprint, lengthened for all witnesses of a run when two share that prefix). Imports are relative to that location, so `npx vitest run .aicek/witness/<fp12>.test.ts` reproduces the failure. The directory is replaced on every `verify`, and not written at all with `output.witness: false` (the witness still runs and the finding still says it was confirmed); it is empty or absent when nothing was confirmed or with `--no-tests`.
- `.aicek/report.md`: format `md`, the PR comment body, rendered purely from the report (no clock, byte-identical per report; `aicek/src/report/markdown.ts`). GitHub-flavoured, in this order: a hidden first line `<!-- aicek-report -->` (the sticky-comment marker); headline `✅ PASS` / `❌ FAIL`; score line (base → head, delta, formula, first 12 hex of the decision hash); finding counts; findings table `# | Severity | Rule | Location (file:line, a code span, never a link) | Message`, in report order and capped at `output.markdown.max_findings` (50) rows (`+N more in report.json`); one `<details>` evidence block per blocker (first `max_evidence_blocks`, 10), holding the evidence lines and the fix in a code fence; the owner's table per probe (policy, one-edit result PASS/FAIL per entry point, edit sites) plus a `<details>` with the failing requirements; `notChecked` as a `<details>` list (or `Not checked: 0`); `Coverage measured` or `not measured`; a footer with the aicek version, config path@hash and the rerun command (`aicek verify <base>..<head>`). Report text is escaped (`\ | \` * _ [ ] ~ #`; `<`, `>`, `&` as entities) or put in code spans/fences, so it never becomes raw HTML. Without tests there is no probe, hence no owner's table.
- **Sticky PR comment:** the demo workflow first runs `aicek config --from origin/<base> --github-output`, then `aicek verify --format "$verify_formats" [--annotations]`, with the SARIF upload, the `report.md` artifact and the comment obeying `ci.sarif_upload` and `ci.pr_comment` (`on-failure` = only when verify exited 1; the gate job passes the decision to the comment job as job outputs, the comment job never runs aicek). Then a separate `comment` job (`if: always()`, same-repo PRs only, `permissions: {}`, no PR code runs in it; it receives `report.md` as an artifact) gets a short-lived token from the **ai-cek GitHub App** (`actions/create-github-app-token`, `permission-pull-requests: write`; repo variable `AICEK_APP_ID`, secret `AICEK_APP_PRIVATE_KEY`), finds the `ai-cek[bot]` comment containing `<!-- aicek-report -->` and edits it, else creates it. One comment per PR, updated on every push. The job's own `GITHUB_TOKEN` keeps only `contents: read` and `security-events: write`.
- `.aicek/report.html`: optional.
- `.aicek/patch-log.json`: what each `patch` iteration did.
