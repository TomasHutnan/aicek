import { cpSync, existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { loadConfig } from "../../src/config/load.js";
import { reconfig, type LlmClient } from "../../src/reconfig/index.js";
import { cleanupTemps, commit, gitc, initRepo, tempDir, write } from "../source/helpers.js";

afterAll(cleanupTemps);

const here = dirname(fileURLToPath(import.meta.url));
const demoB = resolve(here, "../fixtures/facts/demo-b");

const CONFIG = `version: 1
requires: aicek 0.1.0
language: typescript
source: ["src/**/*.ts"]
tests: ["tests/**/*.spec.ts"]
# the owner's comment
policies: {}
conventions: {}
`;

const layered = (n: number, dir: string, imports: string): Record<string, string> =>
  Object.fromEntries(Array.from({ length: n }, (_, i) => [`src/${dir}/f${i}.ts`, `${imports}export function ${dir}Fn${i}Handler(): number { return ${i}; }\n`]));

function makeRepo(): string {
  const repo = initRepo();
  cpSync(demoB, repo, { recursive: true });
  write(repo, {
    "aicek.yml": CONFIG,
    ...layered(3, "domain", ""),
    ...layered(2, "web", `import { domainFn0Handler } from "../domain/f0.js";\nvoid domainFn0Handler;\n`),
    // naming: eleven exported functions in src/handlers, ten end in Handler
    ...Object.fromEntries(["a", "b", "c", "d", "e", "f", "g", "h", "i", "j"].map((n) => [`src/handlers/${n}.ts`, `export function ${n}Handler(): number { return 1; }\n`])),
    "src/handlers/odd.ts": "export function oddThing(): number { return 1; }\n",
  });
  gitc(repo, "add", "-A");
  commit(repo, "fixture");
  return repo;
}

const run = (repo: string, extra: Partial<Parameters<typeof reconfig>[0]> = {}) =>
  reconfig({ repoRoot: repo, target: { mode: "at", commit: "HEAD" }, cacheRoot: tempDir("aicek-cache-"), ...extra });

describe("reconfig mining", () => {
  it("proposes canDispatch as a policy with its handlers", async () => {
    const repo = makeRepo();
    const res = await run(repo);
    const p = res.file.proposals.find((x) => x.id === "policy:canDispatch")!;
    expect(p).toBeDefined();
    expect(p.entry).toEqual({
      file: "src/orders/policy.ts",
      used_by: {
        apiDispatch: "src/api.ts#apiDispatch",
        batchDispatch: "src/batch.ts#batchDispatch",
        portalDispatch: "src/portal.ts#portalDispatch",
      },
    });
    expect(p.support).toBe(3);
    expect(p.confidence).toBe(1);
    expect(p.evidence.map((e) => e.loc)).toEqual([...p.evidence.map((e) => e.loc)].sort());
    expect(p.evidence.some((e) => e.loc.startsWith("src/api.ts:"))).toBe(true);
  });

  it("is byte-identical across two runs", async () => {
    const repo = makeRepo();
    await run(repo);
    const read = () => ["proposals.json", "proposed-aicek.yml", "rules"].map((n) => n).map((n) => (n === "rules" ? "" : readFileSync(join(repo, ".aicek/reconfig", n), "utf8"))).join("\n--\n");
    const first = read();
    await run(repo);
    expect(read()).toBe(first);
  });

  it("proposes a dependency-cruiser layer and a naming convention with rule files", async () => {
    const repo = makeRepo();
    const res = await run(repo);
    const layer = res.file.proposals.find((x) => x.id === "convention:layer-domain-no-web")!;
    expect(layer.entry).toEqual({ uses: "dependency-cruiser", rule: "rules/layer-domain-no-web.cjs", severity: "medium" });
    expect(layer.support).toBe(3);
    expect(layer.evidence.map((e) => e.loc)).toEqual(["src/web/f0.ts:1", "src/web/f1.ts:1"]);
    expect(existsSync(join(repo, ".aicek/reconfig/rules/layer-domain-no-web.cjs"))).toBe(true);
    const naming = res.file.proposals.find((x) => x.name === "naming-handlers-handler")!;
    expect(naming.support).toBe(10);
    expect(naming.opportunities).toBe(11);
    expect(naming.evidence.some((e) => e.note === "exception: oddThing")).toBe(true);
  });

  it("proposed-aicek.yml is a valid config, marks proposals and keeps comments; aicek.yml is untouched", async () => {
    const repo = makeRepo();
    await run(repo);
    const text = readFileSync(join(repo, ".aicek/reconfig/proposed-aicek.yml"), "utf8");
    expect(text).toContain("# the owner's comment");
    expect(text).toContain("PROPOSED by aicek reconfig (policy:canDispatch");
    const cfg = loadConfig("aicek.yml", { content: text }).config;
    expect(Object.keys(cfg.policies)).toEqual(["canDispatch"]);
    expect(readFileSync(join(repo, "aicek.yml"), "utf8")).toBe(CONFIG);
  });
});

describe("reconfig --accept", () => {
  it("writes the chosen proposals and their rule files into the repo", async () => {
    const repo = makeRepo();
    const res = await run(repo, { accept: ["policy:canDispatch", "convention:layer-domain-no-web"] });
    expect(res.accepted).toEqual(["policy:canDispatch", "convention:layer-domain-no-web"].sort((a, b) => res.file.proposals.findIndex((p) => p.id === a) - res.file.proposals.findIndex((p) => p.id === b)));
    const text = readFileSync(join(repo, "aicek.yml"), "utf8");
    const cfg = loadConfig("aicek.yml", { content: text }).config;
    expect(cfg.policies.canDispatch?.file).toBe("src/orders/policy.ts");
    expect(cfg.conventions["layer-domain-no-web"]?.rule).toBe("rules/layer-domain-no-web.cjs");
    expect(text).toContain("# the owner's comment");
    expect(existsSync(join(repo, "rules/layer-domain-no-web.cjs"))).toBe(true);
  });

  it("writes nothing when an id is unknown", async () => {
    const repo = makeRepo();
    const res = await run(repo, { accept: ["policy:canDispatch", "policy:nope"] });
    expect(res.unknownIds).toEqual(["policy:nope"]);
    expect(readFileSync(join(repo, "aicek.yml"), "utf8")).toBe(CONFIG);
  });
});

describe("reconfig --draft (fake LLM)", () => {
  const fake = (answer: unknown): LlmClient => ({ model: "fake", complete: async () => JSON.stringify(answer) });
  const base = {
    kind: "policy", name: "dispatchRule", policy_file: "src/orders/policy.ts", policy_symbol: "canDispatch",
    used_by: [{ label: "api", ref: "src/api.ts#apiDispatch" }], uses: null, severity: null, rule_content: null,
    explanation: "orders go through canDispatch", not_covered: null,
  };

  it("accepts a valid policy draft and marks it as drafted by the LLM", async () => {
    const repo = makeRepo();
    const res = await run(repo, { drafts: ["orders can only be dispatched through canDispatch"], client: fake(base) });
    const p = res.file.proposals.find((x) => x.id === "policy:dispatchRule")!;
    expect(p.source).toBe("drafted");
    expect(p.entry).toEqual({ file: "src/orders/policy.ts", symbol: "canDispatch", used_by: { api: "src/api.ts#apiDispatch" } });
    expect(readFileSync(join(repo, ".aicek/reconfig/proposed-aicek.yml"), "utf8")).toContain("drafted by LLM");
    // kept by the next run
    const again = await run(repo);
    expect(again.file.proposals.some((x) => x.id === "policy:dispatchRule")).toBe(true);
  });

  it("rejects a draft naming a function that does not exist", async () => {
    const repo = makeRepo();
    const bad = { ...base, used_by: [{ label: "x", ref: "src/api.ts#ghost" }] };
    const res = await run(repo, { drafts: ["x"], client: fake(bad) });
    expect(res.rejectedDrafts[0]!.reason).toContain("src/api.ts#ghost does not exist");
    expect(res.file.proposals.some((x) => x.id === "policy:dispatchRule")).toBe(false);
  });

  it("validates a convention draft with ast-grep and reports its hits", async () => {
    const repo = makeRepo();
    const rule = `id: no-odd\nlanguage: typescript\nseverity: warning\nmessage: no\nrule:\n  kind: function_declaration\n  has:\n    field: name\n    regex: "^oddThing$"\nfiles:\n  - "src/**/*.ts"\n`;
    const conv = { ...base, kind: "convention", name: "no-odd", policy_file: null, policy_symbol: null, used_by: [], uses: "ast-grep", severity: "low", rule_content: rule };
    const res = await run(repo, { drafts: ["x"], client: fake(conv) });
    const p = res.file.proposals.find((x) => x.id === "convention:no-odd")!;
    expect(p.draft?.hits).toBe(1);
    expect(p.evidence[0]!.loc).toBe("src/handlers/odd.ts:1");
    const broken = await run(repo, { drafts: ["y"], client: fake({ ...conv, name: "bad", rule_content: "id: bad\nrule: [oops" }) });
    expect(broken.rejectedDrafts.length).toBe(1);
  });
});
