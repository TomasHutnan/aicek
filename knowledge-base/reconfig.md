# `aicek reconfig`: proposing rules (stretch)

Rescans the codebase and proposes new entries for [aicek.yml](config-format.md). The owner accepts or rejects each one; accepted entries are written to the config, which then needs GATE-001 approval like any other config change. **After that no AI is involved.**

Proposals come from three sources. Each proposal shows its hit count on the repo and a few example hits.

## Implemented behaviour (`aicek/src/reconfig/`)
`aicek reconfig [at <commit>] [--draft "<prose>"]... [--accept <id>... | --accept-all]` reads the facts of the snapshot (working tree by default) and the config, and writes under `<output.dir>/reconfig/` (default `.aicek/reconfig/`):
- `proposals.json` (canonical JSON): `{version, input{mode,ref,treeHash}, proposals[], notProposed[], dismissed[]}` (`notProposed` entries are `{site, reason, id?}`). A proposal has `id` (`policy:<name>` / `convention:<key>` / `experiment:<policy>`), `kind`, `source` (`mined` | `drafted`), `name`, `support`, `opportunities`, `confidence` (support / opportunities, 3 decimals), `evidence` (`file:line` + note, sorted, capped at 10), `summary`, `entry` (the config entry), `yaml`, `ruleFiles`, `testFile` (experiment drafts) and, for drafts, `draft{prose,model,hits,explanation,notCovered}`.
- `proposed-aicek.yml`: the config plus every proposal, each marked with a `# PROPOSED by aicek reconfig (...)` comment ("drafted by LLM" for drafts). Other comments are kept.
- `rules/<name>.{yml,cjs}`: rule files, same relative path the entry's `rule:` points to.
`aicek.yml` is never touched except by `--accept`. Same snapshot + config gives byte-identical files (tested). Order: confidence, support, id. Already configured policies/names are not proposed again. Exit 0; 1 when a draft was rejected or an `--accept` id is unknown (then nothing is accepted).

**Mining rules now implemented** (constants in `mine.ts`):
- **Policy:** conditions with >= 2 atoms over typed fields, grouped by truth-table `equivalent()` (either polarity). A group in >= 2 functions becomes a proposal when one member is the sole return of an exported top-level function of <= 15 lines (complexity matches its `&&`/`||` count); ties go to the function with most callers. `used_by` = the other functions holding a copy plus every function that already calls it, labelled by function name. support = handlers, opportunities = functions deciding over the same atoms or calling the policy. A group with no such function goes to `notProposed`.
- **Layer (dependency-cruiser):** module = first two path segments. A has >= 3 source files, 0 imports A -> B, and B imports A from >= 2 files: proposes `layer-<a>-no-<b>`, rule file `rules/<name>.cjs` (forbidden rule, severity medium). Evidence = the reverse imports. At most 10.
- **Naming (ast-grep):** a directory with >= 5 exported functions where >= 90 % end in the same CamelCase token proposes `naming-<dir>-<token>` (severity low); the exceptions come first in the evidence.

**Near-miss ids:** each `notProposed` entry of a mined near-miss has `id: near-miss:<hex>`: the first 12 hex of sha256 over the group's canonical text, `ATOMS\n<sorted atoms joined by \n>\nTABLE\n<truth table bits>`, where the table is the group's truth table over its sorted atoms (the lexicographically smaller of the table and its complement, so both polarities of a copy give one id). It uses neither file paths nor line numbers nor the formatting of the code, so moving, reformatting or reordering files keeps the id. If two different groups share the 12-hex prefix, all ids lengthen to the shortest unique prefix (like the witness file names); an older dismissal with the short form then shows as stale. Rejected drafts (`draft: ...`) have no `id`; they are not dismissible.

## Dismissing
`aicek reconfig --dismiss <id>... --reason "<text>"` mutes proposals and notes the owner has decided against, so they stop repeating.
- Every id must exist in the current run's `proposals` or `notProposed`; an unknown id exits 1 and writes nothing to `aicek.yml` (like `--accept`). `--reason` is required with `--dismiss` and must be non-empty; `--dismiss` together with `--accept` / `--accept-all` for the same id is a usage error (exit 2).
- The entries go into `aicek.yml` under `reconfig.dismissed` ([config-format.md](config-format.md#reconfig)), appended and then sorted by `id`; comments and the rest of the file are kept. It is an ordinary working-tree change that GATE-001 holds for review. An id that is already dismissed is a no-op with a note on stderr (its stored reason is kept).
- Later runs leave dismissed proposals out of `proposals`, `proposed-aicek.yml` and `rules/`, and dismissed near-misses out of `notProposed`. `proposals.json` gets `dismissed: [{id, reason, present}]` sorted by id; `present` is false when the id was not found in this run. The terminal prints `N dismissed (aicek.yml → reconfig.dismissed)` and, for every dismissed id that is no longer found, `stale dismissal: <id> (no longer found; remove it from aicek.yml)`. Nothing is hidden silently. `--show-dismissed` also lists each dismissed id with its reason.
- Deterministic and LLM-free: same snapshot + config give byte-identical outputs. `verify` ignores the section entirely (the config hash excludes it). A stored draft that is dismissed is not kept in `proposals`.

**`--accept`** writes the chosen entries and their rule files into `aicek.yml` and the repo (comments kept, an existing rule file with other content is an error). It is an ordinary working-tree change, so GATE-001 holds it for review. The `.cjs` layer rules are executable JS the owner accepts by reviewing them.

**`--draft`** (repeatable): one PERUN call per prose rule (openai SDK, `LLM_API_KEY` / `LLM_BASE_URL` from the environment, `LLM_MODEL_FAST` = `gpt-oss-120b` by default, bare id, temperature 0, seed 1, strict `json_schema`, 5 retries). The answer is checked against a zod schema, then deterministically: the policy function and every `used_by` ref must exist in the facts; an ast-grep rule must parse and run with `ast-grep scan --rule` on the snapshot (hit count and locations become the evidence); a dependency-cruiser draft must be a JSON config (never executed JS) and run; the config with the entry must still load. A failing draft is reported in `notProposed` as `draft: <prose>` and written nowhere. Valid drafts are stored in `proposals.json` and survive later runs until accepted or deleted. Tests inject a fake client; the real API is only used by `scripts/reconfig-draft-smoke.sh`.

**`--draft-experiment <policy> "<prose of the next requirement>"`** (repeatable; `canDispatch "every order needs a shipping label"`) drafts the policy's `experiment` block: the LLM returns `{requirement, testFile{path,content}, explanation}` (same client settings as `--draft`). The prompt carries the prose, the policy source and the type files it imports, the decision fields, every `used_by` handler (label, ref, signature line, whether it calls the policy), the test globs, an existing test fixture helper (a test/fixture-like `.ts` file exporting `make*`/`create*`/`build*`, at most 2) and the example shape of a `.req.ts` file. Nothing it says is trusted; all of this must hold, else the draft goes to `notProposed` as `draft-experiment: <policy>: <prose>` with the reason:
1. the policy exists, has no `experiment` yet, has handlers and a single-return body; `requirement` contains `$subject`, parses as ONE TypeScript expression, and binding it at the policy site (probe `Injector`: same direction/diagnostics logic as CHG-003) adds no type error;
2. the test path is canonical, repo-relative, ends in `.req.ts`, has no glob characters, matches neither the config `tests` globs nor `source`, and doesn't exist;
3. the file loads and has tests under every `used_by` label and no other top-level describe (run in a throwaway copy of the snapshot with the probe's `runRequirementTests`);
4. sanity (probe.md step 0): on the unmodified snapshot every entry point FAILS; after injecting the requirement at the policy site every entry point that delegates to the policy PASSES (and at least one delegates), so the tests really test the requirement.
A valid draft is a proposal `experiment:<policy>` (`kind: "experiment"`, `entry` = `{requirement, tests}`, `testFile` = path + content, "drafted by LLM"). `proposed-aicek.yml` shows the entry under the policy; the test file is stored under `<output.dir>/reconfig/files/<path>`. `--accept experiment:<policy>` writes the entry into `aicek.yml` and the test file into the repo through the same guards as rule files (canonical `.req.ts` path, no symlink on the way, never overwrites an existing file). Both are ordinary working-tree changes: GATE-001 protects `aicek.yml` and every file it references, so the new test file is in the protected set automatically and the change is held for review. Tests: `aicek/test/reconfig/experiment.test.ts` (fake client, demo patch-a).
Limits: duplicate describes with the same label can't be told apart from one; the delegation check follows the policy's resolved calls (MAX_HOPS); a draft is only validated against the snapshot it was drafted on.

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
