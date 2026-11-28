#!/usr/bin/env bash
# Runs the demo CI flow locally: builds the aicek image, generates the demo repo with
# make-demo-repo.sh into a temp dir, and for each branch runs the gate steps inside the image
# (clone, npm ci, aicek). Needs docker and npm registry access for `npm ci`; never pushes.
#   scripts/demo-local.sh [image-tag]     (default aicek:local)
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
image="${1:-aicek:local}"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

echo "== docker build $image"
docker build -q -t "$image" "$root" >/dev/null
echo "image id: $(docker image inspect "$image" --format '{{.Id}}')"

echo "== demo repo"
"$root/scripts/make-demo-repo.sh" "$tmp/aicek-demo" >/dev/null
branches=(main patch-a patch-b edit-config)

for b in "${branches[@]}"; do
  echo "== $b"
  # Like the CI job: a fresh checkout with full history and origin/<base>, then npm ci, then aicek.
  docker run --rm -e BRANCH="$b" -v "$tmp/aicek-demo:/repo:ro" "$image" bash -euo pipefail -c '
    git clone -q --no-hardlinks -b "$BRANCH" /repo /work/demo
    cd /work/demo
    npm ci --no-audit --no-fund --silent
    aicek --version
    echo "vitest $(node_modules/.bin/vitest --version)"
    node_modules/.bin/vitest run --silent >/dev/null && echo "tests: green"
    # TODO(verify): switch to the real gate once `aicek verify` is implemented:
    #   if [ "$BRANCH" != main ]; then aicek verify origin/main..HEAD; fi
  '
done
echo "demo-local: OK"
