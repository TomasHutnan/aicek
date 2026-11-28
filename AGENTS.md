# AGENTS.md

Instructions for every coding agent working in this repo (Claude Code, Codex, OpenCode, Copilot, Gemini, …).

## Skills live in `.agents/skills/`

- **Single source of truth:** all skill content (`SKILL.md`, reference docs, scripts, examples) lives in `.agents/skills/<skill-name>/`. Add or edit skill files only there.
- **No real files in agent-specific folders:** `.claude/`, `.codex/`, `.opencode/` and similar may contain only **relative symlinks** back into `.agents/`, for agents that don't discover `.agents/skills` by themselves. Example:
  ```bash
  mkdir -p .claude/skills
  ln -s ../../.agents/skills/<skill-name> .claude/skills/<skill-name>
  ```
- If you find a real skill file in an agent-specific folder, move it into `.agents/skills/` and replace it with a symlink.

## Current skills

| Skill | Use for |
| :--- | :--- |
| `.agents/skills/perun-inference/` | Any LLM or embedding call against the hackathon PERUN API (models, limits, determinism, troubleshooting). Read `SKILL.md` first; `reference.md` has the details. |

## Challenges

`challanges/<1-6>/challange.md` holds one summary per hackathon challenge. Each one is a brief, uniform summary: goal, judging, what is compared, deliverables, data, open questions. The organizers' raw material (decks, HTML) sits next to it in the same folder. Read the summary before working on a challenge. If you learn new facts (answers from mentors, new data), update its *Open questions* section.

## Secrets

- `LLM_API_KEY` lives only in `.env`, which is git-ignored. Never write keys into skills, docs, code or commits. `.env.example` lists the variable names.
