#!/usr/bin/env bash
# Manual smoke test: `aicek reconfig --draft` against the real PERUN API. Not part of the tests.
# Needs LLM_API_KEY in the environment (e.g. `set -a; . .env; set +a`); the key is never printed.
set -euo pipefail
: "${LLM_API_KEY:?set LLM_API_KEY in the environment first}"
root="$(cd "$(dirname "$0")/.." && pwd)"
tmp="$(mktemp -d)"; trap 'rm -rf "$tmp"' EXIT
"$root/scripts/make-demo-repo.sh" "$tmp/repo" >/dev/null
cd "$tmp/repo"
# vitest for the experiment runs: link the demo's pinned install (npm ci --ignore-scripts in demo/base)
[[ -d "$root/demo/base/node_modules" ]] && ln -s "$root/demo/base/node_modules" node_modules
git checkout -q patch-a
# Experiment case: drop the demo's own experiment, then let the model draft one (the key is never printed).
sed -i '/^    experiment:$/,/^      tests: /d' aicek.yml
if node "$root/aicek/dist/cli.js" reconfig --draft-experiment canDispatch "every order needs a shipping label" --json >"$tmp/exp.json" 2>"$tmp/exp-err.txt" \
   && grep -q '"kind": "experiment"' "$tmp/exp.json"; then
  echo "reconfig-draft-smoke (experiment): OK"
else
  echo "reconfig-draft-smoke (experiment): FAILED"; sed 's/sk-[A-Za-z0-9_-]*/sk-***/g' "$tmp/exp-err.txt" | head -5; exit 1
fi
git checkout -q -- aicek.yml
git checkout -q patch-b
if node "$root/aicek/dist/cli.js" reconfig --draft "orders can only be dispatched through canDispatch" --json >"$tmp/out.json" 2>"$tmp/err.txt" \
   && grep -q '"source": "drafted"' "$tmp/out.json"; then
  echo "reconfig-draft-smoke: OK"
else
  echo "reconfig-draft-smoke: FAILED"; sed 's/sk-[A-Za-z0-9_-]*/sk-***/g' "$tmp/err.txt" | head -5; exit 1
fi
