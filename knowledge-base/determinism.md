# Determinism (30 of the judging points)

**Requirement:** the same code, config and tool versions give a byte-identical `.aicek/report.json`, and an irrelevant change (rebase, reformat, file order, renamed local) gives the same decision: verdict, score and fingerprints.

## Why there is no LLM in `verify`
- **"Temperature 0 + seed" is not enough.** Inference servers batch requests and GPU kernels give slightly different numbers per batch size, so server load changes outputs even at T=0 ([Thinking Machines](https://thinkingmachines.ai/blog/defeating-nondeterminism-in-llm-inference/)). We don't control PERUN.
- **Code review specifically:** repeated identical review prompts at T=0 were still non-deterministic ([arXiv 2502.20747](https://arxiv.org/pdf/2502.20747)).
- **Our own test:** `gpt-oss-120b` with seed and T=0 gave 4/4 identical outputs; `deepseek-v4.1-flash` never repeated. A small sample on a hosted model that can change.
- The literal requirement is easy (cache the verdict by input hash). **The property that matters is stability** under irrelevant changes, and LLMs are weak there.
- LLMs appear only in `patch` and in `reconfig` drafting. A dependency-cruiser rule on aicek itself forbids imports from `src/patch` and `src/reconfig` (and the OpenAI client) into the verify path.

## Two hashes
A reformat or rebase legitimately changes line numbers, the tree hash and snippets, so the report hash **must** change on those variants. The report prints two hashes:

| Hash | Over | Must match across |
| :--- | :--- | :--- |
| **Report hash** | The whole canonical `report.json` | Exact reruns on the same input (`--verify`, the exact rows of `perturb`) |
| **Decision hash** | Verdict, score (`base`, `head`, `delta`, `formula`; not `coverage` or `terms`), and the sorted multiset of (rule, severity, fingerprint) | Every `perturb` variant: reformatted, rebased, file-reordered, local renamed |

## Mechanisms
| Threat | Mechanism |
| :--- | :--- |
| File system or glob order | Sort every path list byte-wise, never `localeCompare` |
| Parallel rule execution | Results merged and sorted before numbering (severity → file → line → rule) |
| Line moves, reformatting, rebase | Fingerprint = rule + symbol path + normalised code + ordinal, never the line |
| Timestamps, absolute paths, hostnames | None in `report.json`; repo-relative paths with `/` |
| Tool upgrades | Exact pins, lockfile, image by digest, `requires`; versions written into the report |
| Stale facts | Facts cached per **whole snapshot**, never per file (types and call edges cross files). Key: tree hash + sha256 of [format, aicek version, TypeScript, ts-morph, extractor source hash, `node_modules/.package-lock.json` hash, file list]; no lockable `node_modules` record means no caching. Entries are `sha256\nbody`, written by temp file + rename and validated on read; a bad entry is a miss. The cache lives under `$TMPDIR/aicek`, outside the repo (a PR can't plant an entry), in a 0700 directory owned by this user, opened with `O_NOFOLLOW`, regular files up to 64 MB; otherwise skipped. `--verify`'s second run bypasses it. Tested: cold, warm, cache-off and corrupted-entry runs are byte-identical |
| Flaky or ordered tests | `--pool=forks --maxWorkers=1 --no-file-parallelism`, no shuffle, fresh copy per site, JSON via `--outputFile` |
| Network | Binaries from `node_modules/.bin`, never `npx`; CI runs `npm ci` *before* verify, verify never fetches |
| Locale and time zone | Child-process wrapper sets `LC_ALL=C`, `TZ=UTC`, `NO_COLOR` |
| Coverage that differs per machine | aicek runs `coverage.command` in each snapshot itself; the LCOV hash goes into the report. The **base** side's successful run is cached (keyed by tree hash, versions, `node_modules` lock hash, command); failures are never cached, head never |

**Pinned toolchain:** exact versions in `package.json`, committed lockfile, `npm ci`, the image referenced by digest ([architecture.md](architecture.md#delivery-docker-and-the-demo-repo)).

## Proving it in the demo
- `verify --verify`: two runs in-process, same report hash.
- `aicek perturb main..patch-b --runs 10`: 10 identical report hashes, then the variants with different report hashes but **the same decision hash on every line**. The slide explains why both are right.
- The CI run in the demo repo prints the same decision hash as the local run.
- **Measured (2026-11-28, `main..patch-b`, `--runs 3`):** reruns share one report hash; the four variants each have their own; every row has the same decision hash. No nondeterminism found.
- **Human-visible version:** `patch-b-restyled` is patch B's mistake written by a "different author" (other names, shapes, comments, about 4 times the lines) and gives the same findings, score and decision hash; asserted in `aicek/test/engine/e2e.test.ts`, branch in [roadmap.md](roadmap.md#demo-setup).
- **Evidence, `aicek perturb main..patch-b --runs 3 --no-tests --plain`, run on a fresh demo repo for these notes:**

  | run | variant | verdict | score | report hash | decision hash |
  | :--- | :--- | :--- | :--- | :--- | :--- |
  | 1-3 | exact rerun | FAIL | 36 | f0cc6e6c9524 (all three) | 02c24209b560 |
  | 4 | reformatted | FAIL | 36 | 19ca0e283909 | 02c24209b560 |
  | 5 | rebased onto a newer base | FAIL | 36 | 8a3f31ef7db4 | 02c24209b560 |
  | 6 | files and functions reordered | FAIL | 36 | 8fdaa27c08b7 | 02c24209b560 |
  | 7 | local variables renamed | FAIL | 36 | 1fb7e201c15a | 02c24209b560 |

  The report hash must differ on variants (lines and SHAs move); the decision hash (verdict, score, rule + severity + fingerprint multiset) must not. The three summary lines print `yes`.
- **Limits of perturb:** transforms touch only the TS files the range changes; variants are re-committed trees, not the user's real SHAs; the rename variant renames every local in those files; the reorder variant only reverses top-level function declarations (files with overloads are skipped). A variant that changes nothing fails the run, since it proves nothing.
