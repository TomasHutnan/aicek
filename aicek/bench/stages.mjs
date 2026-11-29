#!/usr/bin/env node
// Per-stage wall times of `verify` (bench only: the clock lives here, never in the report path).
// usage: node bench/stages.mjs <repoRoot> <base..head | HEAD~6..HEAD> [--no-tests] [--no-probe] [--runs 2] [--cache <dir>]
// Runs buildReport N times against one cache dir (fresh by default): run 1 is cold, later runs warm.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildReport } from "../dist/engine.js";

const a = process.argv.slice(2);
const flag = (n) => a.includes(n);
const val = (n, d) => (a.includes(n) ? a[a.indexOf(n) + 1] : d);
const positional = a.filter((x, i) => !x.startsWith("--") && a[i - 1] !== "--runs" && a[i - 1] !== "--cache");
const [repoRoot, range] = positional;
const [base, head] = range.split("..");
const cacheRoot = val("--cache", mkdtempSync(join(tmpdir(), "aicek-bench-")));
const runs = Number(val("--runs", "2"));
for (let i = 1; i <= runs; i++) {
  const cpu0 = process.cpuUsage(); const t = {}; let cur = null; let t0 = performance.now(); const start = t0;
  const onProgress = (e) => {
    const now = performance.now();
    if (e.status === "start" && cur === null) { cur = e.stage; t0 = now; }
    if (e.status === "done" && e.stage === cur) { t[cur] = (t[cur] ?? 0) + (now - t0); cur = null; }
  };
  const r = await buildReport({
    repoRoot, cacheRoot, onProgress,
    target: base === undefined ? { mode: "tree" } : { mode: "diff", base, head },
    tests: !flag("--no-tests"), probe: !flag("--no-probe"),
  });
  const total = performance.now() - start;
  const cpu = process.cpuUsage(cpu0); const cpuS = ((cpu.user + cpu.system) / 1e6).toFixed(2);
  console.log(`run ${i} ${i === 1 ? "cold" : "warm"} total ${(total / 1000).toFixed(2)}s (cpu ${cpuS}s) ` +
    Object.entries(t).map(([k, v]) => `${k} ${(v / 1000).toFixed(2)}`).join("  ") + `  sha ${r.reportSha.slice(0, 12)}`);
}
