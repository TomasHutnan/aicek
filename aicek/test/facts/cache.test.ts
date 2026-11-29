/**
 * The facts cache: a hit is indistinguishable from a fresh extraction, a corrupt entry is rebuilt,
 * and a changed input changes the key (determinism.md "Facts cache").
 */
import { execFileSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildReport, reportText } from "../../src/engine.js";
import { extractFactsCached, factsCacheKey } from "../../src/facts/cache.js";
import { extractFacts } from "../../src/facts/extract.js";
import { makeDemo, type DemoRepo } from "../engine/demo.js";
import { fixtureDir, listFiles } from "./helpers.js";

const TREE = "a".repeat(40);
const factsFiles = (cacheRoot: string): string[] =>
  readdirSync(cacheRoot, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .flatMap((d) => readdirSync(join(cacheRoot, d.name)).filter((f) => f.startsWith("facts-")).map((f) => join(cacheRoot, d.name, f)));

describe("extractFactsCached", () => {
  let dir: string;
  let root: string;
  beforeAll(() => {
    const top = mkdtempSync(join(tmpdir(), "aicek-facts-cache-"));
    root = join(top, "cache");
    dir = join(top, "src");
    cpSync(fixtureDir("demo-a"), dir, { recursive: true });
  });
  afterAll(() => rmSync(join(root, ".."), { recursive: true, force: true }));

  it("a hit equals a fresh extraction, and the display ref is the caller's", () => {
    const files = listFiles(dir);
    const fresh = extractFacts(dir, files, { ref: "main", treeHash: TREE });
    const cold = extractFactsCached(dir, files, { ref: "main", treeHash: TREE }, root);
    expect(factsFiles(root)).toHaveLength(1);
    const warm = extractFactsCached(dir, files, { ref: "other-name", treeHash: TREE }, root);
    expect(JSON.stringify(cold)).toBe(JSON.stringify(fresh));
    expect(JSON.stringify({ ...warm, snapshot: fresh.snapshot })).toBe(JSON.stringify(fresh));
    expect(warm.snapshot.ref).toBe("other-name");
  });

  it("ignores and rebuilds a corrupt, truncated or tampered entry", () => {
    const files = listFiles(dir);
    const fresh = JSON.stringify(extractFacts(dir, files, { ref: "main", treeHash: TREE }));
    const [entry] = factsFiles(root);
    const good = readFileSync(entry!, "utf8");
    for (const bad of ["garbage", good.slice(0, good.length >> 1), good.replace('"functions"', '"functionz"'), good.replace(/\n/, "0\n"), ""]) {
      writeFileSync(entry!, bad);
      const got = extractFactsCached(dir, files, { ref: "main", treeHash: TREE }, root);
      expect(JSON.stringify(got)).toBe(fresh);
      expect(readFileSync(entry!, "utf8")).toBe(good);      // rebuilt
    }
  });

  it("mode off neither reads nor writes", () => {
    const other = "b".repeat(40);
    extractFactsCached(dir, listFiles(dir), { ref: "main", treeHash: other }, root, "off");
    expect(existsSync(join(root, other))).toBe(false);
  });

  it("the key follows the file list and the installed packages", () => {
    const files = listFiles(dir);
    const k = factsCacheKey(dir, files);
    expect(k).toMatch(/^[0-9a-f]{32}$/);
    expect(factsCacheKey(dir, files.slice(1))).not.toBe(k);
    expect(factsCacheKey(dir, files)).toBe(k);
  });
});

describe("verify with the facts cache", () => {
  let demo: DemoRepo;
  let cacheRoot: string;
  const run = async (range: [string, string], factsCache = true): Promise<string> =>
    reportText((await buildReport({ repoRoot: demo.repo, target: { mode: "diff", base: range[0], head: range[1] }, tests: false, cacheRoot, factsCache })).report);
  beforeAll(() => {
    demo = makeDemo();
    cacheRoot = join(demo.tmp, "aicek");
  }, 120_000);
  afterAll(() => demo?.cleanup());

  it("cold and warm runs give byte-identical report.json, equal to a cache-off run", async () => {
    const cold = await run(["main", "patch-b"]);
    const entries = factsFiles(cacheRoot);
    expect(entries).toHaveLength(2);                         // base + head
    const mtimes = entries.map((f) => statSync(f).mtimeMs);
    const warm = await run(["main", "patch-b"]);
    expect(warm).toBe(cold);
    expect(await run(["main", "patch-b"], false)).toBe(cold);
    expect(factsFiles(cacheRoot).map((f) => statSync(f).mtimeMs)).toEqual(mtimes);   // nothing rewritten
  }, 120_000);

  it("a corrupted entry is rebuilt and the report does not change", async () => {
    const cold = await run(["main", "patch-b"]);
    for (const f of factsFiles(cacheRoot)) writeFileSync(f, "{ not a cache entry");
    expect(await run(["main", "patch-b"])).toBe(cold);
    for (const f of factsFiles(cacheRoot)) expect(readFileSync(f, "utf8")).toMatch(/^[0-9a-f]{64}\n\{"key"/);
  }, 120_000);

  it("editing one file changes the head key only; the base entry is reused", async () => {
    const before = new Map(factsFiles(cacheRoot).map((f) => [f, statSync(f).mtimeMs]));
    const git = (...a: string[]): string => execFileSync("git", ["-c", "commit.gpgsign=false", "-c", "user.name=t", "-c", "user.email=t@t.invalid", ...a], { cwd: demo.repo, encoding: "utf8" });
    git("switch", "-q", "-c", "edited", "patch-b");
    const file = "src/orders/policy.ts";
    writeFileSync(join(demo.repo, file), readFileSync(join(demo.repo, file), "utf8") + "\nexport const unrelated = 1;\n");
    git("commit", "-qam", "edit one file");
    await run(["main", "edited"]);
    const after = factsFiles(cacheRoot);
    expect(after.length).toBe(before.size + 1);              // one new entry (the edited head)
    for (const [f, m] of before) expect(statSync(f).mtimeMs).toBe(m);
  }, 120_000);
});

describe("base coverage cache", () => {
  let demo: DemoRepo;
  let cacheRoot: string;
  const run = async (factsCache = true): Promise<string> =>
    reportText((await buildReport({ repoRoot: demo.repo, target: { mode: "diff", base: "main", head: "patch-a" }, probe: false, cacheRoot, factsCache })).report);
  const covFiles = (): string[] => readdirSync(cacheRoot, { withFileTypes: true }).filter((d) => d.isDirectory()).flatMap((d) => readdirSync(join(cacheRoot, d.name)).filter((f) => f.startsWith("coverage-") && f.endsWith(".json")).map((f) => join(cacheRoot, d.name, f)));
  beforeAll(() => {
    demo = makeDemo();
    cacheRoot = join(demo.tmp, "aicek");
  }, 120_000);
  afterAll(() => demo?.cleanup());

  it("stores the base side only; warm, corrupted and cache-off runs give the same report", async () => {
    const cold = await run();
    const files = covFiles();
    expect(files).toHaveLength(1);
    const m = statSync(files[0]!).mtimeMs;
    expect(await run()).toBe(cold);
    expect(statSync(files[0]!).mtimeMs).toBe(m);
    expect(await run(false)).toBe(cold);
    writeFileSync(files[0]!, "junk");
    expect(await run()).toBe(cold);
    expect(readFileSync(files[0]!, "utf8")).toMatch(/^[0-9a-f]{64}\n/);
  }, 240_000);
});

describe("untrusted cache locations are ignored", () => {
  const files = (dir: string): string[] => listFiles(dir);
  let top: string;
  let dir: string;
  let fresh: string;
  beforeAll(() => {
    top = mkdtempSync(join(tmpdir(), "aicek-facts-unsafe-"));
    dir = join(top, "src");
    cpSync(fixtureDir("demo-a"), dir, { recursive: true });
    fresh = JSON.stringify(extractFacts(dir, files(dir), { ref: "main", treeHash: TREE }));
  });
  afterAll(() => rmSync(top, { recursive: true, force: true }));
  const extract = (root: string): string => JSON.stringify(extractFactsCached(dir, files(dir), { ref: "main", treeHash: TREE }, root));
  const entryName = (): string => `facts-${factsCacheKey(dir, files(dir))}.json`;

  it("a symlinked <treeHash> directory is neither read nor written through", () => {
    const root = join(top, "r1");
    const target = join(top, "elsewhere");
    mkdirSync(root, { mode: 0o700 });
    mkdirSync(target);
    symlinkSync(target, join(root, TREE));
    expect(extract(root)).toBe(fresh);
    expect(readdirSync(target)).toEqual([]);
  });

  it("a symlinked entry is not followed", () => {
    const root = join(top, "r2");
    mkdirSync(join(root, TREE), { recursive: true, mode: 0o700 });
    const decoy = join(top, "decoy.json");
    writeFileSync(decoy, "decoy");
    symlinkSync(decoy, join(root, TREE, entryName()));
    expect(extract(root)).toBe(fresh);
    expect(readFileSync(decoy, "utf8")).toBe("decoy");
  });

  it("a FIFO entry does not hang the run", () => {
    const root = join(top, "r3");
    mkdirSync(join(root, TREE), { recursive: true, mode: 0o700 });
    execFileSync("mkfifo", [join(root, TREE, entryName())]);
    expect(extract(root)).toBe(fresh);
  });

  it("a cache root others can write to is not used", () => {
    const root = join(top, "r4");
    mkdirSync(root, { mode: 0o700 });
    chmodSync(root, 0o777);
    expect(extract(root)).toBe(fresh);
    expect(readdirSync(root)).toEqual([]);
  });

  it("verify gives the same report when the per-tree cache directories are untrusted", async () => {
    const demo = makeDemo();
    try {
      const cacheRoot = join(demo.tmp, "aicek");
      const go = async (): Promise<string> =>
        reportText((await buildReport({ repoRoot: demo.repo, target: { mode: "diff", base: "main", head: "patch-b" }, tests: false, cacheRoot })).report);
      const trusted = await go();
      for (const f of factsFiles(cacheRoot)) rmSync(f);
      for (const d of readdirSync(cacheRoot, { withFileTypes: true })) if (d.isDirectory() && !d.name.startsWith("snap-")) chmodSync(join(cacheRoot, d.name), 0o777);
      expect(await go()).toBe(trusted);
      expect(factsFiles(cacheRoot)).toEqual([]);
    } finally {
      demo.cleanup();
    }
  }, 120_000);
});
