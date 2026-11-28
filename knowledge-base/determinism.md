# Determinism (30 of the judging points)

**Requirement:** the same code, config and tool versions give a byte-identical `.aicek/report.json`, and an irrelevant change
(rebase, reformat, file order, renamed local) gives the same findings and fingerprints.

## Why there is no LLM in `verify`
- **"Temperature 0 + seed" is not enough.** Inference servers batch requests, and GPU kernels give slightly different numbers per batch size, so server load changes outputs even at T=0. Batch-invariant kernels fix this only if you run the server ([Thinking Machines](https://thinkingmachines.ai/blog/defeating-nondeterminism-in-llm-inference/)). We don't control PERUN.
- **Code review specifically:** repeated identical review prompts at T=0 were still non-deterministic ([arXiv 2502.20747](https://arxiv.org/pdf/2502.20747)).
- **Our own test:** `gpt-oss-120b` with seed and T=0 gave 4/4 identical outputs; `deepseek-v4.1-flash` never repeated. A small sample on a hosted server whose model can change.
- **The literal requirement is easy** (cache the verdict by input hash). **The property that matters is stability** under irrelevant changes, and LLMs are weak there. Rule-based checks are not.
- LLMs are allowed only in `patch` and in the drafting step of `reconfig`. A dependency-cruiser rule on aicek itself forbids imports from `src/patch` and `src/reconfig` into the verify path.

## Mechanisms
| Threat | Where handled | Mechanism |
| :--- | :--- | :--- |
| File system or glob order | source, engine | Sort every path list byte-wise, never `localeCompare` |
| Parallel rule execution | engine | Results merged and sorted before numbering (severity → file → line → rule) |
| Line moves, reformatting, rebase | engine | Fingerprint = rule + symbol path + normalised code, never the line |
| Timestamps, absolute paths, hostnames | report | None in report.json; repo-relative paths with `/` |
| Tool upgrades | lockfile, Docker digest, `requires` | Exact pins; versions written into the report and the cache key |
| Flaky or ordered tests in the probe | probe | Single fork, fixed seed, no network, fresh copy per site |
| Locale and time zone | child-process wrapper | `LC_ALL=C`, `TZ=UTC`, `NO_COLOR` |
| Stale coverage | metrics | Coverage file hash recorded in the report |

- **Cache key:** blob hash + tool version + config hash.
- **Pinned toolchain:** exact versions in `package.json`, committed lockfile, `npm ci`, a Docker image referenced by digest for CI and judges.

## Proving it in the demo
- `verify --verify`: two runs in-process, same report hash.
- `aicek perturb main..B --runs 10`: the same diff 10× plus a reformatted, a rebased and a file-reordered variant. Every line shows the same findings and fingerprints.
- CI may compare its report hash with the one the developer got locally.
