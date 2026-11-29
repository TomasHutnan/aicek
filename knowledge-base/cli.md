# CLI: `aicek`

`aicek` is the `bin` of the npm package `ai-cek` and is on PATH in the Docker image, so the demo, local runs and CI run the same command. Install: [architecture.md](architecture.md#delivery-docker-and-the-demo-repo). Run `npm ci` in the analysed repo first, or coverage and the probe are missing.

Global flags: `--config <path>` (default `aicek.yml`), `--json` (print `report.json`'s exact bytes instead of the terminal view), `--color` / `--no-color`, `--pretty` / `--plain` ([modes](#modes)), `-i` / `--interactive`. Flags win over `aicek.yml` (`output:`, `ci:`; [config-format.md](config-format.md#output)), the config over the defaults.

## Commands
| Command | Deterministic | What it does |
| :--- | :--- | :--- |
| `aicek verify <from>..<to>` | Yes | Checks a **diff**: changed files plus their importers. Score shown as base → head |
| `aicek verify at <commit>` | Yes | Checks the whole codebase at a commit |
| `aicek verify` | Yes | Checks the working tree, fully |
| `aicek ui [<from>..<to> \| at <commit> \| --base <ref> [--head <ref>]]` (also bare `aicek`, `aicek -i verify …`) | Yes | Interactive session ([below](#ui)). TTY only |
| `aicek probe --site <file:line>` | Yes | Replays one probe injection and reruns its tests ([probe.md](probe.md)) |
| `aicek config [--json] [--github-output] [--from <rev>]` | Yes | Prints the resolved config ([below](#aicek-config)) |
| `aicek perturb <from>..<to> [--runs N] [--no-tests]` | Yes | Reproducibility proof ([below](#perturb)) |
| `aicek patch [selection]` | No (agents) | Fixes findings, then reruns `verify` ([below](#patch)) |
| `aicek reconfig …` | Mining yes, drafting no | Proposes rules ([reconfig.md](reconfig.md)). Flags: `at <commit>`, `--accept <id>...`, `--accept-all`, `--dismiss <id>... --reason "<text>"`, `--show-dismissed`, `--draft "<prose>"`, `--draft-probe <policy> "<next requirement>"`. Exit 1 on a rejected draft or unknown id; 2 for `--dismiss` without `--reason` or with the same id in `--accept` |
| `aicek mcp [--repo <dir>] [--config <path>]` | Yes | MCP server over stdio ([below](#mcp)) |
| `aicek skills install [--dir <repo>] [--agents claude,codex,opencode] [--force]` / `skills list` | Yes (file copy) | Installs the agent skills ([below](#skills)) |

### `verify` flags
- `--verify`: run twice in-process and compare report hashes; a mismatch writes nothing and exits 2.
- `--fail-on blocker|high`: overrides `gate.fail_on`.
- `--approve <hash>` / `--approve-head`: approve a config change for GATE-001 (the head config's hash). CI passes `--approve-head` only in the run triggered by a human adding the `aicek-approved` label.
- `--no-tests`: don't run the repo's tests: coverage not measured (cov = 100 % in CRAP, no COV-001), probe skipped (`notChecked`: `CHG-003 skipped (--no-tests)`). The header then says `coverage not measured`.
- `--no-probe`: skip CHG-003; each skipped probe goes to `notChecked`.
- `--format text,sarif,md`: overrides `output.formats` (`sarif` = `.aicek/report.sarif`, `md` = `.aicek/report.md`; `report.json` is always written; `html` is accepted but skipped with a warning). `--format md` without `text` prints the Markdown to stdout.
- `--annotations` / `--no-annotations`: GitHub `::error` (blocker, high) and `::warning` (medium) commands at the finding's AST line; overrides `ci.annotations` (default off). Values are escaped per GitHub's rules because repo text is untrusted. They go to stdout after the terminal view, or stderr with `--json`.
- `--max-findings <n>`: print only the first n findings.
- Errors (config, git, tool) print one line `aicek: …` to stderr and exit 2.

### `aicek config`
Prints the config as the tool sees it: defaults applied, keys sorted, no checks run. YAML, or JSON with `--json`; exit 2 if invalid.
- `--from <rev>`: read `aicek.yml` from that git revision (falls back to the working tree if it has none). The demo workflow uses it to take `ci.*` from the base branch.
- `--github-output`: appends `key=value` lines to `$GITHUB_OUTPUT`: `pr_comment`, `sarif_upload`, `annotations`, `formats` and `verify_formats` (`formats` plus `md` when `pr_comment` is not `never`, plus `sarif` when `sarif_upload` is true). Values come from enums and booleans, so they can't inject lines.

### `perturb`
Each variant is a throw-away git repo built from `git archive` of the merge base and head, with a transform applied to the TS files the range touches; every run is a fresh child process `verify`. Rows: `--runs N` exact reruns, then `reformatted`, `rebased onto a newer base` (new SHAs), `files and functions reordered`, `local variables renamed`. Exact rows must match on report **and** decision hash; variant rows on the decision hash ([determinism.md](determinism.md#two-hashes)). A variant that changes nothing fails (`✗ variant changed nothing`). Writes `.aicek/perturb.json`; exit 1 if any check fails.

### Exit codes
`0` PASS · `1` FAIL (a blocker, or the score limit exceeded) · `2` tool or config error · `130` (`ui` only) cancelled while verify was running.

## `ui`
Interactive mode, built on the same view model as the terminal output (`report` → `buildViewModel` → `Span[]` lines → Ink components that only paint them): same theme, same `file:line` and fingerprints as `verify`.

- **Entry:** `aicek ui [target]`, bare `aicek` with TTYs, or `-i`. It never starts without a TTY: in a pipe or CI `aicek ui` prints an error and exits 2. Accepts `--no-probe`, `--no-tests`. With no target it opens the range picker; `<base>..<head>`, `at <commit>` or `--base <ref> [--head <ref>]` (head defaults to `HEAD`; `--head` alone, or either with a positional target, is a usage error) run at once. Refs are resolved before anything is drawn and are never rewritten. Without TTYs a ref that does not resolve exits 2 with `unknown git ref: x (did you mean origin/x?)` and no other output (`verify` gives the same hint). In a terminal the range picker opens on the typed range with the error `unknown git ref: x`; when `origin/x` exists it shows `did you mean <range with origin/x>? Enter to use it` and runs only when the user confirms. An engine error during a session (missing or invalid `aicek.yml`, a tool failure) shows on an in-session error screen with `r change range · u retry · q quit`; `q` then exits 2 and prints the message.
- **Not part of the gate:** `cli.ts` reaches `src/tui/` only through `await import()` (architecture rules), so `verify`, `patch`, `perturb` and CI never load React. `tui/` gets verify, preview and apply as injected callbacks.
- **Progress screen:** one row per engine stage (snapshot, coverage, facts, rules, probe, witness, score, write). A running stage shows a spinner, a thin bar with `i/n` when the loop knows its total, and the current detail cut to the width (`facts  ━━━━──── 12/40 head src/api.ts`; `cached` on a facts-cache hit); a finished stage shows a check and its count (`facts  412 files`). Coverage shows the test command only. Events: [architecture.md](architecture.md#progress-events-interactive-mode-only). `Esc`, `q` or `Ctrl-C` cancels: child processes are killed, temp copies removed, nothing written, exit 130.
- **Session screen:** header (verdict, score, counts), tabs **Findings** (Enter expands message, why, input, proof, cost, fix), **Probe** (the owner's table), **Not checked**, **Score**, **Rules** (see Rules tab below).

| Key | Action |
| :--- | :--- |
| `↑` `↓` / `k` `j` | move the selection |
| `Enter` / `→` / `l`, `←` / `h` | expand / collapse the finding |
| `Tab`, `Shift-Tab`, `1`–`5` | switch panel |
| `R`; `a` / `d` / `D` (on Rules) | mine proposals; accept (y/n) / dismiss (asks for a reason) / draft from prose |
| `p` | preview the deterministic fix as a diff (from the finding's `edits`; nothing written). Findings without `edits`, GATE/TST findings, protected files and stale positions show the reason |
| `y` / `n` (in a preview) | `y`: apply, commit and verify again (`patch -n<k> --agent none`, same safety rules). **Nothing is applied without `y`** |
| `o` | open `file:line` in `$VISUAL` / `$EDITOR` |
| `r` | range picker (below); also while verify runs |
| `u` | rerun verify on the same range |
| `c` | queue the finding's plain block; queued blocks print to stdout after the UI closes |
| `?`, `q` / `Ctrl-C` | help; quit with the verdict's exit code |

**Range picker** (`r` from any tab, and the start screen without a target). Fields `b` base, `h` head (or `c` the commit in `at` mode); each opens a list you filter by typing, move with `↑↓`, choose with Enter, Esc closes it. Groups: recent (this session), the working tree (head only), local branches, remote branches (`origin/*`, from the local clone: no fetch, no network), tags, the last 20 commits of the current branch. A typed name that is not in the list becomes a "use as a ref" row, checked with `git rev-parse` (inline error otherwise). `m` toggles range / `at <commit>`, `s` swaps base and head, Enter runs, Esc returns to the session unchanged. Defaults: base = `main` (else `origin/main`, `origin/HEAD`; the engine takes its merge base with head), head = the current branch, or the working tree when it is dirty. The screen shows the resolved short SHAs and how many commits and files differ; the header always names the active range (`base..head (mergebase..head)`, `at <ref>`, `working tree`). The working tree is a full scan and ignores the base. Choosing a range while a run is in flight cancels it (children killed, temp copies removed), waits for it to settle, then starts the new one. The listing lives in `src/source/refs.ts` and only picks arguments: `report.json` is byte-identical to `aicek verify <range>`. Every ref, subject and path is sanitised before it is painted.

**Rules tab.** `R` (or Enter on an empty panel) runs `reconfig` mining on the working tree (or `at <commit>`): deterministic, no LLM, writes only `.aicek/reconfig/`. It lists proposals, near-misses (`near-miss:<hex>`), rejected drafts, dismissed and stale ids ([reconfig.md](reconfig.md)); Enter shows the evidence and the config entry. On the selected item: `a` asks y/n, then writes `aicek.yml` and the rule files like `--accept` (GATE-001 will hold the change); `d` asks for the required reason, then records the dismissal; `D` takes one line of prose and calls `reconfig --draft` (**LLM, network**, only when `LLM_API_KEY` is set). Each is a thin call to the same `reconfig()` as the command, injected from `cli.ts`; the list is mined again afterwards.

**Determinism:** the UI observes the engine (`VerifyOptions.onProgress`, `signal`); no stage reads them back, so `report.json` is byte-identical with and without it (tested).
**Limits (v1):** apply is the deterministic path only; findings that need an agent print the `aicek patch -n<k> --agent claude` command. Mining, accepting and drafting can't be cancelled once started; `--draft-probe` is not in the panel. No mouse, no search in the findings list. The Rules panel mines the working tree or `at <commit>` (a `base..head` range mines the working tree). The kill reaches the child aicek started; a grandchild that traps SIGTERM can outlive it briefly.

## `patch`
**Selection:** `-a` (default, every finding); `-B` / `-H` / `-M` / `-L` = that severity or higher (lowest threshold wins; upper case keeps `-h` for help); `-nX` = finding number X from the last `verify` (numbers repeat between runs; the fingerprint never changes); `--max-iter N` repeats fix → verify (default one pass); `--agent none|claude|opencode` for findings **without** `edits` (default `none` if every selected finding has edits, else `claude`); `--dry-run` prints tasks and edits, changes nothing.

**Behaviour:**
- **Deterministic first.** A finding with `edits` is fixed without any LLM: edits (identical ones deduplicated, applied bottom-up per file) are written and committed. Only findings without `edits` become agent tasks.
- **Safety:** current branch only; refuses a dirty tree; never pushes. Refuses a stale report (HEAD's tree hash ≠ `report.input.treeHash`) for `-nX` and whenever edits are involved. GATE-001 and TST-001 findings are skipped (they need an owner decision).
- **One commit per fix:** `aicek patch: fix #N <rule> <file:line> (fp <8 hex>)`. After each pass `verify` reruns in-process; exit code is the final verdict.
- **The agent may not edit the config or weaken tests.** Its task lists the protected set; if it touches one, all its changes are reverted and the fix is logged as rejected. GATE-001 and TST-001 would also block it on the rerun.
- **Agents:** `claude -p <task> --permission-mode acceptEdits`, or `opencode run --model perun/gpt-oss-120b` (PERUN key from the environment; opencode wants the `perun/` prefix, direct API calls the bare id).
- **Output:** `.aicek/patch-log.json` (canonical JSON): per iteration and finding its fingerprint, method, commit or rejection reason, and the verdict, score and remaining fingerprints after the rerun.

## `skills`
Three skills teach a coding agent to drive aicek: `aicek-feedback-loop` (run `verify --plain`, fix the cause, rerun; never edit config, weaken tests or approve), `aicek-rules` (write `aicek.yml`, `reconfig`, validate on a failing and a passing branch), `aicek-ci` (the GitHub Actions layout, exit 2 troubleshooting).

- **Source:** `.agents/skills/aicek-*/` in this repo. `npm run build` bundles them into `dist/bundled-skills`; the Dockerfile copies `.agents/skills` so the same script works in the image.
- **`install`:** copies each skill to `<dir>/.agents/skills/<name>/` and links it per agent: `claude` → `.claude/skills/<name>`, `opencode` → `.opencode/skills/<name>`, `codex` reads `.agents/skills` itself (no link). Only the Claude Code path was tested; the Codex and OpenCode paths come from their documentation.
- Identical existing files are left (`same`); a different file, wrong symlink or real directory is a `conflict`: nothing is written, exit 1. `--force` overwrites files and replaces wrong links, never a real directory. Exit 2 for a bad argument.
- **Rot guard:** `aicek/test/skills/docs.test.ts` checks every `aicek …` command and flag in the skills against `--help`.

## `mcp`
`aicek mcp` serves the gate as [MCP](https://modelcontextprotocol.io) tools over stdio (`@modelcontextprotocol/sdk`, low-level `Server` with plain JSON-schema tool definitions; arguments validated with zod 4). No LLM, no network, read-only toward the source; like `verify` it writes `.aicek/`. stdout carries only MCP messages, diagnostics go to stderr. Tool calls run one at a time. The repo is the one containing `--repo <dir>` (default: the cwd); `--config` works as for `verify`.

| Tool | Arguments | Returns |
| :--- | :--- | :--- |
| `verify` | `target?` (`"<base>..<head>"` or `"at <commit>"`; none: working tree), `noTests?`, `noProbe?` | Text: the `verify --plain` view. Structured: `verdict`, `exitCode` (0 PASS, 1 FAIL), `score`, `findings` (with `number`), `notChecked`, `decisionHash`, `reportSha` |
| `explain` | `target?`, `finding` (`"#2"`, `"2"` or a fingerprint prefix) | The finding (message, evidence, cost, fix, edits), the probe for its policy, its witness test if any |
| `config` | none | The resolved config as JSON (`aicek config --json`) |

Errors (bad target, config error, tool failure) are tool results with `isError: true` and `{ "exitCode": 2, "error": … }`. The `verify` result is the CLI's: same target → same `report.json` bytes (`test/mcp/server.test.ts` compares the hashes and the plain text).

Register it in Claude Code from the repo root, where `ai-cek` is a devDependency:

```bash
claude mcp add aicek -- npm run --silent aicek -- mcp            # the "aicek" script (the demo repo has one)
claude mcp add aicek -- node node_modules/ai-cek/dist/cli.js mcp  # direct
```

Never `npx aicek`: an unrelated npm package has that name.

## Output style
One style for everything a person reads: every command builds `Span[]` lines and paints them with the same theme (`ui/theme.ts`), glyph table (`ui/glyphs.ts`), sanitiser (`ui/sanitize.ts`) and mode selection. Severity colours: blocker red bold, high red, medium yellow, low blue, info dim; `file:line` underlined; labels, gutters and hashes dim.

## Terminal output
Implemented in `aicek/src/ui/`: `report.json` → `buildViewModel` (pure; no ANSI) → `renderPretty` or `renderPlain`.

### Modes
- **pretty:** people on a colour terminal. Glyphs, colour, prose wrapped at `min(columns, 100)`.
- **plain:** pipes, CI logs, LLM agents. ASCII only (aicek's own text), stable line prefixes, one field per line, never wrapped, no escape codes.
- **Selection:** pretty iff stdout is a TTY, `NO_COLOR` is unset or empty and `TERM` is not `dumb`; `--pretty` / `--plain` override.
- Same report + same mode (+ width) → byte-identical stdout. stdout carries the result; stderr carries progress, warnings and errors (one line, `aicek: …`).
- Repo text (paths, symbols, messages) passes through `sanitize()` in both modes: control characters become visible escapes (`\x1b`, `\n`), so repo text can't inject escape codes or fake a line prefix.

### Rules for readers (people and LLMs)
- Line 1 is verdict, score and counts (survives `head`); the last lines are `REPORT` and `NEXT` (survive `tail`).
- `file:line` is one whitespace-delimited token; the symbol is separate: `src/api.ts:4 (apiDispatch)`.
- 7-hex SHAs in the header, full ones in `report.json`. No timestamps, durations or absolute paths.
- The score block lists where the points come from (at most 10 rows by risk; the rest summed). The probe result is printed once, in its own block.
- Plain ASCII mapping of aicek's own text: `Σ`→`sum`, `×`→`*`, `¬`→`!`, `≡`→`==`, `→`→`->`, `…`→`...`, `·`→space.
- **Plain prefixes are a contract** (tests and agents match them): `verify`: `FAIL score=…`, `#n SEVERITY …`, `PROBE`, `NOT_CHECKED`, `SCORE` (with `term:` lines), `REPORT`, `NEXT`. `patch`: `fixed`, `skip`, `reject`, `verify`. `reconfig`: `<id>  <support>/<n>`, `not proposed:`, `written:`. `perturb`: the table, then three `…: yes|NO` lines.
- The logo belongs to the interactive start screens only (`ui/logo.ts`), never to other commands or plain output: a small robot (10 lines, 22 columns; green check mark on its chest, red flower in its hand) beside the `aicek` wordmark and the version, on the progress screen and the picker's start screen. It needs 68 columns and 23 rows (an 80x24 terminal has both); with 46+ columns and 24+ rows only the wordmark shows; below that a one-line mark `[•‿•] aicek`. Without colour the robot is plain ASCII (`[o_o]` as the one-line mark). `aicek/test/fixtures/robot.txt` and `logo.txt` are the artwork the test compares with.

### Example: `aicek verify main..patch-c` (pretty)
```
 FAIL  score 10 (+10 from 0) · 2 blocker   f562e1a..4a5cb70 · aicek.yml@6adb · aicek 0.2.2

× #1 BLOCKER  CHG-002 canDispatch  src/api.ts:4 (apiDispatch) · fp 235d
│ handler does not use the shared canDispatch
│ why   no call path to canDispatch within 3 calls src/orders/policy.ts:3
│ cost  1 edit site
└ fix   call canDispatch(…) instead of repeating its condition

× #2 BLOCKER  DUP-002 canDispatch  src/api.ts:5 (apiDispatch) · fp 3a60
│ condition copies canDispatch but already disagrees with it
│ input { hold: true, ready: true } → src/api.ts:5 dispatches, canDispatch rejects
│ proof confirmed by running .aicek/witness/3a607ec13b08.test.ts
└ fix   if (!canDispatch(o)) return reject(o);

Probe canDispatch one edit at src/orders/policy.ts:3 · 1 site needed
│ ✓ portal   × api   ✓ batch
└ api  rejects a ready order without a label → expected rejected, got dispatched

Score 10 (+10 from 0)  Σ CRAP × (1 + copy) × sites
│ apiDispatch    8 = CRAP 2 × 2 (copies canDispatch) × 2 sites   src/api.ts:4
└ batchDispatch  2 = CRAP 2   src/batch.ts:5

report  .aicek/report.json · sha256 0180… · decision <full 64-hex decision hash>
next    aicek patch -B fix all blockers   aicek patch -n1 fix #1
```
(Abridged. The exact bytes for every golden are in `aicek/test/report/terminal-<name>.{pretty,pretty-nocolor,plain}.txt`.)

## Output files
- `.aicek/report.json`: canonical JSON (sorted keys, relative paths, no timestamps); the source for everything else, and what `patch` reads.
- `.aicek/report.sarif`: for VS Code and GitHub code scanning; `output.sarif.min_severity` leaves lower findings out.
- `.aicek/report.md`: the PR comment body, rendered from the report alone (byte-identical per report). Starts with the marker `<!-- aicek-report -->`; headline, score line, findings table (capped by `output.markdown.max_findings`), a `<details>` evidence block per blocker, the owner's table, a collapsed score breakdown, `notChecked`, coverage state, footer with the rerun command. Report text is escaped or put in code spans, so it never becomes raw HTML.
- `.aicek/witness/<fp12>.test.ts`: one vitest file per confirmed DUP-002 counterexample; `npx vitest run .aicek/witness/<fp12>.test.ts` reproduces it. Replaced on every `verify`; not written with `output.witness: false` or `--no-tests`.
- `.aicek/patch-log.json`, `.aicek/perturb.json`, `.aicek/reconfig/`: what `patch`, `perturb` and `reconfig` did.
- **Sticky PR comment:** posted by the demo workflow's `comment` job, not by the CLI ([architecture.md](architecture.md#delivery-docker-and-the-demo-repo)).
