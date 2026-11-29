# Determinism (30 of the judging points)

**Requirement:** the same code, config and tool versions give a byte-identical `.aicek/report.json`, and an irrelevant change
(rebase, reformat, file order, renamed local) gives the same decision: verdict, score and fingerprints.

## Why there is no LLM in `verify`
- **"Temperature 0 + seed" is not enough.** Inference servers batch requests, and GPU kernels give slightly different numbers per batch size, so server load changes outputs even at T=0. Batch-invariant kernels fix this only if you run the server ([Thinking Machines](https://thinkingmachines.ai/blog/defeating-nondeterminism-in-llm-inference/)). We don't control PERUN.
- **Code review specifically:** repeated identical review prompts at T=0 were still non-deterministic ([arXiv 2502.20747](https://arxiv.org/pdf/2502.20747)).
- **Our own test:** `gpt-oss-120b` with seed and T=0 gave 4/4 identical outputs; `deepseek-v4.1-flash` never repeated. A small sample on a hosted server whose model can change.
- **The literal requirement is easy** (cache the verdict by input hash). **The property that matters is stability** under irrelevant changes, and LLMs are weak there. Rule-based checks are not.
- LLMs are allowed only in `patch` and in the drafting step of `reconfig`. A dependency-cruiser rule on aicek itself forbids imports from `src/patch` and `src/reconfig` into the verify path.

## Two hashes
A reformat or rebase legitimately changes line numbers, the tree hash and code snippets, so the report hash **must** change on those variants. The report therefore prints two hashes:

| Hash | Over | Must match across |
| :--- | :--- | :--- |
| **Report hash** | The whole canonical `report.json` | Exact reruns on the same input (`--verify`, the 10× part of `perturb`) |
| **Decision hash** | Verdict, score (`base`, `head`, `delta`, `formula`; not `coverage`), and the sorted multiset of (rule, severity, fingerprint) | Every `perturb` variant: reformatted, rebased, file-reordered, local renamed |

## Mechanisms
| Threat | Where handled | Mechanism |
| :--- | :--- | :--- |
| File system or glob order | source, engine | Sort every path list byte-wise, never `localeCompare` |
| Parallel rule execution | engine | Results merged and sorted before numbering (severity → file → line → rule) |
| Line moves, reformatting, rebase | engine | Fingerprint = rule + symbol path + normalised code + occurrence ordinal, never the line |
| Timestamps, absolute paths, hostnames | report | None in report.json; repo-relative paths with `/` |
| Tool upgrades | lockfile, Docker digest, `requires` | Exact pins; versions written into the report |
| Stale facts | facts | Facts are cached per **whole snapshot**, never per file (types and call edges cross files). Key: tree hash (directory) + sha256 of [format, aicek version, TypeScript, ts-morph, hash of the extractor's own source, `node_modules/.package-lock.json` hash or `none`, analysed file list]. Any change gives a new key; no lockable `node_modules` record means no caching. Entries are `sha256\nbody`, written by temp file + rename, and validated on read (hash, key, tree hash, shape); a bad entry is a miss and is rebuilt. `Facts.snapshot.ref` is not stored, it is set from the current run. The cache lives under `$TMPDIR/aicek`, outside the repo, so a PR cannot plant an entry. In a shared TMPDIR the root is created 0700 and both it and `<treeHash>` must be real directories owned by this user without group/other write; entries are opened with O_NOFOLLOW and must be regular files of at most 64 MB (`util/cache-dir.ts`); otherwise the cache is skipped (a miss, nothing written, report unchanged). `--verify`'s second run bypasses the cache, so it compares a cached run with a fresh extraction. Report bytes cannot show whether the cache was hit (tested: cold, warm, cache-off and corrupted-entry runs are byte-identical) |
| Flaky or ordered tests | probe, coverage | `--pool=forks --maxWorkers=1 --no-file-parallelism`, no `--sequence.shuffle`, fresh copy per site, JSON via `--outputFile` |
| Network | child processes | Binaries from `node_modules/.bin`, never `npx`; the CI job runs `npm ci` *before* verify, verify itself never fetches |
| Locale and time zone | child-process wrapper | `LC_ALL=C`, `TZ=UTC`, `NO_COLOR` |
| Coverage cache | metrics | The **base** side's successful run is cached (`coverage-<key>.json`, same layout and validation as facts; the stored LCOV is the canonical form and must reproduce its `lcovHash`). Key: tree hash + aicek version + node version + `node_modules/.package-lock.json` hash + coverage command and lcov path. Failures and timeouts are never cached; head is never cached |
| Coverage that differs per machine | metrics | aicek runs `coverage.command` in each snapshot itself; the LCOV hash goes into the report |

**Pinned toolchain:** exact versions in `package.json`, committed lockfile, `npm ci`, and the aicek Docker image referenced by digest ([architecture.md](architecture.md#delivery-docker-and-the-demo-repo)).

## Proving it in the demo
- `verify --verify`: two runs in-process, same report hash.
- `aicek perturb main..patch-b --runs 10` (each run a fresh process, each variant a separate temp repo; details in [cli.md](cli.md)): 10 identical report hashes, then the variants with different report hashes but **the same decision hash on every line**. The slide explains why both are right.
- The CI run in the demo repo prints the same decision hash as the local run.

**Measured (2026-11-28, demo `main..patch-b`, `--runs 3`):** reruns share report hash `44dbfa12f79b…`; reformatted, rebased, reordered and renamed variants each have their own report hash and input head SHA; every row has decision hash `02c24209b560…`. No nondeterminism found.

**Limits of perturb:** transforms touch only the TS files the range changes; variants are re-committed trees, not the user's real SHAs; the renamed variant renames every local in those files (not only inside changed functions); the reorder variant only reverses top-level function declarations (files with overloads are skipped).

**No-op variants fail perturb.** A variant whose tree hashes equal the original's on both sides (e.g. the changed files have nothing to reformat or rename) proves nothing. Its row shows `✗ variant changed nothing`, `effective` is false in `perturb.json`, `variantsEffective` is false and the exit code is 1, even when all hashes match.
