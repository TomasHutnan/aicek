# AGENTS.md

Instructions for every coding agent working in this repo (Claude Code, Codex, OpenCode, Copilot, Gemini, …).
`CLAUDE.md` is a symlink to this file; edit `AGENTS.md` only.

## Project
Hackathon TelIT 2026, challenge 4 "Green CI Lies". We build **`aicek`**, a deterministic quality gate CLI in TypeScript (Node 24), shipped as a Docker image.
`aicek verify` checks a diff against the repo's `aicek.yml` and prints one change-risk score, findings by severity and an exit code (0 PASS · 1 FAIL · 2 error). CI reruns the same command.

**Declared risk:** AI adds a second way to do what the project already does (copied business rules, duplicate helpers), so every future change must touch more places, while CI stays green.

**Demo:** the owner's example. Portal, API and batch handlers must delegate to `canDispatch`. On `main` the portal already does; Patch A adds API and batch handlers that delegate, Patch B adds them with the condition inlined. Both pass the tests; aicek passes A (score 4) and blocks B (score 36) with evidence and the owner's table.
The judges only watch the demo: it runs in CI on a separate `aicek-demo` repo generated from `demo/`.

## Hard rules
- **No LLM, network or clock in `verify`.** Same code + config + tool versions → byte-identical `.aicek/report.json`. LLMs only in `patch` and in `reconfig` drafting. Details: [determinism.md](knowledge-base/determinism.md).
- **Canonical output:** sorted keys and findings, repo-relative paths, no timestamps. Fingerprints never include line numbers.
- **Lines in findings come from AST node positions**, never from text search.
- **Pin every tool version** exactly; commit the lockfile.
- **Declare limits instead of guessing:** an unsupported shape is reported in `notChecked`, never silently passed.
- **Code against the frozen contracts** in [architecture.md](knowledge-base/architecture.md#contracts) and the golden reports in `aicek/test/`. If a contract must change, change the doc first.

## Development process
- **One branch per feature,** each in its own git worktree under `.worktrees/<name>` (git-ignored): `git worktree add .worktrees/<name> -b feat/<name>`.
- **Coding subagents run on Sonnet** (`model: "sonnet"`), to save tokens (the user's decision). The orchestrating session may use Opus; small fixes it does itself.
- **Claude agents write the code. Gemini only reviews** (the user's decision; headless Gemini can't edit files without `--dangerously-skip-permissions`, which is not allowed here).
- **Tests run in CI:** `.github/workflows/test.yml` runs typecheck, `lint:arch`, build and the full vitest suite on every PR. Locally, run only the tests related to your change; merge only when both the `test` and the `aicek` checks are green.
- **Merge only after the review passes:** Gemini reviews each branch read-only (`agy_ask`, model `gemini-4-hydrogen-medium`, `add_dir` = the worktree, prompt "Read-only… review `git diff main...feat/<name>`… output `file:line — issue` or `LGTM`"). Verify each finding, fix the real ones on the branch, then `git merge --no-ff`. Run `git status` in the worktree afterwards to confirm Gemini changed nothing.
- **Harder design questions** go to Gemini as a second opinion (one sharp question), and the answer is verified before use.
- **Commits:** frequent, short, concise messages. **No attribution trailers** (no Co-Authored-By), **no signing**. Signing is disabled in this repo's local git config (`commit.gpgsign=false`).
- **No pushing** without the user's go-ahead. The same goes for creating the GitHub demo repo or pushing the Docker image.
- **Keep the docs current:** the status table in [roadmap.md](knowledge-base/roadmap.md#status) after every merge, and any spec decision in its home file, so work can move to a new session at any time.

## Toolchain traps (verified 2026-11-28)
- **TypeScript 6.0.2, not 7.x.** TS 7 has no JS compiler API and dependency-cruiser rejects TS 7.0.
- **ESM only:** `"type": "module"`; execa is ESM-only.
- **Zod 4:** use `z.toJSONSchema()`; no `zod-to-json-schema`, no `_def` internals.
- **Vitest 5:** no `poolOptions`. Use `--pool=forks --maxWorkers=1 --no-file-parallelism` and `--outputFile` for JSON.
- **ast-grep:** run `ast-grep scan` (the `sg` alias is deprecated and prints a banner) from `@ast-grep/cli` on the snapshot; `@ast-grep/napi` can't run rule files. With `npm ci --ignore-scripts` the binary still works: the launcher falls back to the platform package (`@ast-grep/cli-linux-x64-gnu`, an optional dependency) and prints a `[warn] postinstall…` line on stderr, which the adapter ignores. Matches use 0-based lines/columns.
- **dependency-cruiser is a runtime dependency** (the Docker image prunes devDependencies). Both analysers resolve from aicek's own `node_modules/.bin` (`binRoots`), not from the analysed repo.
- **No `npx` inside verify:** call `node_modules/.bin/*` directly.
- **PERUN model IDs:** `perun/` prefix in opencode only; bare IDs in API calls.
- **npm here blocks install scripts** (esbuild's postinstall was skipped). vitest still works; check the Docker build for the same.
- **Vitest has no `--include` flag:** a file path that the config's `include` doesn't match runs nothing. Requirement tests need a config that includes them (see [probe.md](knowledge-base/probe.md#algorithm)).

## Knowledge base
Each kind of information has one home. Update that file instead of repeating it elsewhere.

| File | Holds |
| :--- | :--- |
| [challenge.md](knowledge-base/challenge.md) | The brief, judging, everything the organizers said, open questions with our answers |
| [roadmap.md](knowledge-base/roadmap.md) | How we score points, demo setup (branches, paths, expected results), status of what is shipped, dropped ideas |
| [architecture.md](knowledge-base/architecture.md) | Diagram, verify data flow, modules, TypeScript contracts, dependencies with versions, Docker and demo-repo delivery |
| [cli.md](knowledge-base/cli.md) | Commands, flags, exit codes, `ui`, `patch`, skills, terminal output, output files |
| [config-format.md](knowledge-base/config-format.md) | The `aicek.yml` format and field reference |
| [rules.md](knowledge-base/rules.md) | Rule catalog (DUP / CHG / TST / GATE; implemented, then planned), finding format, method limits |
| [probe.md](knowledge-base/probe.md) | The change experiment (CHG-003) and the owner's table |
| [score.md](knowledge-base/score.md) | Why CRAP, our extension, the demo numbers, implementation details |
| [determinism.md](knowledge-base/determinism.md) | Why no LLM in the verdict, determinism mechanisms, how we prove it |
| [reconfig.md](knowledge-base/reconfig.md) | Proposing rules: mining, dismissing, drafting from prose |
| [tools.md](knowledge-base/tools.md) | One-page overview: what aicek detects, which tool does each check and why, where LLMs are used |
| [presentation.md](knowledge-base/presentation.md) | The talk: slides and speaker notes, live demo script, how we differ, options rejected, evidence, judge Q&A, stated limits |
| [research.md](knowledge-base/research.md) | Prior art (tools, papers, SonarQube) and sources |
| [sources/](knowledge-base/sources/) | Raw external material, unedited |

If you learn new facts (answers from mentors, new data), add them to `challenge.md` and update its *Open questions*.

## Skills live in `.agents/skills/`
- **Single source of truth:** all skill content (`SKILL.md`, reference docs, scripts, examples) lives in `.agents/skills/<skill-name>/`. Add or edit skill files only there.
- **No real files in agent-specific folders:** `.claude/`, `.codex/`, `.opencode/` and similar may contain only **relative symlinks** back into `.agents/`, for agents that don't discover `.agents/skills` by themselves:
  ```bash
  mkdir -p .claude/skills
  ln -s ../../.agents/skills/<skill-name> .claude/skills/<skill-name>
  ```
- The three `aicek-*` skills are product content: `aicek/scripts/bundle-skills.mjs` bundles them into the package and the Docker image, and `aicek/test/skills/docs.test.ts` fails when they mention a command or flag the CLI lacks. Change a CLI flag, update the skills.
- If you find a real skill file in an agent-specific folder, move it into `.agents/skills/` and replace it with a symlink.

| Skill | Use for |
| :--- | :--- |
| `.agents/skills/aicek-feedback-loop/` | Changing code in a repo with `aicek.yml`: run `verify --plain`, fix the cause, rerun until PASS, report `notChecked` honestly. Shipped with the tool (`aicek skills install`) |
| `.agents/skills/aicek-rules/` | Writing or reviewing `aicek.yml` rules, `reconfig` proposals, validating a rule on a failing and a passing branch. Shipped with the tool |
| `.agents/skills/aicek-ci/` | Wiring aicek into GitHub Actions (digest-pinned image, comment job, SARIF, `aicek-approved` label), exit 2 troubleshooting. Shipped with the tool |
| `.agents/skills/perun-inference/` | Any LLM or embedding call against the hackathon PERUN API (models, limits, determinism, troubleshooting). Relevant for `patch` and `reconfig` only. Read `SKILL.md` first; `reference.md` has the details. |

## Secrets
- `LLM_API_KEY` lives only in `.env`, which is git-ignored. Never write keys into skills, docs, code or commits. `.env.example` lists the variable names.
