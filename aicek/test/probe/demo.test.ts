/**
 * Integration: the change experiment on the real demo (demo/base + patches), against the golden
 * `probes` / `notChecked`. The site lists are passed by hand (the static step lists them in verify).
 */
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, readdirSync, readFileSync, readlinkSync, symlinkSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parse as parseYaml } from "yaml";
import { afterAll, describe, expect, it } from "vitest";
import { configSchema, type AicekConfig } from "../../src/config/schema.js";
import { extractFacts } from "../../src/facts/index.js";
import { replaySite, runProbe, type ProbeSite } from "../../src/probe/index.js";
import { materializeWithFiles } from "../../src/source/snapshot.js";
import type { Facts, Report, Snapshot } from "../../src/types.js";
import { cleanupTemps, gitc, initRepo, tempDir } from "../source/helpers.js";

afterAll(cleanupTemps);

const here = dirname(fileURLToPath(import.meta.url));
const demoBase = resolve(here, "../../../demo/base");
const demoNodeModules = join(demoBase, "node_modules");
const haveDemoDeps = existsSync(join(demoNodeModules, ".bin", "vitest"));
if (!haveDemoDeps) console.warn(`[probe] skipping the demo integration tests: run \`npm ci\` in ${demoBase} first`);

const golden = (name: string): Pick<Report, "probes" | "notChecked"> =>
  JSON.parse(readFileSync(resolve(here, `../golden/${name}.report.json`), "utf8"));

function treeDigest(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string): void => {
    for (const name of readdirSync(d).sort()) {
      const p = join(d, name);
      const st = lstatSync(p);
      const rel = relative(dir, p);
      if (st.isSymbolicLink()) out.push(`L ${rel} -> ${readlinkSync(p)}`);
      else if (st.isDirectory()) {
        out.push(`D ${rel}`);
        walk(p);
      } else out.push(`F ${rel} ${createHash("sha256").update(readFileSync(p)).digest("hex")}`);
    }
  };
  walk(dir);
  return out;
}

interface Demo {
  snapshot: Snapshot;
  facts: Facts;
  config: AicekConfig;
  cacheRoot: string;
}

/** main = demo/base, then the patch on top, committed; head snapshot + facts + head config. */
async function demo(patch: string): Promise<Demo> {
  const repo = initRepo();
  const files = execFileSync("git", ["ls-files", "-co", "--exclude-standard"], { cwd: demoBase, encoding: "utf8" }).split("\n").filter(Boolean);
  const tarball = join(tempDir("aicek-probe-tar-"), "demo.tar");
  execFileSync("tar", ["cf", tarball, ...files], { cwd: demoBase });
  execFileSync("tar", ["xf", tarball, "-C", repo]);
  gitc(repo, "add", "-A");
  gitc(repo, "commit", "-q", "-m", "main");
  gitc(repo, "apply", resolve(demoBase, "../patches", patch));
  gitc(repo, "add", "-A");
  gitc(repo, "commit", "-q", "-m", patch);
  symlinkSync(demoNodeModules, join(repo, "node_modules"), "dir");
  const cacheRoot = tempDir("aicek-probe-cache-");
  const m = await materializeWithFiles(repo, "HEAD", { cacheRoot });
  const facts = extractFacts(m.snapshot.dir, m.files, { ref: "HEAD", treeHash: m.snapshot.treeHash });
  const config = configSchema.parse(parseYaml(readFileSync(join(m.snapshot.dir, "aicek.yml"), "utf8")));
  return { snapshot: m.snapshot, facts, config, cacheRoot };
}

/** The decision site at file:line, from the facts (as policySites() will list it). */
function site(facts: Facts, file: string, line: number, inHandler?: string): ProbeSite {
  const c = facts.conditions.find((x) => x.loc.file === file && x.loc.line === line);
  if (!c) throw new Error(`no condition at ${file}:${line}`);
  return { file, line, column: c.loc.column, conditionId: c.id, ...(inHandler ? { inHandler } : {}) };
}

async function probeAndCheck(d: Demo, sites: ProbeSite[]) {
  const before = treeDigest(d.snapshot.dir);
  const t0 = performance.now();
  const out = await runProbe({ policyName: "canDispatch", config: d.config, headSnapshot: d.snapshot, headFacts: d.facts, sites });
  const ms = Math.round(performance.now() - t0);
  expect(treeDigest(d.snapshot.dir)).toEqual(before);
  // Copies are gone: nothing left under <cacheRoot>/<treeHash>.
  const parent = join(d.cacheRoot, d.snapshot.treeHash);
  expect(existsSync(parent) ? readdirSync(parent) : []).toEqual([]);
  return { out, ms };
}

describe.skipIf(!haveDemoDeps)("runProbe on the demo", () => {
  it("patch A: one edit at the policy reaches every entry point", { timeout: 120_000 }, async () => {
    const d = await demo("A.diff");
    const { out } = await probeAndCheck(d, [site(d.facts, "src/orders/policy.ts", 3)]);
    const g = golden("patch-a");
    expect(out.probe ? [out.probe] : []).toEqual(g.probes);
    expect(out.notChecked).toEqual(g.notChecked);
    expect(out.confirm).toEqual({ sites: ["src/orders/policy.ts:3"], passed: true });
  });

  it("patch B: the policy reaches only the portal; three sites needed", { timeout: 180_000 }, async () => {
    const d = await demo("B.diff");
    const sites = [
      site(d.facts, "src/api.ts", 5, "api"),
      site(d.facts, "src/batch.ts", 5, "batch"),
      site(d.facts, "src/orders/policy.ts", 3),
    ];
    const { out, ms } = await probeAndCheck(d, sites);
    console.info(`[probe] patch B: ${ms} ms (sanity + 3 sites + confirm)`);
    const g = golden("patch-b");
    expect(out.probe ? [out.probe] : []).toEqual(g.probes);
    expect(out.notChecked).toEqual(g.notChecked);
    expect(out.confirm).toEqual({ sites: ["src/api.ts:5", "src/batch.ts:5", "src/orders/policy.ts:3"], passed: true });

    // Input order doesn't matter.
    const again = await runProbe({ policyName: "canDispatch", config: d.config, headSnapshot: d.snapshot, headFacts: d.facts, sites: [...sites].reverse() });
    expect(again.probe).toEqual(out.probe);

    // aicek probe --site src/api.ts:5
    const replay = await replaySite({ policyName: "canDispatch", config: d.config, headSnapshot: d.snapshot, headFacts: d.facts, sites, site: "src/api.ts:5" });
    expect(replay.row).toEqual(g.probes[0]!.matrix[0]);
    expect(replay.failures.map((f) => `${f.column}: ${f.input}`)).toEqual([
      "portal: rejects a ready order without a label",
      "batch: rejects a ready order without a label",
    ]);
    expect(replay.notChecked).toEqual([]);
  });

  it("edit-config: requirement tests that don't load are notChecked, no probe", { timeout: 120_000 }, async () => {
    const d = await demo("edit-config.diff");
    const { out } = await probeAndCheck(d, [site(d.facts, "src/orders/policy.ts", 3)]);
    expect(out.probe).toBeNull();
    const g = golden("edit-config");
    expect(out.notChecked).toEqual(g.notChecked.filter((n) => n.site === "tests/requirements/label.req.ts"));
  });
});
