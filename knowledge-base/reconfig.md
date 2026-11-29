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
- **Layer (dependency-cruiser):** module = first two path segments. A has >= 3 source files, no imports A → B, and B imports A from >= 2 files. All such B of one A become **one** proposal `layer-<a>-no-<b>[-<b2>…]` (up to 3 names, else `layer-<a>-no-<n>-modules`; severity medium); at most 10. Type-only imports count as imports (stricter, still true).
- **Siblings (dependency-cruiser):** a *family* is a directory (>= 2 segments) with >= 3 subdirectories that hold source files (`src/middleware/<name>/`, `src/adapter/<runtime>/`). Children that a sibling imports are *shared* (`router/utils`) and left out. When the rest are >= 3 and shared ones are <= 25 % of the children, it proposes `siblings-<dir>-independent`: no child imports another (`pathNot: $1` capture; without shared children the regex covers future children, else it lists the independent ones); support = independent children, confidence = share of all children; at most 6.
- **Test files:** a layer or sibling rule gets `from.pathNot` for the config's `tests` globs when tests sit under its scope, because `verify` scans every file of `source`. The globs become short regexes (`globToRegex`); dependency-cruiser rejects picomatch's own as "unsafe" and `verify` would only report the rule as not checked.
- **Naming (ast-grep):** per directory, and per *file name across the children of a family* (`src/adapter/*/conninfo.ts`, `src/router/*/router.ts`, >= 3 children). Functions: >= 5 exported (declarations and `export const f = () =>`) where >= 90 % end in the same CamelCase token proposes `naming-<where>-<token>` (low); exceptions come first in the evidence. Classes: >= 3 that all (100 %) share a last token (medium, `type_identifier` in `class_declaration`). A token equal to a directory segment (`getCookie` in `cookie/`) says nothing and is skipped. Not proposed when a convention's rule file already covers the place and token.
- **Near-miss ids:** a `notProposed` mined near-miss has `id: near-miss:<hex>`, 12 hex of sha256 over the group's sorted atoms and truth table (smaller of table and complement, so both polarities match). No paths, lines or formatting go in, so moving or reformatting keeps the id.

Mined rules have false positives, so the owner review is essential.

## Mined on Hono
Hono 4.13.23 (278 files under `src/`), config with only `source`/`tests`. Every rule was run with `verify` on the unmodified tree (0 findings) and again after planting a violation (it fires). No policy: Hono has no repeated multi-atom condition with a small exported function.

| Proposal | Support | Verdict |
| :--- | :--- | :--- |
| `layer-utils-no-6-modules` | 28 files | True: `utils/` imports none of adapter, client, jsx, middleware, router, validator. It does import `helper/` (not proposed) |
| `layer-middleware-no-adapter` | 36 | True; adapters import middleware (`serve-static`), never the reverse |
| `layer-helper-no-adapter-middleware` | 25 | True |
| `layer-router-no-middleware-preset` | 16 | True |
| `layer-client-no-helper` | 5 | True, thin (5 files) |
| `siblings-middleware-independent` | 27 of 27 | True, the central Hono rule |
| `siblings-adapter-independent` | 9 of 9 | True |
| `siblings-router-independent` | 5 of 5 | True |
| `siblings-helper-independent` | 13 of 14 | True; `helper/html` is shared and left out |
| `naming-router-router-router` | 5 classes | True: `src/router/*/router.ts` classes end in `Router` |
| `naming-adapter-conninfo-info` | 8 functions | True: every adapter exports `getConnInfo` |
| `naming-adapter-aws-lambda-processor` | 5 classes | True, local |
| `naming-jsx-node` | 3 classes | True, local |

Before the change the first-two-segment mining gave 13 proposals: five `layer-utils-no-<x>` (a sixth, adapter, was cut by the cap of 10) and two `layer-helper-no-<x>` rules that say one thing each, no sibling rule at all, `naming-helper-cookie-cookie` (noise: the directory is named cookie) and a rule set that failed on Hono's own `*.test.ts` files (tests import across modules). Not found, because they are not expressible: "every adapter exports `handle`" (an export-presence rule) and "adapters do not import middleware" (false on Hono). Nothing proposed was wrong.

## Dismissing
`--dismiss <id>... --reason "<text>"` mutes proposals and near-misses the owner decided against. The ids must exist in the current run (else exit 1, nothing written); the reason is required. They are appended to `reconfig.dismissed` in `aicek.yml` ([config-format.md](config-format.md#reconfig)), sorted by id, an ordinary change held by GATE-001. Later runs leave them out and print `N dismissed`, plus `stale dismissal: <id>` for ones no longer found; nothing is hidden silently. `--show-dismissed` lists them with reasons. `verify` ignores the section.

## Accepting
`--accept` writes the chosen entries and their rule files into `aicek.yml` and the repo (comments kept; an existing rule file with other content is an error). The `.cjs` layer rules are executable JS that the owner accepts by reading them.

## Drafting from prose (optional LLM)
`--draft "<prose>"` (repeatable): one PERUN call per prose rule (openai SDK, `LLM_API_KEY` / `LLM_BASE_URL` from the environment, `LLM_MODEL_FAST` default `gpt-oss-120b`, bare id, temperature 0, fixed seed, strict `json_schema`, 5 retries). Nothing the model says is trusted: the answer must pass a zod schema, the policy function and every `used_by` ref must exist in the facts, an ast-grep rule must parse and run (its hit count and locations become the evidence), a dependency-cruiser draft must be a JSON config (never executed JS), and the config with the entry must still load. A failing draft goes to `notProposed` as `draft: <prose>` and is written nowhere; valid drafts are stored in `proposals.json` until accepted or deleted. Tests inject a fake client; the real API is used only by `scripts/reconfig-draft-smoke.sh`.

### Drafting an experiment
`--draft-experiment <policy> "<next requirement>"` drafts the policy's `experiment` block: the LLM returns `{requirement, testFile{path,content}, explanation}` from the prose, the policy source, its imported types, the handlers and an existing fixture helper. It becomes the proposal `experiment:<policy>` only if all hold: the requirement contains `$subject`, parses as one expression and adds no type error at the policy site; the test path is a canonical new `.req.ts` outside the `tests` and `source` globs; the file has tests under every `used_by` label and no other top-level describe; and the probe's sanity check passes: every entry point **fails** on the unmodified snapshot and every delegating entry point **passes** once the requirement is injected ([probe.md](probe.md#algorithm)). `--accept experiment:<policy>` writes the entry and the test file; GATE-001 protects both automatically.

## Not built
Co-occurrence mining (CON-001, [rules.md](rules.md#planned-not-implemented)) and a reference-package approach (derive rules by role from one hand-written exemplar feature; we found no tool that does this, [research.md](research.md#rules-from-examples-prior-art)). An existing policy is never extended with new handlers.
