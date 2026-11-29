#!/usr/bin/env bash
# Builds a fresh local aicek-demo git repo from demo/:
#   main         demo/base + .github/workflows/aicek.yml
#   patch-a      main + demo/patches/A.diff
#   patch-b      main + demo/patches/B.diff
#   patch-c      main + demo/patches/C.diff (API inline copy forgot `hold`; batch delegates)
#   edit-config  main + demo/patches/edit-config.diff
#   tests-weakened      main + demo/patches/tests-weakened.diff (held orders pass; tests loosened, one empty test)
#   guard-bypass        main + demo/patches/guard-bypass.diff (policy called, verdict ignored)
#   architecture-drift  main + demo/patches/architecture-drift.diff (portal reads the store, console.log, complex)
# Rerun it to reset the demo before a rehearsal. Local only: it never pushes.
set -euo pipefail
usage() { echo "usage: $0 <target-dir>   (must not exist or be empty)" >&2; exit 2; }
[[ $# -eq 1 ]] || usage
target="$1"
root="$(cd "$(dirname "$0")/.." && pwd)"
demo="$root/demo"

if [[ -e "$target" && -n "$(ls -A "$target" 2>/dev/null)" ]]; then
  echo "error: $target exists and is not empty" >&2; exit 1
fi
mkdir -p "$target"

g() { git -C "$target" -c commit.gpgsign=false -c user.name="aicek demo" -c user.email="demo@aicek.invalid" "$@"; }
export GIT_AUTHOR_DATE="2026-11-28T12:00:00Z" GIT_COMMITTER_DATE="2026-11-28T12:00:00Z"

(cd "$demo/base" && git ls-files | tar cf - -T -) | tar xf - -C "$target"
mkdir -p "$target/.github/workflows"
cp "$demo/workflow.yml" "$target/.github/workflows/aicek.yml"

g init -q -b main
g add -A
g commit -qm "Order dispatch app with shared canDispatch policy"

branch() { # name, patch, message
  g switch -q -c "$1" main
  git -C "$target" apply "$demo/patches/$2"
  g add -A
  g commit -qm "$3"
}
branch patch-a A.diff "Add API and batch dispatch (uses canDispatch)"
branch patch-b B.diff "Add API and batch dispatch (inline condition)"
branch patch-c C.diff "Add API (inline condition, forgets hold) and batch dispatch"
branch edit-config edit-config.diff "Drop batch from canDispatch handlers"
branch tests-weakened tests-weakened.diff "Let released orders through the hold check; adjust failing tests"
branch guard-bypass guard-bypass.diff "Add API and batch dispatch; keep the canDispatch call, check later"
branch architecture-drift architecture-drift.diff "Add portal order report"
g switch -q main

# TODO(remote): create the public GitHub repo and push all branches, then open one PR per
# branch against main. Intentionally not automated here: publishing needs an explicit decision.
#   gh repo create TomasHutnan/aicek-demo --public --source "$target" --push
#   git -C "$target" push origin patch-a patch-b edit-config
#   gh pr create ... (one per branch)

echo "demo repo ready at $target"
git -C "$target" log --oneline --all --graph
