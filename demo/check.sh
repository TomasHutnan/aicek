#!/usr/bin/env bash
# Checks the demo: base and all patches (A, B, B-restyled, C and the three aicek-only cases) are green, and the requirement tests
# fail on "rejects without a label" for every entry point (as the probe needs).
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
export LC_ALL=C TZ=UTC NO_COLOR=1

copy_base() { mkdir -p "$1"; (cd "$here/base" && git ls-files -co --exclude-standard | tar cf - -T -) | tar xf - -C "$1"; }

copy_base "$tmp/base"
(cd "$tmp/base" && npm ci --no-audit --no-fund --silent)
vt="$tmp/base/node_modules/.bin/vitest"
tsc="$tmp/base/node_modules/.bin/tsc"

echo "== base: tests"
(cd "$tmp/base" && "$vt" run --silent >/dev/null && "$tsc" --noEmit -p .)
echo "base: green"

summary=()
for p in A B B-restyled C; do
  d="$tmp/$p"; copy_base "$d"; ln -s "$tmp/base/node_modules" "$d/node_modules"
  (cd "$d" && git apply "$here/patches/$p.diff")
  echo "== patch $p: tests + coverage"
  (cd "$d" && "$vt" run --coverage --coverage.reporter=text-summary --silent | grep -E 'Statements|Branches|Lines|Functions' && "$tsc" --noEmit -p .)
  echo "== patch $p: requirement tests (expected to fail on missing label)"
  (cd "$d" && "$vt" run --config vitest.req.config.ts --pool=forks --maxWorkers=1 --no-file-parallelism \
      --reporter=json --outputFile="$d/req.json" >/dev/null 2>&1 || true)
  node -e '
    const r = require(process.argv[1]);
    const tests = r.testResults.flatMap(f => f.assertionResults);
    let ok = true;
    for (const label of ["portal", "api", "batch"]) {
      const get = (t) => tests.find(x => x.ancestorTitles[0] === label && x.title === t)?.status;
      const acc = get("accepts a ready order with a label"), rej = get("rejects a ready order without a label");
      const good = acc === "passed" && rej === "failed";
      ok &&= good;
      console.log(`  ${label.padEnd(6)} accept=${acc} reject-without-label=${rej} ${good ? "ok" : "UNEXPECTED"}`);
    }
    process.exit(ok ? 0 : 1);
  ' "$d/req.json"
  summary+=("patch $p: green, requirement tests fail as expected")
done

# The aicek-only cases: green app tests and a clean typecheck, but aicek blocks them.
for p in tests-weakened guard-bypass architecture-drift; do
  d="$tmp/$p"; copy_base "$d"; ln -s "$tmp/base/node_modules" "$d/node_modules"
  (cd "$d" && git apply "$here/patches/$p.diff")
  echo "== patch $p: tests + typecheck"
  (cd "$d" && "$vt" run --silent >/dev/null && "$tsc" --noEmit -p .)
  summary+=("patch $p: green")
done

echo
printf '%s\n' "base: green" "${summary[@]}"
echo "check: OK"
