# `aicek reconfig`: proposing rules

Rescans the codebase and proposes new entries for [aicek.yml](config-format.md). The owner accepts or rejects each one; accepted entries are written to the config, which then needs GATE-001 approval like any other config change. **After that no AI is involved.** Code: `aicek/src/reconfig/`.

`aicek reconfig [at <commit>] [--draft "<prose>"]... [--draft-experiment <policy> "<prose>"] [--accept <id>... | --accept-all] [--dismiss <id>... --reason "<text>"] [--show-dismissed]` reads the snapshot's facts and the config and writes under `<output.dir>/reconfig/`:
- `proposals.json` (canonical): `proposals[]` (each with `id` = `policy:<name>` / `convention:<key>` / `experiment:<policy>`, `source` mined or drafted, `support`, `opportunities`, `confidence`, `evidence` as `file:line` + note, the config `entry`, rule files), `notProposed[]` (`{site, reason, id?}`) and `dismissed[]`.
- `proposed-aicek.yml`: the config plus every proposal, each marked `# PROPOSED by aicek reconfig`.
- `rules/<name>.{yml,cjs}`: rule files at the path the entry's `rule:` points to.

`aicek.yml` is touched only by `--accept` and `--dismiss`. Same snapshot + config gives byte-identical files. Order: confidence, support, id. Exit 0; 1 when a draft was rejected or an id is unknown (then nothing is accepted).

## 1. Mining (deterministic, no LLM)
Mining only counts facts; the gate itself uses only the accepted config. Constants live in `mine.ts`.
- **Policy:** conditions with >= 2 atoms over typed fields, grouped by truth-table equivalence (either polarity). A group in >= 2 functions becomes a proposal when one member is the sole return of an exported top-level function of <= 15 lines (ties: most callers). `used_by` = the other functions holding a copy plus every function that already calls it. A group with no such function goes to `notProposed`.
- **Layer (dependency-cruiser):** module = first two path segments. A has >= 3 source files, no imports A → B, and B imports A from >= 2 files: proposes `layer-<a>-no-<b>` with a `.cjs` forbidden-rule file (severity medium); at most 10.
- **Naming (ast-grep):** a directory with >= 5 exported functions where >= 90 % end in the same CamelCase token proposes `naming-<dir>-<token>` (low); exceptions come first in the evidence.
- **Near-miss ids:** a `notProposed` mined near-miss has `id: near-miss:<hex>`, 12 hex of sha256 over the group's sorted atoms and truth table (smaller of table and complement, so both polarities match). No paths, lines or formatting go in, so moving or reformatting keeps the id.

Mined rules have false positives, so the owner review is essential.

## Dismissing
`--dismiss <id>... --reason "<text>"` mutes proposals and near-misses the owner decided against. The ids must exist in the current run (else exit 1, nothing written); the reason is required. They are appended to `reconfig.dismissed` in `aicek.yml` ([config-format.md](config-format.md#reconfig)), sorted by id, an ordinary change held by GATE-001. Later runs leave them out and print `N dismissed`, plus `stale dismissal: <id>` for ones no longer found; nothing is hidden silently. `--show-dismissed` lists them with reasons. `verify` ignores the section.

## Accepting
`--accept` writes the chosen entries and their rule files into `aicek.yml` and the repo (comments kept; an existing rule file with other content is an error). The `.cjs` layer rules are executable JS that the owner accepts by reading them.

## Drafting from prose (optional LLM)
`--draft "<prose>"` (repeatable): one PERUN call per prose rule (openai SDK, `LLM_API_KEY` / `LLM_BASE_URL` from the environment, `LLM_MODEL_FAST` default `gpt-oss-120b`, bare id, temperature 0, fixed seed, strict `json_schema`, 5 retries). Nothing the model says is trusted: the answer must pass a zod schema, the policy function and every `used_by` ref must exist in the facts, an ast-grep rule must parse and run (its hit count and locations become the evidence), a dependency-cruiser draft must be a JSON config (never executed JS), and the config with the entry must still load. A failing draft goes to `notProposed` as `draft: <prose>` and is written nowhere; valid drafts are stored in `proposals.json` until accepted or deleted. Tests inject a fake client; the real API is used only by `scripts/reconfig-draft-smoke.sh`.

### Drafting an experiment
`--draft-experiment <policy> "<next requirement>"` drafts the policy's `experiment` block: the LLM returns `{requirement, testFile{path,content}, explanation}` from the prose, the policy source, its imported types, the handlers and an existing fixture helper. It becomes the proposal `experiment:<policy>` only if all hold: the requirement contains `$subject`, parses as one expression and adds no type error at the policy site; the test path is a canonical new `.req.ts` outside the `tests` and `source` globs; the file has tests under every `used_by` label and no other top-level describe; and the probe's sanity check passes: every entry point **fails** on the unmodified snapshot and every delegating entry point **passes** once the requirement is injected ([probe.md](probe.md#algorithm)). `--accept experiment:<policy>` writes the entry and the test file; GATE-001 protects both automatically.

## Not built (ideas)
- **Co-occurrence mining (PR-Miner style):** "a function that has X also has Y" with support >= 10 and confidence >= 90 % becomes CON-001. Fix-history mining (Getafix) and naming statistics (NATURALIZE) would follow.
- **Reference package:** the owner writes one exemplary feature in `templates/feature/`, roles are marked (`entry`, `policy`, `repo`, `test`), and the tool derives layout, dependency, call-obligation and naming rules by role, self-tested on the template and a known-bad sample, with evidence citing the template. We found no tool that does this ([research.md](research.md#rules-from-examples-prior-art)).
- An existing policy is never extended with new handlers; layers use a two-segment module notion; naming looks only at exported top-level functions.
