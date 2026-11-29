/**
 * The interactive mode's engine hooks (onProgress, signal) on the generated demo repo: they observe and stop the
 * run, they never change a finished report; a cancel kills the child processes and leaves no temp copies behind.
 */
import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { STAGES, verify, type ProgressEvent } from "../../src/engine.js";
import { CancelledError } from "../../src/errors.js";
import { makeDemo, type DemoRepo } from "../engine/demo.js";

const TIMEOUT = 180_000;
let demo: DemoRepo;
beforeAll(() => {
  demo = makeDemo();
}, TIMEOUT);
afterAll(() => demo?.cleanup());

const target = { mode: "diff", base: "main", head: "patch-b" } as const;
const opts = () => ({ repoRoot: demo.repo, target, cacheRoot: join(demo.tmp, "aicek") });
const reportBytes = (): string => readFileSync(join(demo.repo, ".aicek", "report.json"), "utf8");

/** Copies of snapshots a run leaves behind: coverage-* and probe workspaces (anything but snap-*, markers and the
 *  facts / base-coverage cache entries, which are meant to stay). */
function leftovers(): string[] {
  const root = join(demo.tmp, "aicek");
  if (!existsSync(root)) return [];
  const out: string[] = [];
  for (const n of readdirSync(root)) {
    if (n.startsWith("snap-")) continue;
    const sub = join(root, n);
    try {
      for (const m of readdirSync(sub)) if (!/^(facts|coverage)-[0-9a-f]{32}\.json$/.test(m)) out.push(`${n}/${m}`);
    } catch {
      out.push(n);
    }
  }
  return out;
}

describe("determinism with the UI hooks", () => {
  it("report.json is byte-identical with and without onProgress and signal", async () => {
    const plain = await verify(opts());
    const bytesPlain = reportBytes();
    rmSync(join(demo.repo, ".aicek"), { recursive: true, force: true });

    const events: ProgressEvent[] = [];
    const ctrl = new AbortController();
    const hooked = await verify({ ...opts(), onProgress: (e) => void events.push(e), signal: ctrl.signal });
    expect(reportBytes()).toBe(bytesPlain);
    expect(hooked.reportSha).toBe(plain.reportSha);

    // Every stage is announced in pipeline order, and nothing carries a timing.
    const started = events.filter((e) => e.status === "start").map((e) => e.stage);
    const order = [...new Set(started)];
    expect(order).toEqual(STAGES.filter((s) => order.includes(s)));
    expect(order).toEqual(expect.arrayContaining(["snapshot", "facts", "rules", "probe", "score", "write"]));
    expect(events.every((e) => Object.keys(e).every((k) => ["stage", "status", "detail", "current", "total"].includes(k)))).toBe(true);
    expect(events.find((e) => e.stage === "rules" && e.detail)?.detail).toMatch(/^[A-Z]+-\d+$|^[\w-]+$/);
    expect(leftovers()).toEqual([]);
  }, TIMEOUT);

  it("emits detail events at the real loop points (facts per file, rules, coverage, probe sites) and done counts", async () => {
    rmSync(join(demo.repo, ".aicek"), { recursive: true, force: true });
    const events: ProgressEvent[] = [];
    await verify({ ...opts(), factsCache: false, onProgress: (e) => void events.push(e) });
    const of = (stage: string, status: string) => events.filter((e) => e.stage === stage && e.status === status);

    const facts = of("facts", "update");
    expect(facts.length).toBeGreaterThan(2);
    expect(facts.every((e) => /^(head|base) \S+\.tsx?$/.test(e.detail ?? "") && e.current! >= 1 && e.current! <= e.total!)).toBe(true);
    expect(facts.some((e) => e.detail!.startsWith("base "))).toBe(true);
    expect(facts.some((e) => e.detail!.startsWith("head "))).toBe(true);
    expect(of("facts", "done")[0]!.detail).toMatch(/^\d+ files$/);
    expect(of("snapshot", "done")[0]!.detail).toMatch(/^\d+ files$/);

    const rules = of("rules", "update");
    expect(rules.length).toBeGreaterThan(0);
    const perRule = rules.filter((e) => e.current !== undefined);
    expect(perRule.map((e) => e.current)).toEqual(perRule.map((_, i) => i + 1));   // nested loops add detail, not counts
    expect(perRule.every((e) => /^[A-Z]+-\d+$|^[\w-]+$/.test(e.detail ?? ""))).toBe(true);
    expect(of("rules", "done")[0]!.detail).toBe(`${perRule.length} rules`);

    expect(of("coverage", "update").some((e) => /^(head|base) /.test(e.detail ?? ""))).toBe(true);
    const probe = of("probe", "update");
    expect(probe.some((e) => e.current !== undefined && e.total !== undefined && /\.tsx?:\d+/.test(e.detail ?? ""))).toBe(true);
    // every update belongs to the stage that was running
    const order = ["snapshot", "coverage", "facts", "rules", "probe", "witness", "score", "write"];
    let max = 0;
    for (const e of events) {
      const i = order.indexOf(e.stage);
      expect(i).toBeGreaterThanOrEqual(max);
      max = i;
    }
  }, TIMEOUT);
});

describe("cache hits", () => {
  it("a facts cache hit is reported as cached", async () => {
    rmSync(join(demo.repo, ".aicek"), { recursive: true, force: true });
    await verify(opts());   // fills the cache
    const events: ProgressEvent[] = [];
    await verify({ ...opts(), onProgress: (e) => void events.push(e) });
    const facts = events.filter((e) => e.stage === "facts" && e.status === "update");
    expect(facts.some((e) => e.detail === "head cached")).toBe(true);
  }, TIMEOUT);
});

describe("a failing listener", () => {
  it("never aborts the run or changes the report", async () => {
    rmSync(join(demo.repo, ".aicek"), { recursive: true, force: true });
    const plain = await verify(opts());
    rmSync(join(demo.repo, ".aicek"), { recursive: true, force: true });
    const hooked = await verify({ ...opts(), onProgress: () => { throw new Error("boom"); } });
    expect(hooked.reportSha).toBe(plain.reportSha);
    expect(existsSync(join(demo.repo, ".aicek", "report.json"))).toBe(true);
  }, TIMEOUT);
});

describe("cancellation", () => {
  it("an already aborted signal runs nothing and writes nothing", async () => {
    rmSync(join(demo.repo, ".aicek"), { recursive: true, force: true });
    const ctrl = new AbortController();
    ctrl.abort();
    await expect(verify({ ...opts(), signal: ctrl.signal })).rejects.toBeInstanceOf(CancelledError);
    expect(existsSync(join(demo.repo, ".aicek", "report.json"))).toBe(false);
  }, TIMEOUT);

  it.each(["coverage", "probe"] as const)("aborting while the %s stage runs its tests kills them and removes the temp copies", async (stage) => {
    rmSync(join(demo.repo, ".aicek"), { recursive: true, force: true });
    const ctrl = new AbortController();
    const t0 = performance.now();
    let abortedAt = 0;
    const p = verify({
      ...opts(),
      signal: ctrl.signal,
      onProgress: (e) => {
        if (e.stage === stage && e.status === "start") {
          setTimeout(() => {
            abortedAt = performance.now();
            ctrl.abort();
          }, 700);
        }
      },
    });
    await expect(p).rejects.toBeInstanceOf(CancelledError);
    expect(abortedAt).toBeGreaterThan(t0);
    expect(performance.now() - abortedAt).toBeLessThan(10_000);   // the stage did not run to the end
    expect(existsSync(join(demo.repo, ".aicek", "report.json"))).toBe(false);
    expect(leftovers()).toEqual([]);
  }, TIMEOUT);

  it("the same input still gives the same report after a cancelled run", async () => {
    const again = await verify(opts());
    const first = reportBytes();
    const second = await verify(opts());
    expect(second.reportSha).toBe(again.reportSha);
    expect(reportBytes()).toBe(first);
  }, TIMEOUT);
});
