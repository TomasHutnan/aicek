# AGENTS.md

Instructions for every coding agent working in this repo (Claude Code, Codex, OpenCode, Copilot, Gemini, …).
`CLAUDE.md` is a symlink to this file; edit `AGENTS.md` only.

## Project
Hackathon TelIT 2026, challenge 4 "Green CI Lies". We build **`aicek`**, a deterministic quality gate CLI in TypeScript (Node 24).
`aicek verify` checks a diff against the repo's `aicek.yml` and prints one change-risk score, findings by severity and an exit code (0 PASS · 1 FAIL · 2 error). CI reruns the same command.

**Declared risk:** AI adds a second way to do what the project already does (copied business rules, duplicate helpers), so every future change must touch more places, while CI stays green.

**Demo:** the owner's example. Portal, API and batch handlers must delegate to `canDispatch`. Patch A does; Patch B copies `o.ready && !o.hold` three times. Both pass the tests; aicek passes A (score 2) and blocks B (score 36) with evidence and the owner's table.

## Hard rules
- **No LLM, network or clock in `verify`.** Same code + config + tool versions → byte-identical `.aicek/report.json`. LLMs only in `patch` and in `reconfig` drafting. Details: [determinism.md](knowledge-base/determinism.md).
- **Canonical output:** sorted keys and findings, repo-relative paths, no timestamps. Fingerprints never include line numbers.
- **Lines in findings come from AST node positions**, never from text search.
- **Pin every tool version** exactly; commit the lockfile.
- **Declare limits instead of guessing:** an unsupported shape is reported in `notChecked`, never silently passed.

## Knowledge base
Each kind of information has one home. Update that file instead of repeating it elsewhere.

| File | Holds |
| :--- | :--- |
| [challenge.md](knowledge-base/challenge.md) | The brief, judging, everything the organizers said, **open questions** |
| [plan.md](knowledge-base/plan.md) | How we score points, build order, demo script, pitch points, extra storylines, dropped ideas |
| [architecture.md](knowledge-base/architecture.md) | Diagram, verify data flow, modules, TypeScript contracts, dependencies with versions, repo layout |
| [cli.md](knowledge-base/cli.md) | Commands, flags, exit codes, `patch` behaviour, workflow, target terminal output, output files |
| [config-format.md](knowledge-base/config-format.md) | The `aicek.yml` format, field reference, changes from the first draft |
| [rules.md](knowledge-base/rules.md) | Rule catalog (DUP / CHG / ARC / CON / TST / GATE) with priorities, finding format, method limits |
| [probe.md](knowledge-base/probe.md) | The change experiment (CHG-003) and the owner's table |
| [score.md](knowledge-base/score.md) | CRAP, our extension, candidate metrics |
| [determinism.md](knowledge-base/determinism.md) | Why no LLM in the verdict, determinism mechanisms, how we prove it |
| [reconfig.md](knowledge-base/reconfig.md) | Proposing rules: mining, reference package, drafting from prose |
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
- If you find a real skill file in an agent-specific folder, move it into `.agents/skills/` and replace it with a symlink.

| Skill | Use for |
| :--- | :--- |
| `.agents/skills/perun-inference/` | Any LLM or embedding call against the hackathon PERUN API (models, limits, determinism, troubleshooting). Relevant for `patch` and `reconfig` only. Read `SKILL.md` first; `reference.md` has the details. |

## Secrets
- `LLM_API_KEY` lives only in `.env`, which is git-ignored. Never write keys into skills, docs, code or commits. `.env.example` lists the variable names.
