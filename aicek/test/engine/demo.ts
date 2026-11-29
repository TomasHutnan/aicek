/**
 * The generated demo repo (scripts/make-demo-repo.sh) for end-to-end engine tests, plus the
 * pending-work mask that turns the goldens into what this build can produce.
 *
 * Needs `npm ci` in demo/base (git-ignored node_modules); the repo gets a symlink to it, as CI's
 * `npm ci` would provide a real one.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { PENDING_REASON } from "../../src/engine.js";
import type { Report } from "../../src/types.js";
import { loadGolden } from "../golden/compare.js";

export const AICEK = resolve(fileURLToPath(new URL("../..", import.meta.url)));
export const ROOT = resolve(AICEK, "..");
export const CLI = join(AICEK, "dist", "cli.js");
export const goldenPath = (branch: string): string => join(AICEK, "test", "golden", `${branch}.report.json`);

// ┌──────────────────────────────────────────────────────────────────────────────────────────┐
// │ PENDING SWITCH (W3 policy rules + W4 probe). Set to false once feat/policy-rules and      │
// │ feat/probe are merged and plugged into engine.ts (REGISTRY, POLICY_STAGE, PROBE_STAGE).    │
// │ Then the e2e tests compare against the goldens unmasked.                                   │
// └──────────────────────────────────────────────────────────────────────────────────────────┘
export const POLICY_AND_PROBE_PENDING = false;

/** Separate and longer-lived: the ast-grep / dependency-cruiser adapters are not in M1. */
export const ADAPTERS_PENDING = false;

const POLICY_RULES = new Set(["CHG-002", "DUP-001", "CHG-003"]);
/** Head score without dup/sites from the policy stage: 2 handlers × CRAP 3 (B); A and edit-config are unaffected. */
const SCORE_WITHOUT_POLICY: Record<string, number> = { "patch-b": 6 };

/** The golden as this build should produce it (identity once both switches are false). Writes it to `dir`. */
export function expectedGolden(branch: string, dir: string): { path: string; report: Report } {
  const g = loadGolden(goldenPath(branch));
  if (POLICY_AND_PROBE_PENDING) {
    g.findings = g.findings.filter((f) => !POLICY_RULES.has(f.rule));
    g.probes = [];
    // edit-config's two entries come from policy resolution (missing handler) and the probe (load error).
    g.notChecked = g.notChecked.filter((n) => !n.reason.startsWith("canDispatch:") && !n.reason.startsWith("CHG-003"));
    const head = SCORE_WITHOUT_POLICY[branch];
    if (head !== undefined) g.score = { ...g.score, head, delta: head - g.score.base };
    g.verdict = g.findings.some((f) => f.severity === "blocker") ? "FAIL" : "PASS";
  }
  if (ADAPTERS_PENDING) {
    delete g.tool.deps["@ast-grep/cli"];
    delete g.tool.deps["dependency-cruiser"];
  }
  const path = join(dir, `${branch}.expected.json`);
  writeFileSync(path, JSON.stringify(g, null, 2));
  return { path, report: g };
}

/** The actual report minus the notChecked entries that only say a pending piece is missing. */
export function withoutPendingNotes(r: Report): Report {
  const pending = (site: string): boolean =>
    (POLICY_AND_PROBE_PENDING && site.startsWith("policies")) || (ADAPTERS_PENDING && site.startsWith("conventions."));
  return { ...r, notChecked: r.notChecked.filter((n) => !(n.reason.endsWith(PENDING_REASON) && pending(n.site))) };
}

export interface DemoRepo {
  repo: string;
  tmp: string;                  // TMPDIR for runs: snapshot cache at <tmp>/aicek
  work: string;                 // scratch for expected goldens
  cleanup(): void;
}

export function makeDemo(): DemoRepo {
  const nm = join(ROOT, "demo", "base", "node_modules");
  if (!existsSync(join(nm, ".bin", "vitest"))) throw new Error(`run \`npm ci\` in ${join(ROOT, "demo", "base")} first`);
  const top = mkdtempSync(join(tmpdir(), "aicek-engine-"));
  const repo = join(top, "repo");
  execFileSync("bash", [join(ROOT, "scripts", "make-demo-repo.sh"), "--skip-lock", repo], { stdio: "ignore" });
  symlinkSync(nm, join(repo, "node_modules"));
  const tmp = join(top, "tmp");
  const work = join(top, "work");
  for (const d of [tmp, work]) execFileSync("mkdir", ["-p", d]);
  return { repo, tmp, work, cleanup: () => rmSync(top, { recursive: true, force: true }) };
}

export interface CliRun {
  code: number;
  stdout: string;
  stderr: string;
  ms: number;
}

/** `node dist/cli.js <args>` in the demo repo, with its own TMPDIR (snapshot cache). */
export function runCli(demo: DemoRepo, args: string[]): CliRun {
  const t0 = performance.now();
  const r = spawnSync(process.execPath, [CLI, ...args], {
    cwd: demo.repo,
    env: { ...process.env, TMPDIR: demo.tmp, NO_COLOR: "1" },
    encoding: "utf8",
  });
  return { code: r.status ?? -1, stdout: r.stdout, stderr: r.stderr, ms: performance.now() - t0 };
}

export function readReport(demo: DemoRepo): { text: string; report: Report } {
  const text = readFileSync(join(demo.repo, ".aicek", "report.json"), "utf8");
  return { text, report: JSON.parse(text) as Report };
}

/** Digest of every cached snapshot dir under `<tmp>/aicek` (paths, modes, contents, link targets; links not followed). */
export function snapshotDigest(demo: DemoRepo): string {
  const root = join(demo.tmp, "aicek");
  const h = createHash("sha256");
  const walk = (dir: string, rel: string): void => {
    for (const name of readdirSync(dir).sort()) {
      const abs = join(dir, name);
      const r = `${rel}/${name}`;
      const st = lstatSync(abs);
      if (st.isSymbolicLink()) h.update(`L ${r} -> ${readlinkSync(abs)}\n`);
      else if (st.isDirectory()) {
        h.update(`D ${r}\n`);
        walk(abs, r);
      } else h.update(`F ${r} ${st.mode} `).update(readFileSync(abs)).update("\n");
    }
  };
  const snaps = readdirSync(root).filter((n) => n.startsWith("snap-")).sort();
  if (snaps.length === 0) throw new Error("no cached snapshots");
  for (const s of snaps) {
    const abs = join(root, s);
    if (lstatSync(abs).isDirectory()) walk(abs, s);
    else h.update(`M ${s} `).update(readFileSync(abs)).update("\n");
  }
  return h.digest("hex");
}
