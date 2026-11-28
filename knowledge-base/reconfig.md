# `aicek reconfig`: proposing rules (stretch)

Rescans the codebase and proposes new entries for [aicek.yml](config-format.md). The owner accepts or rejects each one; accepted entries are written to the config, which then needs GATE-001 approval like any other config change. **After that no AI is involved.**

Proposals come from three sources. Each proposal shows its hit count on the repo and a few example hits.

## Implemented behaviour (`aicek/src/reconfig/`)
`aicek reconfig [at <commit>] [--draft "<prose>"]... [--accept <id>... | --accept-all]` reads the facts of the snapshot (working tree by default) and the config, and writes under `<output.dir>/reconfig/` (default `.aicek/reconfig/`):
- `proposals.json` (canonical JSON): `{version, input{mode,ref,treeHash}, proposals[], notProposed[]}`. A proposal has `id` (`policy:<name>` / `convention:<key>`), `kind`, `source` (`mined` | `drafted`), `name`, `support`, `opportunities`, `confidence` (support / opportunities, 3 decimals), `evidence` (`file:line` + note, sorted, capped at 10), `summary`, `entry` (the config entry), `yaml`, `ruleFiles` and, for drafts, `draft{prose,model,hits,explanation,notCovered}`.
- `proposed-aicek.yml`: the config plus every proposal, each marked with a `# PROPOSED by aicek reconfig (...)` comment ("drafted by LLM" for drafts). Other comments are kept.
- `rules/<name>.{yml,cjs}`: rule files, same relative path the entry's `rule:` points to.
`aicek.yml` is never touched except by `--accept`. Same snapshot + config gives byte-identical files (tested). Order: confidence, support, id. Already configured policies/names are not proposed again. Exit 0; 1 when a draft was rejected or an `--accept` id is unknown (then nothing is accepted).

**Mining rules now implemented** (constants in `mine.ts`):
- **Policy:** conditions with >= 2 atoms over typed fields, grouped by truth-table `equivalent()` (either polarity). A group in >= 2 functions becomes a proposal when one member is the sole return of an exported top-level function of <= 15 lines (complexity matches its `&&`/`||` count); ties go to the function with most callers. `used_by` = the other functions holding a copy plus every function that already calls it, labelled by function name. support = handlers, opportunities = functions deciding over the same atoms or calling the policy. A group with no such function goes to `notProposed`.
- **Layer (dependency-cruiser):** module = first two path segments. A has >= 3 source files, 0 imports A -> B, and B imports A from >= 2 files: proposes `layer-<a>-no-<b>`, rule file `rules/<name>.cjs` (forbidden rule, severity medium). Evidence = the reverse imports. At most 10.
- **Naming (ast-grep):** a directory with >= 5 exported functions where >= 90 % end in the same CamelCase token proposes `naming-<dir>-<token>` (severity low); the exceptions come first in the evidence.

**`--accept`** writes the chosen entries and their rule files into `aicek.yml` and the repo (comments kept, an existing rule file with other content is an error). It is an ordinary working-tree change, so GATE-001 holds it for review. The `.cjs` layer rules are executable JS the owner accepts by reviewing them.

**`--draft`** (repeatable): one PERUN call per prose rule (openai SDK, `LLM_API_KEY` / `LLM_BASE_URL` from the environment, `LLM_MODEL_FAST` = `gpt-oss-120b` by default, bare id, temperature 0, seed 1, strict `json_schema`, 5 retries). The answer is checked against a zod schema, then deterministically: the policy function and every `used_by` ref must exist in the facts; an ast-grep rule must parse and run with `ast-grep scan --rule` on the snapshot (hit count and locations become the evidence); a dependency-cruiser draft must be a JSON config (never executed JS) and run; the config with the entry must still load. A failing draft is reported in `notProposed` as `draft: <prose>` and written nowhere. Valid drafts are stored in `proposals.json` and survive later runs until accepted or deleted. Tests inject a fake client; the real API is only used by `scripts/reconfig-draft-smoke.sh`.

**Limits:** no PR-Miner co-occurrence rules, fix-history or reference-package mining yet; layers use a two-segment module notion; naming only looks at exported top-level functions; an existing policy is never extended with new handlers.

## 1. Mining (deterministic, no LLM)
Mining only counts facts. The gate itself uses only the frozen, accepted config.

1. **Facts** per function and class (the same ts-morph facts `verify` uses): calls, decorators, base classes, caught and thrown errors, imports, module path, name tokens.
2. **Implicit rules, PR-Miner style:** count which facts co-occur ("a function that has X also has Y"). Keep a rule with support ≥ 10 and confidence ≥ 90 %. Example: "handlers with `@auth` call `checkPermissions` (47/50)". Becomes CON-001.
3. **Named-policy candidates:** conditions that DUP-001 finds equivalent in several places become a proposed `policies` entry with the sites as `used_by`.
4. **Fix-history patterns, simplified Getafix** (later): normalise the before/after hunks of fix commits, group identical shapes; a shape seen N times becomes a candidate.
5. **Naming conventions, simplified NATURALIZE** (later): name statistics per kind of name; propose only where the project shows strong consensus.
6. **Ordering:** candidates are sorted by confidence, then support, then rule text, so the same repo always gives the same list.

Mined rules have many false positives, so the owner review is essential.

## 2. Reference package (by example)
The owner writes **one exemplary feature by hand** in `templates/feature/`, showing how everything else should be written. The tool derives rules from it.

1. **Roles.** `// @role` comments or a small `template.yaml` mark the parts: `entry` (handlers), `policy` (`canDispatch`), `repo` (persistence), `test` (accept/reject per policy).
2. **Facts from the template**, limited to the kinds we support:
   - Layout: a feature has `policy.ts`, handlers in `api/`, `portal/`, `batch/`, a test file per policy.
   - Dependencies: entry → policy and entry → repo allowed; entry → db not.
   - Call obligations: an entry calls a `policy` function before its side effect, with no inline condition on domain fields.
   - Naming: policy functions are `canX` or `isX`.
   - Tests: each policy has accept and reject cases.
3. **Generalised by role, not by name:** "every `entry` delegates to a `policy`" applies to every feature that matches the role globs.
4. **Self-test:** the template must pass its own rules, and a known-bad sample (Patch B) must fail.
5. **Evidence cites the template:**
   ```
   FAIL api.ts:42 (apiDispatch) CHG-002: entry does not delegate to a policy
        expected shape: templates/feature/api.ts:8 → canX(order)
   ```

Why it fits: the owner writes code, not YAML (the "project hygiene" from the owner meeting), and the template doubles as documentation and as context for agents.
Limits: only implemented fact kinds are derived; names and literals in the template must not become rules (roles and pruning handle that); one template per feature shape.
We found no tool that does this; prior art is in [research.md](research.md#rules-from-examples-prior-art).

## 3. Drafting from prose (optional LLM)
An LLM (PERUN, see `.agents/skills/perun-inference/`) drafts rules from the README, CONTRIBUTING, ADRs or the owner's notes. The organizers allow this.
1. A drafted rule carries good and bad example snippets, like Semgrep rule tests. It must flag the bad ones and pass the good ones.
2. It runs on the whole repo, and its hit count plus examples are shown to the owner.
3. The owner approves it; it is written to the config and frozen by the config hash.
4. Prose lines that couldn't become a check are listed, so the owner sees what isn't covered.
