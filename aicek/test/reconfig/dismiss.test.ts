import { cpSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { parseCli } from "../../src/cli.js";
import { loadConfig } from "../../src/config/load.js";
import { ConfigError } from "../../src/errors.js";
import { buildReport } from "../../src/engine.js";
import { reconfig, renderProposals } from "../../src/reconfig/index.js";
import { cleanupTemps, commit, gitc, initRepo, remove, tempDir, write } from "../source/helpers.js";

afterAll(cleanupTemps);

const here = dirname(fileURLToPath(import.meta.url));
const demoB = resolve(here, "../fixtures/facts/demo-b");

const CONFIG = `version: 1
requires: aicek 0.2.3
language: typescript
source: ["src/**/*.ts"]
tests: ["tests/**/*.spec.ts"]
# the owner's comment
policies: {}
conventions: {}
`;

const IMPORT = `import type { Order } from "../orders/types.js";\n`;
/** Two copies of one condition, neither the sole return of an exported function: a near-miss. */
const NEAR: Record<string, string> = {
  "src/near/a.ts": `${IMPORT}function sortA(o: Order): number {\n  if (o.ready && o.hold) return 1;\n  return 0;\n}\nexport const useA = sortA;\n`,
  "src/near/b.ts": `${IMPORT}function sortB(o: Order): number {\n  if (o.ready && o.hold) return 2;\n  return 0;\n}\nexport const useB = sortB;\n`,
};

function makeRepo(extra: Record<string, string> = NEAR): string {
  const repo = initRepo();
  cpSync(demoB, repo, { recursive: true });
  write(repo, { "aicek.yml": CONFIG, ...extra });
  gitc(repo, "add", "-A");
  commit(repo, "fixture");
  return repo;
}

const run = (repo: string, extra: Partial<Parameters<typeof reconfig>[0]> = {}) =>
  reconfig({ repoRoot: repo, target: { mode: "tree" }, cacheRoot: tempDir("aicek-cache-"), ...extra });
const yml = (repo: string): string => readFileSync(join(repo, "aicek.yml"), "utf8");
const nearIds = (res: Awaited<ReturnType<typeof run>>): string[] => res.file.notProposed.flatMap((n) => (n.id?.startsWith("near-miss:") ? [n.id] : []));

describe("near-miss ids", () => {
  it("are stable when the code moves, is renamed, reformatted, negated or its files are reordered", async () => {
    const repo = makeRepo();
    const first = nearIds(await run(repo));
    expect(first).toHaveLength(1);
    expect(first[0]).toMatch(/^near-miss:[0-9a-f]{12}$/);
    remove(repo, "src/near/a.ts", "src/near/b.ts");
    write(repo, {
      "src/zzz/deep/first.ts": `import type { Order } from "../../orders/types.js";\nfunction renamed(o: Order): number {\n    if (\n      o.hold   &&\n      o.ready\n    ) { return 5 }\n    return 0\n}\nexport const x = renamed;\n`,
      "src/aaa/second.ts": `import type { Order } from "../orders/types.js";\nfunction other(o: Order): boolean {\n  const skip = !(o.ready && o.hold);\n  if (skip) return false;\n  return true;\n}\nfunction third(o: Order) { if (!(o.ready && o.hold)) { return 1; } return 2; }\nexport const y = [other, third];\n`,
    });
    const second = await run(repo);
    expect(nearIds(second)).toEqual(first);
    expect(second.file.notProposed.find((n) => n.id === first[0])!.site).toMatch(/^src\//);
  });

  it("differ for different conditions and the id is printed in the terminal line", async () => {
    const repo = makeRepo({
      ...NEAR,
      "src/near/c.ts": `${IMPORT}function c1(o: Order): number {\n  if (o.ready || o.hold) return 1;\n  return 0;\n}\nfunction c2(o: Order): number {\n  if (o.ready || o.hold) return 2;\n  return 0;\n}\nexport const useC = [c1, c2];\n`,
    });
    const res = await run(repo);
    const ids = nearIds(res);
    expect(new Set(ids).size).toBe(2);
    const text = renderProposals(res.file.proposals, res.file.notProposed, res.outDirRel, { dismissed: res.file.dismissed, show: false });
    for (const id of ids) expect(text).toContain(`[${id}]`);
  });
});

describe("reconfig --dismiss", () => {
  it("writes sorted entries, keeps comments, and filters later runs", async () => {
    const repo = makeRepo();
    const id = nearIds(await run(repo))[0]!;
    const res = await run(repo, { dismiss: [id, "policy:canDispatch"], reason: "  sort comparators  " });
    expect(res.dismissedNow).toEqual([id, "policy:canDispatch"].sort());
    const text = yml(repo);
    expect(text).toContain("# the owner's comment");
    const cfg = loadConfig("aicek.yml", { content: text }).config;
    expect(cfg.reconfig?.dismissed).toEqual([id, "policy:canDispatch"].sort().map((i) => ({ id: i, reason: "sort comparators" })));
    expect(res.file.proposals.some((p) => p.id === "policy:canDispatch")).toBe(false);
    expect(res.file.notProposed.some((n) => n.id === id)).toBe(false);
    expect(res.file.dismissed.map((d) => d.present)).toEqual([true, true]);
    expect(readFileSync(join(repo, ".aicek/reconfig/proposed-aicek.yml"), "utf8")).not.toContain("PROPOSED by aicek reconfig (policy:canDispatch");

    const again = await run(repo);
    expect(again.file.proposals.some((p) => p.id === "policy:canDispatch")).toBe(false);
    expect(again.file.dismissed).toEqual(res.file.dismissed);
    const text2 = renderProposals(again.file.proposals, again.file.notProposed, again.outDirRel, { dismissed: again.file.dismissed, show: true });
    expect(text2).toContain("2 dismissed (aicek.yml -> reconfig.dismissed)");
    expect(text2).toContain("sort comparators");
    expect(text2).not.toContain("stale dismissal");
  });

  it("is byte-identical across runs", async () => {
    const repo = makeRepo();
    await run(repo, { dismiss: ["policy:canDispatch"], reason: "r" });
    const read = () => ["proposals.json", "proposed-aicek.yml"].map((n) => readFileSync(join(repo, ".aicek/reconfig", n), "utf8")).join("\n--\n");
    await run(repo);
    const first = read();
    await run(repo);
    expect(read()).toBe(first);
  });

  it("an unknown id writes nothing", async () => {
    const repo = makeRepo();
    const id = nearIds(await run(repo))[0]!;
    const res = await run(repo, { dismiss: [id, "near-miss:000000000000"], reason: "r" });
    expect(res.unknownDismissIds).toEqual(["near-miss:000000000000"]);
    expect(res.dismissedNow).toEqual([]);
    expect(yml(repo)).toBe(CONFIG);
  });

  it("needs a reason and refuses accept + dismiss of the same id", async () => {
    const repo = makeRepo();
    await expect(run(repo, { dismiss: ["policy:canDispatch"] })).rejects.toThrow(/--reason/);
    await expect(run(repo, { dismiss: ["policy:canDispatch"], reason: " " })).rejects.toThrow(/--reason/);
    await expect(run(repo, { dismiss: ["policy:canDispatch"], reason: "r", accept: ["policy:canDispatch"] })).rejects.toThrow(/both accept and dismiss/);
    await expect(run(repo, { dismiss: ["policy:canDispatch"], reason: "r", acceptAll: true })).rejects.toThrow(/both accept and dismiss/);
    expect(yml(repo)).toBe(CONFIG);
    expect(() => parseCli(["reconfig", "--dismiss", "policy:x"])).toThrow(/--reason/);
    expect(() => parseCli(["reconfig", "--dismiss", "policy:x", "--accept", "policy:x", "--reason", "r"])).toThrow(/both accept and dismiss/);
    expect(() => parseCli(["reconfig", "--reason", "r"])).toThrow();
    expect(parseCli(["reconfig", "--dismiss", "a:b", "c:d", "--reason", "r", "--show-dismissed"])).toMatchObject({ dismiss: ["a:b", "c:d"], reason: "r", showDismissed: true });
  });

  it("dismissing an already dismissed id is a no-op", async () => {
    const repo = makeRepo();
    await run(repo, { dismiss: ["policy:canDispatch"], reason: "first" });
    const before = yml(repo);
    const res = await run(repo, { dismiss: ["policy:canDispatch"], reason: "second" });
    expect(res.alreadyDismissed).toEqual(["policy:canDispatch"]);
    expect(res.dismissedNow).toEqual([]);
    expect(yml(repo)).toBe(before);
  });

  it("reports a dismissal whose target is gone as stale", async () => {
    const repo = makeRepo();
    const id = nearIds(await run(repo))[0]!;
    await run(repo, { dismiss: [id], reason: "r" });
    remove(repo, "src/near/a.ts", "src/near/b.ts");
    const res = await run(repo);
    expect(res.file.dismissed).toEqual([{ id, reason: "r", present: false }]);
    const text = renderProposals(res.file.proposals, res.file.notProposed, res.outDirRel, { dismissed: res.file.dismissed, show: false });
    expect(text).toContain(`stale dismissal: ${id} (no longer found; remove it from aicek.yml)`);
    expect(text).not.toContain("1 dismissed");
  });
});

describe("verify ignores dismissals", () => {
  it("report and config hash are unchanged by reconfig.dismissed", async () => {
    const withDismissals = `${CONFIG}reconfig:\n  dismissed:\n    - id: near-miss:abcdef123456\n      reason: not a rule\n`;
    const build = async (config: string) => {
      const repo = makeRepo();
      write(repo, { "aicek.yml": config });
      const { report } = await buildReport({ repoRoot: repo, target: { mode: "tree" }, cacheRoot: tempDir("aicek-cache-"), stages: undefined as never });
      const { input: _input, ...rest } = report as unknown as Record<string, unknown>;
      return rest;
    };
    const a = await build(CONFIG);
    const b = await build(withDismissals);
    expect(b).toEqual(a);
    expect((b as { config: { hash: string } }).config.hash).toBe((a as { config: { hash: string } }).config.hash);
  }, 120_000);
});

describe("config schema: reconfig.dismissed", () => {
  const load = (extra: string) => loadConfig("aicek.yml", { content: CONFIG + extra });
  it("accepts a list and defaults to none", () => {
    expect(loadConfig("aicek.yml", { content: CONFIG }).config.reconfig).toBeUndefined();
    expect(load("reconfig: {}\n").config.reconfig?.dismissed).toEqual([]);
    expect(load("reconfig:\n  dismissed:\n    - { id: 'policy:a', reason: why }\n").config.reconfig?.dismissed).toEqual([{ id: "policy:a", reason: "why" }]);
  });
  it("rejects duplicates with the line of the second entry, empty reasons and unknown keys", () => {
    const dup = "reconfig:\n  dismissed:\n    - { id: 'policy:a', reason: x }\n    - { id: 'policy:a', reason: y }\n";
    try {
      load(dup);
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(ConfigError);
      expect((e as ConfigError).line).toBe(CONFIG.split("\n").length + 3);
      expect((e as ConfigError).message).toMatch(/duplicate dismissal policy:a/);
    }
    expect(() => load("reconfig:\n  dismissed:\n    - { id: 'policy:a', reason: '  ' }\n")).toThrow(/reason/);
    expect(() => load("reconfig:\n  dismissed:\n    - { id: 'policy:a' }\n")).toThrow(ConfigError);
    expect(() => load("reconfig:\n  dismissed:\n    - { id: 'policy:a', reason: x, extra: 1 }\n")).toThrow(/extra/);
    expect(() => load("reconfig:\n  other: 1\n")).toThrow(ConfigError);
    expect(() => load("reconfig:\n  dismissed:\n    - { id: nocolon, reason: x }\n")).toThrow(ConfigError);
  });
});

describe("terminal safety", () => {
  it("control characters in a dismissal reason or id are escaped", () => {
    const out = renderProposals([], [], ".aicek", { dismissed: [{ id: "near-miss:\u001b[31mx", reason: "ok\u001b]8;;evil\u0007\nfake line", present: false }], show: true });
    expect(out).not.toMatch(/\u001b|\u0007/);
    expect(out).toContain("\\x1b");
    expect(out.split("\n").filter((l) => l.startsWith("fake line"))).toHaveLength(0);
  });
});
