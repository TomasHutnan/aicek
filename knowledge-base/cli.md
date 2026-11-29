# CLI: `aicek`

`aicek` is the `bin` of the npm package `ai-cek` (`aicek/bin/aicek` in this repo) and is on PATH in the Docker image, so the demo, local runs and CI run the same command. Install: a devDependency from the GitHub release tarball (`npm i -D https://github.com/TomasHutnan/telit-4-ae/releases/download/v<version>/ai-cek-<version>.tgz`), `npx --package <that url> aicek …`, or the image ([architecture.md](architecture.md#delivery-docker-and-the-demo-repo)). Run `npm ci` in the analysed repo first, or coverage and the probe are missing.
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
| `aicek ui [<from>..<to> \| at <commit>]` (also `aicek` alone, or `aicek -i [verify …]`) | Yes (it runs `verify`; `p`/`y` run the deterministic part of `patch`) | Interactive terminal session: live progress, findings list, evidence, fix preview. TTY only; see [`ui`](#ui-interactive-mode) |
| `aicek patch [selection]` | No (the agents) | Agents fix findings, then `verify` reruns on the result |
| `aicek reconfig` | Proposal step yes | `aicek reconfig [at <commit>] [--draft "<prose>"] [--draft-experiment <policy> "<next requirement>"] [--accept <id>... \| --accept-all]`: mines proposals into `.aicek/reconfig/` (`proposals.json`, `proposed-aicek.yml`, `rules/`); `--accept` writes chosen ones into `aicek.yml`; `--draft` uses the LLM, validated deterministically; `--draft-experiment` drafts a policy's `experiment` (requirement + `.req.ts` tests, checked by running them: fail on head, pass once the requirement is injected). `--dismiss <id>... --reason "<text>"` records proposals / near-misses (`near-miss:<hex>`) as dismissed in `aicek.yml` (`reconfig.dismissed`) so later runs stop showing them; `--show-dismissed` lists them with their reasons. Exit 1 on a rejected draft or unknown id, 2 on `--dismiss` without `--reason` or with the same id in `--accept` ([reconfig.md](reconfig.md#dismissing)) |

| `aicek skills install [--dir <repo>] [--agents claude,codex,opencode] [--force]` / `aicek skills list` | Yes (file copy only) | Installs the agent skills ([below](#skills)) / lists them |

### `verify` flags
- `--verify`: run twice in-process and compare report hashes; a mismatch is exit 2.
- `--fail-on high`: overrides `gate.fail_on`.
- `--approve <hash>`: approves a config change for GATE-001 (CI sets it when the PR has the review label).
- `--approve-head`: the same, for the head config's hash. CI passes it only in the run triggered by a human adding the `aicek-approved` label, for that event's head commit; every other run is unapproved, and the `reset-approval` job removes the label after new commits, a reopen or a base change, so an approval covers exactly the head a human reviewed.
- `--no-tests`: do not run the repo's tests: coverage is not measured (cov = 100 % in CRAP, no COV-001) and the probe is skipped like `--no-probe`, with notChecked reason `CHG-003 skipped (--no-tests)`. `perturb` accepts and forwards it. The terminal header then adds `coverage not measured` (plain: `coverage=not-measured`).
- `--pretty` / `--plain` (global): force the terminal mode ([Terminal output](#terminal-output)). `--max-findings <n>`: print only the first n findings (default: all).
- `--no-probe`: skips CHG-003 for a fast static-only run; each skipped experiment is listed in `notChecked`.
- `--format text,sarif,md`: overrides `output.formats` (`text` = terminal view, `sarif` = `.aicek/report.sarif`, `md` = `.aicek/report.md`; `report.json` is always written; `html` is not implemented yet). `--json` prints `report.json`'s exact bytes to stdout instead of the terminal view. `--format md` **without** `text` prints the Markdown to stdout (the terminal view is not printed); with `text` the terminal view is printed and `report.md` is only written.
- `--annotations` / `--no-annotations`: print GitHub workflow commands (`::error`, `::warning`) for blocker, high (errors) and medium (warnings) findings; overrides `ci.annotations` (default off). Positions are the findings' AST file and line. Every value is escaped per GitHub's rules (`%` `\r` `\n` in data; also `:` and `,` in properties), because repo text is untrusted. They go to stdout after the terminal view, or to stderr with `--json` so the JSON stays clean.
- Errors (config, git, tool) print one line `aicek: …` to stderr and exit 2. `--verify` prints the shared report hash to stderr; on a mismatch it writes nothing and exits 2.

### `aicek config`
Prints the config as the tool sees it: schema defaults applied, keys sorted, no network, no clock, no checks run. YAML by default, JSON with `--json`. Exit 2 when the config is invalid.
- `--from <rev>`: read `aicek.yml` from that git revision instead of the working tree (validated against the version the file itself requires, so an older base still parses). A revision with no config falls back to the working tree. The demo workflow uses this to take `ci.*` from the base branch, so a PR cannot turn off its own comment.
- `--github-output`: appends `key=value` lines to the file named by `$GITHUB_OUTPUT` (exit 2 when unset): `pr_comment`, `sarif_upload`, `annotations`, `formats` (comma list, as configured) and `verify_formats` (`formats` plus `md` when `pr_comment` is not `never`, plus `sarif` when `sarif_upload` is true). Values come from enums and booleans, so they cannot inject lines. A workflow branches on them with `steps.<id>.outputs.*`.

### Exit codes
`0` PASS · `1` FAIL (a blocker, or the score limit exceeded) · `2` tool or config error · `130` (`ui` only) cancelled by the user while verify was running.

## `ui` (interactive mode)
A session for people, built on the same view model as the terminal output ([Terminal output](#terminal-output)): `report` → `buildViewModel` → `Span[]` lines → Ink components that only paint them. No second formatter, same theme and glyph tables, same `file:line` and fingerprints as `verify`.

**Entry.** `aicek ui [<from>..<to> | at <commit>]` (no target: the working tree), `aicek` with no arguments when stdin and stdout are TTYs, and the global `-i` / `--interactive` (`aicek -i`, `aicek -i verify main..HEAD`). It **never starts without a TTY**: `aicek ui` in a pipe or CI prints `aicek: ui needs an interactive terminal …` to stderr and exits 2; bare `aicek` in a pipe prints usage as before. `ui` accepts `--no-probe` and `--no-tests` like `verify`. NO_COLOR, TERM=dumb and `--no-color` switch colour off (the layout, pointer `›` and `[active tab]` brackets carry the meaning without it).

**Not part of the gate.** `verify`, `patch`, `perturb`, CI and the Docker `aicek verify` never load React or Ink: `cli.ts` reaches `src/tui/` only through `await import()` (dependency-cruiser rules `verify-path-no-tui`, `tui-lazy-import-only`, `tui-no-llm-modules`). `src/tui/` gets verify, preview and apply as injected callbacks and imports neither the engine nor `patch/`.

**Screens.**
1. *Progress* while verify runs: the logo and version (see [Output style](#output-style)), then one row per engine stage. A running stage shows a spinner, a thin bar with `i/n` when the loop knows its total, and the current detail cut to the width (keeping the end of a path, path tokens styled like everywhere else): `facts  ━━━━──── 12/40 head src/api.ts`. A finished stage shows `✓` and its count (`facts  412 files`). The events are the engine's ([Progress events](architecture.md#progress-events-interactive-mode-only)); coverage shows the test command and elapsed seconds only (the repo's test output is not streamed). Elapsed seconds are UI-side. Repaints are throttled to 20 a second in the TUI; the engine emits every loop point. Repo-derived detail text goes through the sanitiser. `Esc`, `q` or `Ctrl-C` cancels (a second press leaves at once). Exit code **130**.
2. *Session*: header (verdict badge, score, counts, range, config hash, version as in the pretty header), a tab line, the panel, a status line and key hints. The panel is windowed to the terminal height and re-laid out on resize (width = min(columns, 100), lines wrapped by `wrapSpans`).
   Panels: **Findings** (one severity-coloured row per finding; Enter expands msg / why / input / proof / cost / fix, the same rows as the pretty view), **Probe** (the owner's table), **Not checked**, **Score** (score, base, delta, counts, formula, report hash, next commands), **Rules** (see below).

**Rules panel (`aicek reconfig` inside the session).** `R` (from any panel) or Enter on an empty Rules panel mines proposals from the working tree (or `at <commit>`), with progress (`mining ━━━ 3/9 head src/a.ts`). Mining is deterministic and LLM-free and writes only `.aicek/reconfig/`. The list: proposals (id, confidence, `support/opportunities`, summary), near-misses with their `near-miss:<hex>` ids, rejected drafts, dismissed ids and stale dismissals ([reconfig.md](reconfig.md)). Enter expands the evidence (`file:line note`) and the config entry. Actions on the selected item, each a thin call to the same `reconfig()` as the command, injected from `cli.ts` (the TUI imports no reconfig code):
- `a` accept: asks `y/n` first (`n` / Esc cancel), writes `aicek.yml` and the rule files like `reconfig --accept`, then says `accepted <id> into aicek.yml; GATE-001 will hold this change until a human approves it`. Only proposals can be accepted.
- `d` dismiss: a one-line input for the required reason (empty Enter is refused, Esc cancels), then writes `reconfig.dismissed` like `--dismiss --reason`. Works for proposals and near-misses; an already dismissed id says so.
- `D` draft from prose: a one-line input, then `reconfig --draft` (**LLM, network call**, labelled as such; never on the verify path). Only when `LLM_API_KEY` is set; otherwise the key shows the hint how to enable it.
After accept, dismiss or draft the list is mined again. While reconfig runs the session ignores other keys.

**Keys.**
| Key | Action |
| :--- | :--- |
| `↑` `↓` / `k` `j` | move the selection |
| `Enter` / `→` / `l`; `←` / `h` | expand (Enter toggles) / collapse the selected finding |
| `Tab`, `Shift-Tab`, `1`–`5` | switch panel (Findings, Probe, Not checked, Score, Rules) |
| `R` | Rules: mine proposals (switches to the panel) |
| `a` / `d` / `D` (on Rules) | accept (y/n) / dismiss (reason) / draft from prose (LLM) the selected item |
| `p` | preview the deterministic fix of the selected finding as a diff (computed from its `edits`, nothing is written). A finding without `edits`, a GATE/TST finding, a protected file or a stale position shows the reason instead |
| `y` / `n` (in a preview) | `y`: apply, commit and verify again (`patch -n<k> --agent none`, same safety rules: clean tree, current branch, protected files). `n` / `Esc`: cancel. **Nothing is applied without `y`**; no other key applies |
| `o` | open `file:line` in `$VISUAL` / `$EDITOR` (`+line file`; `code`/`codium`/`cursor`: `--goto file:line`). Without an editor the status line shows the path |
| `r` | rerun verify (progress screen again) |
| `c` | queue the finding's plain-mode block (as `verify --plain` prints it); queued blocks are printed to stdout after the UI has closed, for copy and paste |
| `?` | help |
| `q` / `Ctrl-C` | quit with the verdict's exit code (0 PASS, 1 FAIL) |

**Determinism.** The UI observes the engine, it does not change it. `VerifyOptions.onProgress` and `VerifyOptions.signal` carry stage events and cancellation only; no stage reads them back, so the same input gives a byte-identical `report.json` with and without the UI (tested). Progress events carry no timings.

**Cancellation.** The signal is checked at every stage boundary and, through an `AsyncLocalStorage` scope in `util/exec.ts`, every child process started by the run (git, coverage, the repo's tests for the probe and witnesses, analysers) is killed with SIGTERM then SIGKILL after 2 s. Temp copies (coverage, probe, witness workspaces) are removed by their own `finally` blocks; a half-built snapshot is renamed into place only when complete, as before. A cancelled run writes nothing. **Limit:** the kill reaches the child aicek started; a grandchild that ignores its parent's death (a test runner's worker that traps SIGTERM) can outlive it briefly. `apply` (`y`) cannot be cancelled once started: it commits, then re-verifies, and `Ctrl-C` only says to wait.

**Limits (v1).** Apply is the deterministic path only (`--agent none`); findings that need an agent print the `aicek patch -n<k> --agent claude` command to run; its status line is built from the structured `PatchView`, not from printed text. Panels other than Findings and Rules are read-only. Mining, accepting and drafting cannot be cancelled once started; `--draft-experiment` is not in the panel. A facts cache hit is not shown yet. No mouse, no search, no filtering.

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
- **Terminal output:** see [Output style](#output-style) (plain streams the stable `fixed` / `skip` / `reject` lines; pretty prints header, blocks, rerun verdict and `next`).
- **Output:** `.aicek/patch-log.json` (canonical JSON, no timestamps): per iteration and finding its fingerprint, method (`edits`, `claude`, `opencode`), commit sha or rejected/skipped reason, and the verdict, score and remaining fingerprints after the rerun.
- **The agent may not edit the config or weaken tests.** The task lists the protected set (GATE-001's files plus the test globs); if the agent touches one, everything it changed is reverted and the fix is logged as rejected. GATE-001 and TST-001 would also block it on the rerun.
- Agents: Claude Code headless (`claude -p <task> --permission-mode acceptEdits`), or `opencode run --model perun/gpt-oss-120b` on the PERUN API (key from the environment: `set -a; . ./.env; set +a` before a local run) (see `.agents/skills/perun-inference/`). **Model IDs differ by client:** opencode wants `perun/gpt-oss-120b`; direct API calls (the openai SDK in `reconfig`) want the bare `gpt-oss-120b` and return 400 with the prefix.
- The same pattern as AlphaEvolve and GenProg: a non-deterministic generator, a deterministic evaluator.

## `skills`
Three skills teach a coding agent to drive aicek instead of `patch --agent`; `patch --agent` stays the built-in option.

| Skill | Teaches |
| :--- | :--- |
| `aicek-feedback-loop` | Run `verify --plain`, read the output contract, fix the cause (delegate to the policy), rerun until PASS; what never to do (edit config, weaken tests, approve); report `notChecked` honestly |
| `aicek-rules` | Write `aicek.yml` (policies, conventions, builtins), `reconfig` proposals, validate on a failing and a passing branch; every config change waits for a human (GATE-001) |
| `aicek-ci` | The GitHub Actions layout (digest-pinned image, gate/comment jobs, `ci.*` from the base branch, SARIF, `aicek-approved` label), exit 2 troubleshooting |

**Source of truth:** `.agents/skills/aicek-*/` in this repo (`SKILL.md` + `reference.md`). `npm run build` copies them to `aicek/dist/bundled-skills` (`aicek/scripts/bundle-skills.mjs`); the Dockerfile copies `.agents/skills` to `/opt/.agents/skills` so the same script works in the image. From a checkout without a build, the command reads `.agents/skills` directly.

**`aicek skills install`:** copies each skill file to `<dir>/.agents/skills/<name>/` (`--dir` default: the current directory) and, per agent in `--agents` (default all), makes the relative symlink `<name> -> ../../.agents/skills/<name>`:
- `claude`: `.claude/skills/<name>` (Claude Code reads project skills there).
- `opencode`: `.opencode/skills/<name>` (the repo convention in AGENTS.md).
- `codex`: no link; it reads `.agents/skills` directly, so the command prints a note.
Not verified here: neither the Codex nor the OpenCode CLI is installed in the development environment, so their discovery paths come from their documentation as remembered, not from a run. Claude Code is the tested path.

Existing identical files and links are left (`same`); a different file, a wrong symlink or a real directory where a link belongs is a `conflict`: **nothing is written** and the exit code is 1. `--force` overwrites different files and replaces wrong links, never a real directory. Output is one line per file or link (`wrote`, `replaced`, `linked`, `same`, `conflict`, `note`), sorted, then a summary line; same input gives the same output. Exit 0 installed or already in place, 1 refused, 2 bad argument (unknown agent, no such directory). `src/skills/` is imported only (lazily) by `cli.ts` (dependency-cruiser rule `skills-cli-only`), so it is never on the verify path.

**Rot guard:** `aicek/test/skills/docs.test.ts` parses every `aicek ...` command and flag in the skills' markdown and checks it against `aicek <cmd> --help`.

## Workflow
1. The developer runs `verify` and fixes the issues by hand, or runs `patch`.
2. The developer reviews the commits and opens the PR when satisfied.
3. **CI reruns `./aicek verify base..head` and confirms**, uploads SARIF and comments on the PR. A PR that edits `aicek.yml` is held by GATE-001 until approved.

## Output style
One style for everything a person reads from the terminal. Every command builds `Span[]` lines (verify through its view model, the others through a small per-command builder next to the command: `patch/render.ts`, `reconfig/render.ts`, `perturb/index.ts`, `ui/commands.ts`) and paints them with the same theme (`ui/theme.ts`), glyph table (`ui/glyphs.ts`), sanitiser (`ui/sanitize.ts`) and mode selection (`ui/mode.ts`, via `resolveTerm` in `ui/doc.ts`). `--pretty` / `--plain` / `--no-color` and `NO_COLOR` / `TERM=dumb` behave the same everywhere ([Modes](#modes)).

| Element | Pretty | Plain |
| :--- | :--- | :--- |
| Verdict | badge ` PASS ` (black on green) / ` FAIL ` (black on red), bold, then `score N (delta from base)` and counts | `PASS` / `FAIL` word, `key=value` fields |
| Severity | blocker red bold, high red, medium yellow, low blue, info dim | upper-case word |
| Rule ID | bold | as is |
| Symbols, code, commands, commit shas | cyan | backticks only where the text could be mistaken for prose |
| `file:line` | one underlined token, nothing else inside it | one whitespace-delimited token |
| Labels, gutters, hashes, hints | dim | `label:` prefixes |
| OK / applied / fix | green | fixed in the prefix |
| Skipped / stale / dismissed | yellow | in the prefix |
| Failed / rejected | red | in the prefix |
| Blocks | head line (`✓ ×  !  ›` + `#n RULE file:line (symbol) · fp …`), then rows behind `│`, the last behind `└` | head line, then indented `label: text` rows or one prefixed line |
| Footer | dim `score` / `report` / `log` / `written` lines, bold `next` with cyan commands and dim explanations | `NEXT a \| b` (verify only) |
| Errors and notices | stderr, **one line**: `aicek: …` with the prefix red bold (notices: yellow warn, green ok) | `aicek: …` |

- **stdout** carries the result; **stderr** carries progress (pretty and TTY only), warnings and errors. Repo text (paths, symbols, messages, reasons, config values) goes through `sanitize()` in both modes, so it cannot inject escape codes or fake a line prefix. aicek's own text in plain mode is ASCII; the table of mappings is under [Rules for readers](#rules-for-readers-people-and-llms).
- **Plain output is a contract**: the prefixes below are matched by tests and by agents reading logs, so they change only together with the tests.
  - `verify`: `FAIL score=…`, `#n SEVERITY …`, `PROBE`, `NOT_CHECKED`, `SCORE`, `REPORT`, `NEXT`.
  - `patch`: streamed as each finding is done: `fixed   #n RULE file:line (fp …)  <sha7> (edits|claude|opencode)`, `skip    …: reason`, `reject  …: reason`, dry run `edits   …` plus `   file:l:c-l:c -> "replacement"` lines and `task    … -> agent` plus `   | prompt` lines, then `verify  PASS|FAIL  score N  K selected finding(s) remain` and `dry run: nothing changed`.
  - `reconfig`: `<id>  <support>/<n> (p %)`, indented summary and evidence, `not proposed: …  [id]`, `N dismissed (…)`, `stale dismissal: …`, `written: …`.
  - `perturb`: the table columns `run variant verdict score report decision vs run 1`, then the three `…: yes|NO` lines.
  - `probe --site`: `site  direction  injected`, the cell line, `  FAIL column: input (expected …, actual …)`. `config`: the YAML.
- **Pretty layouts.**
  - `patch`: a header (verdict badge, `score N (±d from M)`, `K applied · S skipped · R rejected`; a dry run shows ` DRY RUN ` and `K would be fixed`), one block per finding (`✓ #1 CHG-002 src/api.ts:5 (apiDispatch) · fp 235dabcd`, `│ commit 4caa379 aicek patch: fix #1 …`, `└ skipped needs an owner decision`), in a dry run the unified diff of each file (`+` green, `-` red, `@@` dim, indentation kept, never re-wrapped), then `rerun   PASS  score 4 · 0 of 4 selected findings remain`, `log`, and `next` (`git log -p -nK`, `aicek verify`, or the command that applies a dry run). Pretty output is rendered once the run is over (agent tasks announce themselves on stderr meanwhile); plain streams.
  - `reconfig`: `N proposals · M not proposed · K dismissed`, then a block per proposal (`› id` bold, confidence dim, summary and underlined `file:line` evidence behind the gutter), near-miss lines dim with their id, dismissed and stale lines in the warn tone, `written`, and `next` (`--accept`, `--accept-all`).
  - `perturb`: a verdict badge (the exit code's verdict), a dim header row, an aligned table (verdict PASS green / FAIL red, hashes dim, `✓` green / `✗` red), the three checks with `yes` green and `NO` red.
  - `probe --site`: the owner's-table block of verify (`Probe policy one edit at file:line`, `✓ portal   × api`, failures behind the gutter). `config`: a title and the YAML with dimmed keys (plain is the bare YAML; `--json` and `--github-output` are unchanged byte for byte).
- **The logo** is part of the interactive mode only (`ui/logo.ts`, 9 lines by 44 columns, ASCII, accent tone: bold cyan) with `aicek <version> · deterministic quality gate` dim under it. It is shown at the top of the start / progress screen when the terminal has at least 46 columns and 24 rows; otherwise the screen starts with the one-line `aicek  checking <target>` title. The results screen keeps its compact header so the findings stay visible. The logo is never printed by `verify`, `patch` or any other command, in plain mode, in a pipe or in CI. `test/fixtures/logo.txt` holds the artwork; a test compares the constant with it.

## Terminal output
Implemented in `aicek/src/ui/`. Pipeline: `report.json` (Report) → `buildViewModel(report, opts)` → `VerifyViewModel` (pure; rich text as `Span[] = {text, tone?, bold?, repo?, tick?}`; no ANSI, no React) → `renderPretty` or `renderPlain`. Tone → colour lives in `theme.ts`, glyphs and their ASCII fallbacks in `glyphs.ts`, mode selection in `mode.ts`. The interactive Ink view consumes the same view model ([`ui`](#ui-interactive-mode)).

### Modes
- **pretty**: for people on a colour terminal. Glyphs, colour, prose wrapped at `min(columns || 100, 100)`.
- **plain**: for pipes, CI logs, LLM agents. ASCII only (aicek's own text), stable line prefixes, one logical field per line, never wrapped, never reads the terminal width, never emits an escape code.
- **Selection**: pretty iff stdout is a TTY, `NO_COLOR` is unset or empty and `TERM` is not `dumb`; otherwise plain. `--pretty` / `--plain` (global flags, mutually exclusive) override. `--pretty` on a pipe prints glyphs with colour unless `NO_COLOR` / `--no-color` is set; `--no-color` alone behaves like `NO_COLOR` (plain on a TTY, because that is the rule above).
- Same report + same mode (+ width) → byte-identical stdout. stdout carries only the deterministic report; progress, warnings and usage errors go to stderr (exit 0/1 in plain mode: stderr empty except genuine warnings).
- `--max-findings N` (opt-in, default all findings): prints the first N findings in report order, then `... +K more (x blocker, y high) in .aicek/report.json`.
- Options object `TerminalOptions { mode, color, width, evidence, fix, notChecked, maxFindings? }` (plus `reportSha`, `reportPath`); the `output.terminal` config block, when it exists, only fills these fields.

### Rules for readers (people and LLMs)
- Line 1 is the verdict, score and counts (survives `head`); the last lines are `REPORT` and `NEXT` (survive `tail`).
- `file:line` is always one whitespace-delimited token. The symbol is separate: `src/api.ts:4 (apiDispatch)`, never `path#symbol (path:4)`.
- Short SHAs (7 hex) in the header; full ones stay in `report.json`. No timestamps, durations or absolute paths.
- The score block after the findings, probe and not-checked blocks shows where every point comes from (rows by risk, at most 10, `+N more in .aicek/report.json`; more than 5 functions without copies are summed in one line: `+ 7 functions without copies: 23` in pretty, `  terms_without_copies: 7 risk=23` in plain). The full list is `report.score.terms` ([score.md](score.md#resolved-in-the-implementation-aiceksrcscore)).
- The probe result is printed once, in its own block; a finding's `cost` names only the edit sites.
- Plain ASCII mapping of aicek's own text: `Σ`→`sum`, `×`→`*`, `¬`→`!`, `≡`→`==`, `→`→`->`, `…`→`...`, `·`→space. Repo-supplied text (paths, symbols, snippets) passes through and never gets glyphs added, except that one sanitiser (`ui/sanitize.ts`, applied when text enters the view model) replaces control characters (ESC, CR, newline, BS, C1, U+2028/9) with visible escapes such as `\x1b` and `\n`, so repo text can never inject escape codes or fake a line prefix. Pretty wrapping uses display width (wide = 2, combining = 0) and hard-breaks over-long tokens.

### Pretty (Patch C on the demo repo)
```
 FAIL  score 10 (+10 from 0) · 2 blocker   f562e1a..4a5cb70 · aicek.yml@6adb · aicek 0.2.0

× #1 BLOCKER  CHG-002 canDispatch  src/api.ts:4 (apiDispatch) · fp 235d
│ handler does not use the shared canDispatch
│ why   no call path to canDispatch within 3 calls src/orders/policy.ts:3
│ cost  1 edit site
└ fix   call canDispatch(…) instead of repeating its condition

× #2 BLOCKER  DUP-002 canDispatch  src/api.ts:5 (apiDispatch) · fp 3a60
│ condition copies canDispatch but already disagrees with it
│ why   !Order.ready is equivalent to neither canDispatch nor ¬canDispatch; it agrees with
│       ¬canDispatch on most inputs src/orders/policy.ts:3
│ input { hold: true, ready: true } → src/api.ts:5 dispatches, canDispatch rejects
│ proof confirmed by running .aicek/witness/3a607ec13b08.test.ts
│ cost  2 edit sites
└ fix   if (!canDispatch(o)) return reject(o);

Probe canDispatch one edit at src/orders/policy.ts:3 · 1 site needed
│ ✓ portal   × api   ✓ batch
└ api  rejects a ready order without a label → expected rejected, got dispatched
  tests/requirements/label.req.ts

! Not checked (2)
│ CHG-003 canDispatch: no single-site edit makes api pass; not counted in sites needed
│ tests/requirements/label.req.ts
└ CHG-003 canDispatch: the minimal set applied together did not pass all requirement tests
  tests/requirements/label.req.ts

Score 10 (+10 from 0)  Σ CRAP × (1 + copy) × sites
│ apiDispatch    8 = CRAP 2 × 2 (copies canDispatch) × 2 sites   src/api.ts:4
└ batchDispatch  2 = CRAP 2   src/batch.ts:5

report  .aicek/report.json · sha256 0180… · decision 148c…
next    aicek patch -B fix all blockers   aicek patch -n1 fix #1
```
Colour roles (16-colour palette): verdict badge FAIL = black on red bold, PASS = black on green bold; blocker red bold, high red, medium yellow, low blue, info dim; rule ID bold; symbols and inline code cyan; the primary `file:line` underlined (nothing else inside the token); counterexample values yellow; `fix` label green, fix code cyan; labels, gutters, hashes and metadata dim; probe `✓` green, `×` red. Message and `why` prose is never coloured. Zero severity counts are omitted; a PASS without findings says `no findings`. The finding glyph is `×` for blocker and high, `!` for medium, `·` for low and info.

### Plain (Patch C, piped)
```
FAIL score=10 base=0 delta=+10 blocker=2 high=0 medium=0 low=0 info=0 range=f562e1a..4a5cb70 config=aicek.yml@6adb version=0.2.0

#1 BLOCKER CHG-002 canDispatch src/api.ts:4 (apiDispatch) fp=235d
  msg: handler does not use the shared canDispatch
  why: no call path to canDispatch within 3 calls src/orders/policy.ts:3
  cost: 1 edit site
  fix: call canDispatch(...) instead of repeating its condition

#2 BLOCKER DUP-002 canDispatch src/api.ts:5 (apiDispatch) fp=3a60
  msg: condition copies canDispatch but already disagrees with it
  why: `!Order.ready` is equivalent to neither canDispatch nor !canDispatch; it agrees with !canDispatch on most inputs src/orders/policy.ts:3
  input: { hold: true, ready: true } -> src/api.ts:5 dispatches, canDispatch rejects
  proof: confirmed by running .aicek/witness/3a607ec13b08.test.ts
  cost: 2 edit sites
  fix: if (!canDispatch(o)) return reject(o);

PROBE canDispatch edit=src/orders/policy.ts:3 sites_needed=1 portal=PASS api=FAIL batch=PASS
  fail: api: rejects a ready order without a label -> expected rejected, got dispatched tests/requirements/label.req.ts

NOT_CHECKED 2
  - tests/requirements/label.req.ts CHG-003 canDispatch: no single-site edit makes api pass; not counted in sites needed
  - tests/requirements/label.req.ts CHG-003 canDispatch: the minimal set applied together did not pass all requirement tests

SCORE 10 base=0 delta=+10 formula=sum(CRAP*(1+dup)*sites)
  term: apiDispatch src/api.ts:4 crap=2 dup=1 copies=canDispatch sites=2 risk=8
  term: batchDispatch src/batch.ts:5 crap=2 dup=0 sites=1 risk=2
REPORT .aicek/report.json sha256=0180... decision=148c...
NEXT aicek patch -B | aicek patch -n1
```
(Real output from `aicek verify main..patch-c`; the snapshots in `aicek/test/report/terminal-<name>.{pretty,pretty-nocolor,plain}.txt` hold the exact bytes for every golden.)

## Output files
- `.aicek/report.json`: canonical JSON (sorted keys, relative paths, no timestamps). The source for everything else; `patch` reads it.
- `.aicek/report.sarif`: for VS Code and GitHub code scanning; `output.sarif.min_severity` leaves lower findings out.
- `.aicek/witness/<fp12>.test.ts`: one vitest file per confirmed DUP-002 counterexample (`fp12` = first 12 hex characters of the finding's fingerprint, lengthened for all witnesses of a run when two share that prefix). Imports are relative to that location, so `npx vitest run .aicek/witness/<fp12>.test.ts` reproduces the failure. The directory is replaced on every `verify`, and not written at all with `output.witness: false` (the witness still runs and the finding still says it was confirmed); it is empty or absent when nothing was confirmed or with `--no-tests`.
- `.aicek/report.md`: format `md`, the PR comment body, rendered purely from the report (no clock, byte-identical per report; `aicek/src/report/markdown.ts`). GitHub-flavoured, in this order: a hidden first line `<!-- aicek-report -->` (the sticky-comment marker); headline `✅ PASS` / `❌ FAIL`; score line (base → head, delta, formula, first 12 hex of the decision hash); finding counts; findings table `# | Severity | Rule | Location (file:line, a code span, never a link) | Message`, in report order and capped at `output.markdown.max_findings` (50) rows (`+N more in report.json`); one `<details>` evidence block per blocker (first `max_evidence_blocks`, 10), holding the evidence lines and the fix in a code fence; the owner's table per probe (policy, one-edit result PASS/FAIL per entry point, edit sites) plus a `<details>` with the failing requirements; a collapsed `<details>` `Score breakdown` table (`Function | Location | CRAP | Copy | Sites | Risk`, riskiest first, at most 10 rows, `+N more in report.json`, copy-free functions summed in one row when there are more than 5; left out when nothing is scored); `notChecked` as a `<details>` list (or `Not checked: 0`); `Coverage measured` or `not measured`; a footer with the aicek version, config path@hash and the rerun command (`aicek verify <base>..<head>`). Report text is escaped (`\ | \` * _ [ ] ~ #`; `<`, `>`, `&` as entities) or put in code spans/fences, so it never becomes raw HTML. Without tests there is no probe, hence no owner's table.
- **Sticky PR comment:** the demo workflow first runs `aicek config --from origin/<base> --github-output`, then `aicek verify --format "$verify_formats" [--annotations]`, with the SARIF upload, the `report.md` artifact and the comment obeying `ci.sarif_upload` and `ci.pr_comment` (`on-failure` = only when verify exited 1; the gate job passes the decision to the comment job as job outputs, the comment job never runs aicek). Then a separate `comment` job (`if: always()`, same-repo PRs only, `permissions: {}`, no PR code runs in it; it receives `report.md` as an artifact) gets a short-lived token from the **ai-cek GitHub App** (`actions/create-github-app-token`, `permission-pull-requests: write`; repo variable `AICEK_APP_ID`, secret `AICEK_APP_PRIVATE_KEY`), finds the `ai-cek[bot]` comment containing `<!-- aicek-report -->` and edits it, else creates it. One comment per PR, updated on every push. The job's own `GITHUB_TOKEN` keeps only `contents: read` and `security-events: write`.
- `.aicek/report.html`: optional.
- `.aicek/patch-log.json`: what each `patch` iteration did.
