#!/usr/bin/env bash
# Builds a fresh local aicek-demo git repo from demo/:
#   main         demo/base + .github/workflows/aicek.yml
#   patch-a      main + demo/patches/A.diff
#   patch-b      main + demo/patches/B.diff
#   patch-b-restyled    main + demo/patches/B-restyled.diff (patch B's mistake, written differently and 4x longer)
#   patch-c      main + demo/patches/C.diff (API inline copy forgot `hold`; batch delegates)
#   edit-config  main + demo/patches/edit-config.diff
#   tests-weakened      main + demo/patches/tests-weakened.diff (held orders pass; tests loosened, one empty test)
#   guard-bypass        main + demo/patches/guard-bypass.diff (policy called, verdict ignored)
#   architecture-drift  main + demo/patches/architecture-drift.diff (portal reads the store, console.log, complex)
# Rerun it to reset the demo before a rehearsal. Local only: it never pushes.
#
# The generated repo depends on aicek (package ai-cek) as a devDependency, so `npm ci && npm run aicek -- verify ...`
# works after cloning. Default: the GitHub release tarball of the version in aicek/package.json (it must exist,
# so run this after the v<version> release). Before a release exists, test with a local tarball:
#   (cd aicek && npm run build && npm pack --pack-destination /tmp/x)
#   scripts/make-demo-repo.sh --local-tarball /tmp/x/ai-cek-<version>.tgz <target-dir>
# The lockfile is regenerated here (network needed); --skip-lock leaves it untouched (tests only).
set -euo pipefail
usage() { echo "usage: $0 [--local-tarball <file.tgz>] [--skip-lock] <target-dir>   (must not exist or be empty)" >&2; exit 2; }
tarball=""; skip_lock=0; target=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --local-tarball) [[ $# -ge 2 ]] || usage; tarball="$2"; shift 2 ;;
    --skip-lock) skip_lock=1; shift ;;
    -*) usage ;;
    *) [[ -z "$target" ]] || usage; target="$1"; shift ;;
  esac
done
[[ -n "$target" ]] || usage
root="$(cd "$(dirname "$0")/.." && pwd)"
demo="$root/demo"
version="$(node -p 'JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).version' "$root/aicek/package.json")"
if [[ -n "$tarball" ]]; then
  [[ -f "$tarball" ]] || { echo "error: $tarball is not a file" >&2; exit 1; }
  spec="file:$(cd "$(dirname "$tarball")" && pwd)/$(basename "$tarball")"
else
  spec="https://github.com/TomasHutnan/telit-4-ae/releases/download/v${version}/ai-cek-${version}.tgz"
fi

if [[ -e "$target" && -n "$(ls -A "$target" 2>/dev/null)" ]]; then
  echo "error: $target exists and is not empty" >&2; exit 1
fi
mkdir -p "$target"

g() { git -C "$target" -c commit.gpgsign=false -c user.name="aicek demo" -c user.email="demo@aicek.invalid" "$@"; }
export GIT_AUTHOR_DATE="2026-11-28T12:00:00Z" GIT_COMMITTER_DATE="2026-11-28T12:00:00Z"

(cd "$demo/base" && git ls-files | tar cf - -T -) | tar xf - -C "$target"
mkdir -p "$target/.github/workflows"
cp "$demo/workflow.yml" "$target/.github/workflows/aicek.yml"

# aicek as a devDependency plus npm scripts. demo/base itself stays free of it (aicek's tests link its node_modules).
node -e '
const fs = require("fs");
const [file, spec] = process.argv.slice(1);
const pkg = JSON.parse(fs.readFileSync(file, "utf8"));
pkg.devDependencies = Object.fromEntries(Object.entries({ ...pkg.devDependencies, "ai-cek": spec }).sort(([a], [b]) => (a < b ? -1 : 1)));
pkg.scripts = { ...pkg.scripts, aicek: "aicek", gate: "aicek verify", "gate:ui": "aicek ui" };
fs.writeFileSync(file, JSON.stringify(pkg, null, 2) + "\n");
' "$target/package.json" "$spec"
# npm 12 refuses dependencies from tarball URLs by default (allow-remote=none); "root" allows them for direct
# dependencies only, i.e. ai-cek. Older npm ignores the key.
printf 'allow-remote=root\n' > "$target/.npmrc"
if [[ $skip_lock -eq 0 ]]; then
  (cd "$target" && npm install --package-lock-only --ignore-scripts --no-audit --no-fund --loglevel=error)
fi

# README: drop the rows of branches whose patch this checkout does not have.
{
  while IFS= read -r line; do
    if [[ "$line" =~ ^\<\!--\ row:([A-Za-z-]+)\ --\>(.*)$ ]]; then
      name="${BASH_REMATCH[1]}"
      if [[ -f "$demo/patches/$name.diff" ]]; then printf '%s\n' "${BASH_REMATCH[2]}"; fi
    else
      printf '%s\n' "$line"
    fi
  done < "$demo/README.md"
} | sed "s/{{VERSION}}/$version/g" > "$target/README.md"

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
branch patch-b-restyled B-restyled.diff "Add API and batch dispatch (inline condition, different style)"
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
