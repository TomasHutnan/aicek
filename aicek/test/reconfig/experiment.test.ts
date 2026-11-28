/**
 * `reconfig --draft-experiment` on the real demo (patch-a, policy canDispatch) with a fake LLM client.
 * Needs demo/base/node_modules (`npm ci --ignore-scripts` there), like the probe demo tests.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { loadConfig } from "../../src/config/load.js";
import { parsesAsExpression } from "../../src/reconfig/experiment.js";
import { reconfig, type LlmClient } from "../../src/reconfig/index.js";
import { cleanupTemps, commit, gitc, initRepo, tempDir } from "../source/helpers.js";

afterAll(cleanupTemps);

const here = dirname(fileURLToPath(import.meta.url));
const demoBase = resolve(here, "../../../demo/base");
const demoNodeModules = join(demoBase, "node_modules");
const have = existsSync(join(demoNodeModules, ".bin", "vitest"));
if (!have) console.warn(`[reconfig] skipping experiment draft tests: run \`npm ci\` in ${demoBase} first`);
const it_ = have ? it : it.skip;

const PROSE = "every order needs a shipping label";
const PATH = "tests/requirements/shipping.req.ts";

const reqTest = (labels: Record<string, string>, extra = ""): string => `import { describe, expect, it } from "vitest";
import { portalDispatch } from "../../src/portal.js";
import { apiDispatch } from "../../src/api.js";
import { batchDispatch } from "../../src/batch.js";
import { makeOrder } from "../fixtures.js";

const handlers = { portal: portalDispatch, api: apiDispatch, batch: batchDispatch };

for (const [label, handler] of Object.entries(handlers)) {
  if (${JSON.stringify(Object.keys(labels))}.includes(label)) describe(label, () => {
    it("accepts a ready order with a label", () => {
      expect(handler(makeOrder()).status).toBe("dispatched");
    });
    it("rejects a ready order without a label", () => {
      expect(handler(makeOrder({ shippingLabel: ${"null"} })).status).toBe(${JSON.stringify("rejected")});
    });
  });
}
${extra}`;

const GOOD = reqTest({ portal: "", api: "", batch: "" });

/** demo/base + patch-a committed, with the demo's own experiment removed so a new one can be drafted. */
function repoPatchA(keepExperiment = false): string {
  const repo = initRepo();
  const files = execFileSync("git", ["ls-files", "-co", "--exclude-standard"], { cwd: demoBase, encoding: "utf8" }).split("\n").filter(Boolean);
  const tarball = join(tempDir("aicek-exp-tar-"), "demo.tar");
  execFileSync("tar", ["cf", tarball, ...files], { cwd: demoBase });
  execFileSync("tar", ["xf", tarball, "-C", repo]);
  gitc(repo, "add", "-A");
  gitc(repo, "commit", "-q", "-m", "main");
  gitc(repo, "apply", resolve(demoBase, "../patches/A.diff"));
  const cfg = readFileSync(join(repo, "aicek.yml"), "utf8").replace(keepExperiment ? /^$/ : /    experiment:\n      requirement: .*\n      tests: .*\n/, "");
  if (!keepExperiment) expect(cfg).not.toContain("experiment");
  execFileSync("node", ["-e", `require("fs").writeFileSync(${JSON.stringify(join(repo, "aicek.yml"))}, ${JSON.stringify(cfg)})`]);
  gitc(repo, "add", "-A");
  commit(repo, "patch-a, no experiment");
  symlinkSync(demoNodeModules, join(repo, "node_modules"), "dir");
  return repo;
}

const fake = (answer: unknown, seen: string[] = []): LlmClient => ({
  model: "fake",
  async complete(req) {
    seen.push(req.user);
    return JSON.stringify(answer);
  },
});
const answer = (over: { requirement?: string; path?: string; content?: string } = {}) => ({
  requirement: over.requirement ?? "$subject.shippingLabel != null",
  testFile: { path: over.path ?? PATH, content: over.content ?? GOOD },
  explanation: "orders without a label are rejected",
});

const draft = (repo: string, client: LlmClient, extra: Partial<Parameters<typeof reconfig>[0]> = {}) =>
  reconfig({ repoRoot: repo, target: { mode: "at", commit: "HEAD" }, cacheRoot: tempDir("aicek-exp-cache-"), client, experimentDrafts: [{ policy: "canDispatch", prose: PROSE }], ...extra });

const reasonOf = (r: Awaited<ReturnType<typeof draft>>): string => r.rejectedDrafts.map((x) => x.reason).join("\n");

describe("reconfig --draft-experiment", () => {
  it_("proposes a valid draft, with the prompt carrying source, handlers, fixture and example", async () => {
    const repo = repoPatchA();
    const seen: string[] = [];
    const r = await draft(repo, fake(answer(), seen));
    expect(r.rejectedDrafts).toEqual([]);
    const p = r.file.proposals.find((x) => x.id === "experiment:canDispatch")!;
    expect(p).toMatchObject({ kind: "experiment", source: "drafted", name: "canDispatch", entry: { requirement: "$subject.shippingLabel != null", tests: PATH } });
    expect(p.testFile).toEqual({ path: PATH, content: GOOD });
    expect(p.yaml).toContain("experiment:");
    expect(seen[0]).toContain("export function canDispatch");
    expect(seen[0]).toContain("api: src/api.ts#apiDispatch");
    expect(seen[0]).toContain("makeOrder");
    expect(seen[0]).toContain("shippingLabel");
    expect(seen[0]).toContain("tests/**/*.spec.ts");
    // nothing reaches the repo without --accept
    expect(existsSync(join(repo, PATH))).toBe(false);
    expect(readFileSync(join(repo, "aicek.yml"), "utf8")).not.toContain("experiment");
    const proposed = readFileSync(join(repo, ".aicek/reconfig/proposed-aicek.yml"), "utf8");
    expect(proposed).toContain("PROPOSED by aicek reconfig (experiment:canDispatch; drafted by LLM)");
    expect(loadConfig("aicek.yml", { content: proposed }).config.policies.canDispatch?.experiment?.tests).toBe(PATH);
    expect(readFileSync(join(repo, ".aicek/reconfig/files", PATH), "utf8")).toBe(GOOD);
  }, 120_000);

  it_("--accept writes the config entry and the test file; a stored draft survives a later run", async () => {
    const repo = repoPatchA();
    await draft(repo, fake(answer()));
    const r = await reconfig({ repoRoot: repo, target: { mode: "at", commit: "HEAD" }, cacheRoot: tempDir("aicek-exp-cache-"), accept: ["experiment:canDispatch"] });
    expect(r.accepted).toEqual(["experiment:canDispatch"]);
    const exp = loadConfig("aicek.yml", { content: readFileSync(join(repo, "aicek.yml"), "utf8") }).config.policies.canDispatch?.experiment;
    expect(exp).toEqual({ requirement: "$subject.shippingLabel != null", tests: PATH });
    expect(readFileSync(join(repo, PATH), "utf8")).toBe(GOOD);
  }, 120_000);

  it_("--accept refuses to write through a symlinked directory and writes nothing", async () => {
    const repo = repoPatchA();
    await draft(repo, fake(answer()));
    const outside = tempDir("aicek-exp-outside-");
    rmSync(join(repo, "tests/requirements"), { recursive: true });
    symlinkSync(outside, join(repo, "tests/requirements"), "dir");
    const before = readFileSync(join(repo, "aicek.yml"), "utf8");
    await expect(reconfig({ repoRoot: repo, target: { mode: "tree" }, cacheRoot: tempDir("aicek-exp-cache-"), accept: ["experiment:canDispatch"] })).rejects.toThrow(/symlink/);
    expect(existsSync(join(outside, "shipping.req.ts"))).toBe(false);
    expect(readFileSync(join(repo, "aicek.yml"), "utf8")).toBe(before);
  }, 120_000);

  const rejected: [string, ReturnType<typeof answer>, RegExp][] = [
    ["tests that pass on head", answer({ content: GOOD.replace('toBe("rejected")', 'toBe("dispatched")') }), /already pass on the unmodified code/],
    ["a missing describe", answer({ content: reqTest({ portal: "", api: "" }) }), /no tests for batch/],
    ["an extra top-level describe", answer({ content: `${GOOD}\ndescribe("other", () => { it("x", () => { expect(1).toBe(2); }); });\n` }), /no used_by label: "other"/],
    ["a test file that does not load", answer({ content: 'import { nope } from "./does-not-exist.js";\n' }), /failed to load/],
    ["tests that still fail with the requirement injected", answer({ content: GOOD.replace('toBe("dispatched")', 'toBe("nonsense")') }), /still fail for .* after injecting/],
    ["a path matching the test globs", answer({ path: "tests/shipping.spec.ts" }), /matches the normal test globs/],
    ["a path outside the repo", answer({ path: "../outside.req.ts" }), /not inside the repo/],
    ["an absolute path", answer({ path: "/tmp/x.req.ts" }), /not inside the repo/],
    ["a non-canonical path", answer({ path: "tests/./requirements/x.req.ts" }), /not canonical/],
    ["a path without .req.ts", answer({ path: "tests/requirements/x.ts" }), /must end in \.req\.ts/],
    ["an existing path", answer({ path: "tests/requirements/label.req.ts" }), /already exists/],
    ["a requirement that doesn't type-check", answer({ requirement: "$subject.noSuchField != null" }), /does not type-check/],
    ["a requirement without $subject", answer({ requirement: "true" }), /\$subject/],
    ["a requirement that is not one expression", answer({ requirement: "$subject.shippingLabel != null); evil(" }), /not a TypeScript expression|single expression/],
  ];
  for (const [name, ans, re] of rejected) {
    it_(`not proposed: ${name}`, async () => {
      const repo = repoPatchA();
      const r = await draft(repo, fake(ans));
      expect(r.file.proposals.filter((p) => p.kind === "experiment")).toEqual([]);
      expect(reasonOf(r)).toMatch(re);
      expect(r.file.notProposed.some((n) => n.site.startsWith("draft-experiment: canDispatch"))).toBe(true);
      expect(existsSync(join(repo, ans.testFile.path.startsWith("tests/") ? ans.testFile.path : "tests/none"))).toBe(ans.testFile.path === "tests/requirements/label.req.ts");
    }, 120_000);
  }

  it_("rejects a policy that already has an experiment, and an unknown policy", async () => {
    const repo = repoPatchA();
    const r1 = await draft(repo, fake(answer()), { experimentDrafts: [{ policy: "nope", prose: PROSE }] });
    expect(reasonOf(r1)).toMatch(/policy nope does not exist/);
    const r2 = await draft(repoPatchA(true), fake(answer()));
    expect(reasonOf(r2)).toMatch(/policy canDispatch already has an experiment/);
  }, 120_000);
});

describe("parsesAsExpression", () => {
  it("accepts one expression only", () => {
    expect(parsesAsExpression("a.b != null && c")).toBeNull();
    expect(parsesAsExpression("a); b(")).not.toBeNull();
    expect(parsesAsExpression("a; b")).not.toBeNull();
    expect(parsesAsExpression("")).not.toBeNull();
  });
});
