#!/usr/bin/env bash
# Manual smoke test: `aicek reconfig --draft` against the real PERUN API. Not part of the tests.
# Needs LLM_API_KEY in the environment (e.g. `set -a; . .env; set +a`); the key is never printed.
set -euo pipefail
: "${LLM_API_KEY:?set LLM_API_KEY in the environment first}"
root="$(cd "$(dirname "$0")/.." && pwd)"
tmp="$(mktemp -d)"; trap 'rm -rf "$tmp"' EXIT
"$root/scripts/make-demo-repo.sh" "$tmp/repo" >/dev/null
cd "$tmp/repo"
git checkout -q patch-b
if node "$root/aicek/dist/cli.js" reconfig --draft "orders can only be dispatched through canDispatch" --json >"$tmp/out.json" 2>"$tmp/err.txt" \
   && grep -q '"source": "drafted"' "$tmp/out.json"; then
  echo "reconfig-draft-smoke: OK"
else
  echo "reconfig-draft-smoke: FAILED"; sed 's/sk-[A-Za-z0-9_-]*/sk-***/g' "$tmp/err.txt" | head -5; exit 1
fi
