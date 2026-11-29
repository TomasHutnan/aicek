import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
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
requires: aicek 0.2.3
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

  describe("class naming", () => {
    const classRepo = (config: string, extra: Record<string, string> = {}): string => {
      const repo = initRepo();
      write(repo, {
        "aicek.yml": config,
        "src/services/OrderService.ts": "export class OrderService {}\n",
        "src/services/PayService.ts": "export default class PayService {}\n",
        "src/services/BaseService.ts": "export abstract class BaseService {}\n\nexport const x = 1;\n",
        "src/other/Odd.ts": "export class Odd {}\nexport class Even {}\nexport class OtherService {}\n",
        ...extra,
      });
      gitc(repo, "add", "-A");
      commit(repo, "fixture");
      return repo;
    };

    it("proposes a class-suffix rule in the ast-grep shape; mixed directories give none", async () => {
      const res = await run(classRepo(CONFIG));
      const naming = res.file.proposals.filter((x) => x.name.startsWith("naming-"));
      expect(naming.map((x) => x.id)).toEqual(["convention:naming-services-service"]);
      const p = naming[0]!;
      expect(p.entry).toEqual({ uses: "ast-grep", rule: "rules/naming-services-service.yml", severity: "medium" });
      expect(p.support).toBe(3);
      expect(p.opportunities).toBe(3);
      expect(p.confidence).toBe(1);
      expect(p.evidence.map((e) => e.loc)).toEqual(["src/services/BaseService.ts:1", "src/services/OrderService.ts:1", "src/services/PayService.ts:1"]);
      const rule = p.ruleFiles[0]!.content;
      expect(rule).toContain("kind: type_identifier");
      expect(rule).toContain("abstract_class_declaration");
      expect(rule).toContain('regex: "Service$"');
      expect(rule).toContain('"src/services/*.ts"');
    });

    it("needs three classes and unanimity", async () => {
      const two = classRepo(CONFIG, { "src/services/BaseService.ts": "export const x = 1;\n" });
      expect((await run(two)).file.proposals.some((x) => x.name.startsWith("naming-"))).toBe(false);
      const odd = classRepo(CONFIG, { "src/services/Helper.ts": "export class Helper {}\n" });
      expect((await run(odd)).file.proposals.some((x) => x.name.startsWith("naming-"))).toBe(false);
    });

    it("does not propose what a convention already checks, by name or by rule file", async () => {
      const rule = 'id: service-naming\nlanguage: typescript\nrule:\n  kind: type_identifier\n  inside:\n    kind: class_declaration\n    field: name\n  not:\n    regex: "Service$"\nfiles: ["src/services/**/*.ts"]\n';
      const owned = CONFIG.replace("conventions: {}", "conventions:\n  service-naming:\n    uses: ast-grep\n    rule: rules/service-naming.yml\n    severity: blocker");
      const byRule = await run(classRepo(owned, { "rules/service-naming.yml": rule }));
      expect(byRule.file.proposals.some((x) => x.name.startsWith("naming-"))).toBe(false);
      const byName = owned.replace("service-naming:", "naming-services-service:");
      const res = await run(classRepo(byName, { "rules/service-naming.yml": "id: x\n" }));
      expect(res.file.proposals.some((x) => x.id === "convention:naming-services-service")).toBe(false);
    });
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

describe("reconfig hardening", () => {
  const fake = (answer: unknown): LlmClient => ({ model: "fake", complete: async () => JSON.stringify(answer) });

  it("ignores previous drafts whose rule path escapes rules/ and never writes them", async () => {
    const repo = makeRepo();
    await run(repo);
    const f = join(repo, ".aicek/reconfig/proposals.json");
    const doc = JSON.parse(readFileSync(f, "utf8"));
    doc.proposals.push({ id: "convention:evil", kind: "convention", source: "drafted", name: "evil", support: 1, opportunities: 1, confidence: 1, evidence: [], summary: "", entry: { uses: "ast-grep", rule: "../evil.yml", severity: "low" }, yaml: "", ruleFiles: [{ path: "../../evil.yml", content: "x" }] });
    writeFileSync(f, JSON.stringify(doc));
    const res = await run(repo);
    expect(res.file.proposals.some((p) => p.id === "convention:evil")).toBe(false);
    expect(existsSync(join(repo, ".aicek/evil.yml"))).toBe(false);
    expect(existsSync(join(repo, "evil.yml"))).toBe(false);
  });

  it("--accept refuses to write through a symlinked rules directory", async () => {
    const repo = makeRepo();
    const outside = tempDir("aicek-outside-");
    symlinkSync(outside, join(repo, "rules"));
    await expect(run(repo, { accept: ["convention:layer-domain-no-web"] })).rejects.toThrow(/symlink|outside/);
    expect(readdirSync(outside)).toEqual([]);
    expect(readFileSync(join(repo, "aicek.yml"), "utf8")).toBe(CONFIG);
  });

  it("--accept refuses a dangling symlink at the rule file", async () => {
    const repo = makeRepo();
    mkdirSync(join(repo, "rules"));
    const outside = join(tempDir("aicek-outside-"), "target.cjs");
    symlinkSync(outside, join(repo, "rules/layer-domain-no-web.cjs"));
    await expect(run(repo, { accept: ["convention:layer-domain-no-web"] })).rejects.toThrow(/symlink/);
    expect(existsSync(outside)).toBe(false);
  });

  it("a dependency-cruiser draft that the tool rejects is reported, not a crash", async () => {
    const repo = makeRepo();
    const conv = { kind: "convention", name: "bad-dc", policy_file: null, policy_symbol: null, used_by: [], uses: "dependency-cruiser", severity: "low", rule_content: JSON.stringify({ forbidden: [{ bogus: 1 }] }), explanation: "", not_covered: null };
    const res = await run(repo, { drafts: ["x"], client: fake(conv) });
    expect(res.rejectedDrafts[0]!.reason).toContain("dependency-cruiser");
  });

  it("does not propose a layer from root-level files", async () => {
    const repo = initRepo();
    write(repo, {
      "aicek.yml": CONFIG.replace('["src/**/*.ts"]', '["**/*.ts"]'),
      "a.ts": "export const a = 1;\n", "b.ts": "export const b = 1;\n", "c.ts": "export const c = 1;\n",
      "lib/x.ts": `import { a } from "../a.js";\nexport const x = a;\n`,
      "lib/y.ts": `import { b } from "../b.js";\nexport const y = b;\n`,
    });
    gitc(repo, "add", "-A");
    commit(repo, "root");
    const res = await run(repo);
    expect(res.file.proposals.filter((p) => p.id.startsWith("convention:layer"))).toEqual([]);
  });
});
