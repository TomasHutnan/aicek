# aicek: a deterministic quality gate for AI-written code

Hackathon TelIT 2026 · challenge 4 "Green CI Lies".

AI often adds a second way to do something the project already does, and CI stays green.
`aicek verify main..HEAD` checks the diff against the repo's `aicek.yml` and prints one score, the findings by severity
(rule ID, `file:line`, why, cost, fix) and an exit code. No LLM is involved in the verdict.

Status: in development. Live status: [knowledge-base/roadmap.md](knowledge-base/roadmap.md#status).
- Commands and output: [knowledge-base/cli.md](knowledge-base/cli.md)
- Config format: [knowledge-base/config-format.md](knowledge-base/config-format.md)
- Everything else, and instructions for coding agents: [AGENTS.md](AGENTS.md)
