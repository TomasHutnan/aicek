import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parse as parseYaml } from "yaml";
import { afterAll, describe, expect, it } from "vitest";
import { configSchema } from "../../src/config/schema.js";
import { ConfigError } from "../../src/errors.js";
import { computeScore, functionCoverage, runCoverage } from "../../src/score/index.js";
import { materialize } from "../../src/source/snapshot.js";
import type { AicekConfig } from "../../src/config/schema.js";
import type { Snapshot } from "../../src/types.js";
import { cleanupTemps, gitc, initRepo, tempDir } from "../source/helpers.js";
import { diffAB, fn } from "./fixtures.js";

afterAll(cleanupTemps);

const TREE = "1".repeat(40);

function metrics(command: string | undefined, lcov = "coverage/lcov.info"): Pick<AicekConfig, "metrics"> {
  return { metrics: { coverage: command === undefined ? undefined : { command, lcov }, crap: { max: 30, severity: "medium" }, score: { formula: "crap_dup_sites", max_increase: null, w_entropy: 0 } } };
}

/** Every path under dir with its type and content hash (links by target), sorted. */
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

/** A fake snapshot: a directory with a node script that writes LCOV with absolute SF paths. */
function fakeSnapshot(script: string): Snapshot {
  const dir = tempDir("aicek-cov-snap-");
  writeFileSync(join(dir, "gen.mjs"), script);
  mkdirSync(join(dir, "src"));
  writeFileSync(join(dir, "src", "a.ts"), "export const a = 1;\n");
  const nm = tempDir("aicek-cov-nm-");
  symlinkSync(nm, join(dir, "node_modules"), "dir");
  return { ref: "HEAD", commit: TREE, treeHash: TREE, dir };
}

const WRITES_LCOV = `
import { mkdirSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
if (process.env.TZ !== "UTC" || process.env.LC_ALL !== "C") process.exit(7);
if (!existsSync("node_modules")) process.exit(8);
mkdirSync("coverage", { recursive: true });
writeFileSync("coverage/lcov.info", "TN:\\nSF:" + join(process.cwd(), "src/a.ts") + "\\nDA:1,2\\nend_of_record\\nSF:/elsewhere/x.ts\\nDA:1,1\\nend_of_record\\n");
writeFileSync("junk.txt", "written by the command");
`;

describe("runCoverage", () => {
  it("runs in a copy, parses repo-relative LCOV, leaves the snapshot pristine and removes the copy", async () => {
    const snap = fakeSnapshot(WRITES_LCOV);
    const cacheRoot = tempDir("aicek-cov-cache-");
    const before = treeDigest(snap.dir);
    const r = await runCoverage(snap, metrics("node gen.mjs"), { cacheRoot, side: "base" });
    expect(r.notes).toEqual(["LCOV: 1 file record(s) outside the repo ignored"]);
    expect(r.lcovPath).toBe("coverage/lcov.info");
    expect(r.lcovHash).toMatch(/^[0-9a-f]{64}$/);
    expect([...r.lcov!.files.keys()]).toEqual(["src/a.ts"]);
    expect(treeDigest(snap.dir)).toEqual(before);
    expect(readdirSync(join(cacheRoot, TREE))).toEqual([]);
    // Same input, same hash, even though each run uses a different temp directory.
    const again = await runCoverage(snap, metrics("node gen.mjs"), { cacheRoot });
    expect(again.lcovHash).toBe(r.lcovHash);
  });

  it("ignores a committed LCOV when the command writes none", async () => {
    const snap = fakeSnapshot("");
    mkdirSync(join(snap.dir, "coverage"));
    writeFileSync(join(snap.dir, "coverage", "lcov.info"), "SF:src/a.ts\nDA:1,1\nend_of_record\n");
    const r = await runCoverage(snap, metrics("node gen.mjs"), { cacheRoot: tempDir() });
    expect(r).toEqual({ lcovPath: null, lcovHash: null, lcov: null, notes: ["coverage command wrote no LCOV at coverage/lcov.info: coverage counts as 0 %"] });
    expect(existsSync(join(snap.dir, "coverage", "lcov.info"))).toBe(true);
  });

  it("a failing command gives null and a note, not a crash", async () => {
    const snap = fakeSnapshot("process.exit(3);");
    const r = await runCoverage(snap, metrics("node gen.mjs"), { cacheRoot: tempDir() });
    expect(r.lcov).toBeNull();
    expect(r.notes).toEqual(["coverage command exited with code 3: coverage counts as 0 %"]);
  });

  it("a command that can't start gives null and a note", async () => {
    const r = await runCoverage(fakeSnapshot(""), metrics("./no-such-binary"), { cacheRoot: tempDir() });
    expect(r.lcov).toBeNull();
    expect(r.notes[0]).toMatch(/^coverage command did not run to completion/);
  });

  it("an empty LCOV gives null and a note", async () => {
    const snap = fakeSnapshot(`import { mkdirSync, writeFileSync } from "node:fs"; mkdirSync("coverage"); writeFileSync("coverage/lcov.info", "TN:\\n");`);
    const r = await runCoverage(snap, metrics("node gen.mjs"), { cacheRoot: tempDir() });
    expect(r.lcov).toBeNull();
    expect(r.notes).toEqual(["LCOV at coverage/lcov.info has no file records: coverage counts as 0 %"]);
  });

  it("no command configured gives null and a note", async () => {
    const r = await runCoverage(fakeSnapshot(""), metrics(undefined), { cacheRoot: tempDir() });
    expect(r.lcov).toBeNull();
    expect(r.notes).toEqual(["no metrics.coverage.command configured: coverage counts as 0 %"]);
  });

  it("refuses npx and an LCOV path outside the repo", async () => {
    await expect(runCoverage(fakeSnapshot(""), metrics("npx vitest"), { cacheRoot: tempDir() })).rejects.toBeInstanceOf(ConfigError);
    await expect(runCoverage(fakeSnapshot(""), metrics("node gen.mjs", "../lcov.info"), { cacheRoot: tempDir() })).rejects.toBeInstanceOf(ConfigError);
    await expect(runCoverage(fakeSnapshot(""), metrics("node gen.mjs", "/abs/lcov.info"), { cacheRoot: tempDir() })).rejects.toBeInstanceOf(ConfigError);
  });
});

// ---------------------------------------------------------------------------
// Integration: the real demo with Patch B
// ---------------------------------------------------------------------------

const here = dirname(fileURLToPath(import.meta.url));
const demoBase = resolve(here, "../../../demo/base");
const demoNodeModules = join(demoBase, "node_modules");
const haveDemoDeps = existsSync(join(demoNodeModules, ".bin", "vitest"));
if (!haveDemoDeps) {
  console.warn(`[score/coverage] skipping the demo integration test: run \`npm ci\` in ${demoBase} first`);
}

describe.skipIf(!haveDemoDeps)("runCoverage on the demo (patch B)", () => {
  it("covers both handlers 100 % and scores 36", { timeout: 180_000 }, async () => {
    const repo = initRepo();
    const files = execFileSync("git", ["ls-files", "-co", "--exclude-standard"], { cwd: demoBase, encoding: "utf8" }).split("\n").filter(Boolean);
    const tarball = join(tempDir("aicek-cov-tar-"), "demo.tar");
    execFileSync("tar", ["cf", tarball, ...files], { cwd: demoBase });
    execFileSync("tar", ["xf", tarball, "-C", repo]);
    gitc(repo, "apply", resolve(demoBase, "../patches/B.diff"));
    gitc(repo, "add", "-A");
    gitc(repo, "commit", "-q", "-m", "patch-b");
    symlinkSync(demoNodeModules, join(repo, "node_modules"), "dir");

    const cacheRoot = tempDir("aicek-cov-demo-");
    const snap = await materialize(repo, "HEAD", { cacheRoot });
    const config = configSchema.parse(parseYaml(readFileSync(join(repo, "aicek.yml"), "utf8")));
    const before = treeDigest(snap.dir);

    const r = await runCoverage(snap, config, { cacheRoot, side: "head" });
    expect(r.notes).toEqual([]);
    expect(r.lcovHash).toMatch(/^[0-9a-f]{64}$/);
    expect(treeDigest(snap.dir)).toEqual(before);
    expect(existsSync(join(snap.dir, "coverage"))).toBe(false);
    expect(readdirSync(join(cacheRoot, snap.treeHash))).toEqual([]);

    // Positions as the facts extractor reports them (golden README: handlers at lines 4–7).
    const api = fn("src/api.ts", "apiDispatch", 4, 7, 3);
    const batch = fn("src/batch.ts", "batchDispatch", 4, 7, 3);
    expect(functionCoverage(r.lcov, api)).toMatchObject({ pct: 100, source: "lines" });
    expect(functionCoverage(r.lcov, batch)).toMatchObject({ pct: 100, source: "lines" });

    const score = computeScore({
      baseFns: [],
      headFns: [api, batch],
      diff: diffAB,
      mode: "diff",
      coverageBase: null,
      coverageHead: r.lcov,
      dupSites: new Map([[api.id, 3], [batch.id, 3]]),
    });
    expect({ ...score, terms: undefined }).toEqual({ base: 0, head: 36, delta: 36, formula: "crap_dup_sites", coverage: "measured" });

    const again = await runCoverage(snap, config, { cacheRoot, side: "head" });
    expect(again.lcovHash).toBe(r.lcovHash);
  });
});
