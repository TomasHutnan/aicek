import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import picomatch from "picomatch";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { reconfig } from "../../src/reconfig/index.js";
import { familiesOf, globToRegex } from "../../src/reconfig/mine.js";
import { cleanupTemps, commit, gitc, initRepo, tempDir, write } from "../source/helpers.js";

afterAll(cleanupTemps);

const VERSION = (JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")) as { version: string }).version;

const CONFIG = `version: 1
requires: aicek ${VERSION}
language: typescript
source: ["src/**/*.ts"]
tests: ["src/**/*.test.ts"]
policies: {}
conventions: {}
`;

const mod = (path: string, body = ""): [string, string] => [path, `${body}export const v${path.replace(/[^a-z]/g, "")} = 1;\n`];
const files = (entries: [string, string][]): Record<string, string> => Object.fromEntries(entries);

// utils is a foundation; plug children are independent; eng children share eng/w; chain children depend on each other; svc children hold a service.ts class.
function fixture(): string {
  const repo = initRepo();
  write(repo, {
    "aicek.yml": CONFIG,
    ...files([mod("src/utils/a.ts"), mod("src/utils/b.ts"), mod("src/utils/c.ts")]),
    ...files(["a", "b", "c", "d"].map((n) => mod(`src/plug/${n}/index.ts`, `import { vsrcutilsats } from "../../utils/a.js";\nvoid vsrcutilsats;\n`))),
    // a test may import a sibling: the rule must exclude test files, mining ignores them
    "src/plug/a/index.test.ts": `import { vsrcplugbindexts } from "../b/index.js";\nvoid vsrcplugbindexts;\n`,
    ...files(["x", "y", "z", "w"].map((n) => mod(`src/eng/${n}/index.ts`, n === "y" || n === "z" ? `import { vsrcengwindexts } from "../w/index.js";\nvoid vsrcengwindexts;\n` : ""))),
    "src/chain/p/index.ts": `import { vsrcchainqindexts } from "../q/index.js";\nexport const p = vsrcchainqindexts;\n`,
    "src/chain/q/index.ts": `import { vsrcchainrindexts } from "../r/index.js";\nexport const q = vsrcchainrindexts;\n`,
    ...files([mod("src/chain/r/index.ts")]),
    // src/plug and src/eng import utils, utils imports neither
    "src/eng/x/uses.ts": `import { vsrcutilsbts } from "../../utils/b.js";\nvoid vsrcutilsbts;\n`,
    "src/eng/z/uses.ts": `import { vsrcutilsbts } from "../../utils/b.js";\nvoid vsrcutilsbts;\n`,
    // classes: one per child, same file name
    "src/svc/a/service.ts": "export class AlphaService {}\n",
    "src/svc/b/service.ts": "export class BetaService {}\n",
    "src/svc/c/service.ts": "export class GammaService {}\n",
    // redundant token: functions in a directory named cookie end in Cookie
    ...files(["get", "set", "del", "make", "read"].map((n) => [`src/cookie/${n}.ts`, `export function ${n}Cookie(): number { return 1; }\n`] as [string, string])),
    // exported arrow functions count like declarations
    ...files(["a", "b", "c", "d", "e"].map((n) => [`src/jobs/${n}.ts`, `export const ${n}Job = (): number => 1;\n`] as [string, string])),
  });
  gitc(repo, "add", "-A");
  commit(repo, "fixture");
  return repo;
}

const run = async (repo: string) => (await reconfig({ repoRoot: repo, target: { mode: "at", commit: "HEAD" }, cacheRoot: tempDir("aicek-cache-") })).file;
const rule = (repo: string, name: string, ext: string): string => readFileSync(join(repo, ".aicek/reconfig/rules", `${name}.${ext}`), "utf8");

describe("family mining", () => {
  const repo = fixture();
  const proposals = run(repo).then((f) => f.proposals);

  it("proposes independent siblings of a family and leaves out coupled ones", async () => {
    const ids = (await proposals).map((p) => p.id);
    expect(ids).toContain("convention:siblings-plug-independent");
    expect(ids).not.toContain("convention:siblings-chain-independent");
    const plug = (await proposals).find((p) => p.id === "convention:siblings-plug-independent")!;
    expect(plug.support).toBe(4);
    expect(plug.confidence).toBe(1);
    const cjs = rule(repo, "siblings-plug-independent", "cjs");
    expect(cjs).toContain('path: "^src/plug/([^/]+)/"');
    expect(cjs).toContain('pathNot: "^src/plug/$1/"');
    // test files under the family are excluded from the rule
    expect(cjs).toContain("pathNot: [");
  });

  it("names the independent children when a shared sibling is left out", async () => {
    const eng = (await proposals).find((p) => p.id === "convention:siblings-eng-independent")!;
    expect(eng.support).toBe(3);
    expect(eng.opportunities).toBe(4);
    expect(eng.confidence).toBe(0.75);
    expect(eng.summary).toContain("shared by others: w");
    expect(rule(repo, "siblings-eng-independent", "cjs")).toContain("^src/eng/(x|y|z)/");
    expect(eng.evidence.some((e) => e.note?.includes("imports shared src/eng/w/"))).toBe(true);
  });

  it("merges the targets of one lower layer into a single rule", async () => {
    const all = await proposals;
    const layer = all.find((p) => p.id === "convention:layer-utils-no-eng-plug")!;
    expect(layer).toBeDefined();
    expect(all.filter((p) => p.id.startsWith("convention:layer-utils-no-")).length).toBe(1);
    expect(rule(repo, "layer-utils-no-eng-plug", "cjs")).toContain('"^(src/eng|src/plug)/"');
    // evidence of both targets survives the cap
    expect(new Set(layer.evidence.map((e) => e.note))).toEqual(new Set(["src/eng/ imports src/utils/", "src/plug/ imports src/utils/"]));
  });

  it("groups classes by file name across the children of a family", async () => {
    const p = (await proposals).find((x) => x.id === "convention:naming-svc-service-service")!;
    expect(p.support).toBe(3);
    expect(p.summary).toBe("all 3 classes in src/svc/*/service.ts are named *Service");
    expect(rule(repo, p.name, "yml")).toContain('- "src/svc/*/service.ts"');
  });

  it("skips a naming token that only repeats the directory name", async () => {
    expect((await proposals).map((p) => p.id)).not.toContain("convention:naming-cookie-cookie");
  });

  it("covers exported arrow functions in function naming rules", async () => {
    const p = (await proposals).find((x) => x.id === "convention:naming-jobs-job")!;
    expect(p.support).toBe(5);
    expect(rule(repo, p.name, "yml")).toContain("kind: arrow_function");
  });

  it("writes rules that dependency-cruiser accepts and that pass on the repo, tests excluded", async () => {
    const bin = join(process.cwd(), "node_modules/.bin/depcruise");
    for (const p of (await proposals).filter((x) => x.entry.uses === "dependency-cruiser")) {
      const r = spawnSync(bin, ["--config", join(repo, ".aicek/reconfig", String(p.entry.rule)), "--output-type", "json", "--no-cache", "src"], { cwd: repo, encoding: "utf8" });
      const out = JSON.parse(r.stdout) as { summary: { violations: { from: string }[] } };
      expect(out.summary.violations.filter((v) => !v.from.endsWith(".test.ts")), p.id).toEqual([]);
      expect(out.summary.violations.filter((v) => v.from.endsWith(".test.ts")), p.id).toEqual([]);
    }
  });

  it("is deterministic", async () => {
    const read = () => ["proposals.json", "proposed-aicek.yml"].map((n) => readFileSync(join(repo, ".aicek/reconfig", n), "utf8")).join("\n");
    await proposals;
    const first = read();
    await run(repo);
    expect(read()).toBe(first);
  });
});

describe("familiesOf", () => {
  it("needs >= 3 subdirectories with files, two path segments deep", () => {
    const f = ["src/a/x/1.ts", "src/a/y/2.ts", "src/a/y/deep/3.ts", "src/a/z/4.ts", "src/b/x/1.ts", "src/b/y/1.ts", "src/loose.ts", "p/q.ts"];
    const fams = familiesOf(f);
    expect(fams.map((x) => x.dir)).toEqual(["src/a"]);
    expect([...fams[0]!.children.keys()]).toEqual(["x", "y", "z"]);
    expect(fams[0]!.children.get("y")).toEqual(["src/a/y/2.ts", "src/a/y/deep/3.ts"]);
  });
});

describe("globToRegex", () => {
  const paths = ["src/a.test.ts", "src/x/a.test.ts", "src/x/y/a.test.ts", "src/a.ts", "src/x/a.ts", "tests/a.ts", "tests/x/y.ts", "tests", "test", "a.spec.ts", "x/a.spec.ts", "x/a.test.ts", "src/ab.ts", "src/a.b.ts", "src/.hidden.test.ts", "a", "ab", "src/a1.ts"];
  const supported = ["src/**/*.test.ts", "tests/**", "**/*.spec.ts", "**/*.{spec,test}.ts", "src/*.ts", "src/?.ts", "src/a?.ts", "**", "tests/**/*.ts", "src/{a,ab}.ts", "a", "src/**/a.ts"];
  it.each(supported)("matches like picomatch: %s", (glob) => {
    const re = new RegExp(globToRegex(glob)!);
    for (const p of paths) expect(re.test(p), `${glob} on ${p}`).toBe(picomatch.isMatch(p, glob, { dot: true }));
  });
  it.each(["src/[ab]/*.ts", "!src/x.ts", "src/{a.ts", "src/a}.ts", "src/{a}.ts", "src/a**b.ts", "src/**a.ts", "src/@(a|b).ts", "src/+(a).ts", "src/{a,b/c}.ts", "src/\\*.ts", ""])("refuses what it cannot express exactly: %s", (glob) => {
    expect(globToRegex(glob)).toBeNull();
  });
  it("never uses a quantified group (unsafe for dependency-cruiser)", () => {
    for (const g of supported) expect(globToRegex(g)).not.toMatch(/\)[?*+]/);
  });
});

describe("tests globs that cannot be a regex", () => {
  const cfg = (tests: string) => CONFIG.replace('tests: ["src/**/*.test.ts"]', `tests: ${tests}`);
  const plug = (n: string) => [`src/plug/${n}/index.ts`, `import { u } from "../../utils/a.js";\nexport const ${n} = u;\n`] as [string, string];
  const make = (tests: string): string => {
    const repo = initRepo();
    write(repo, {
      "aicek.yml": cfg(tests),
      "src/utils/a.ts": "export const u = 1;\n", "src/utils/b.ts": "export const b = 1;\n", "src/utils/c.ts": "export const c = 1;\n",
      ...files(["a", "b", "c"].map(plug)),
      "src/plug/a/index.test.ts": "export const t = 1;\n",
    });
    gitc(repo, "add", "-A");
    commit(repo, "x");
    return repo;
  };
  it("are not guessed: a glob class like *.[jt]s means no rule is proposed whose scope holds test files", async () => {
    const f = await run(make('["src/**/*.test.[jt]s"]'));
    expect(f.proposals.filter((p) => p.id.startsWith("convention:siblings"))).toEqual([]);
    expect(f.notProposed.some((n) => n.reason.includes("cannot be written as a dependency-cruiser regex"))).toBe(true);
  });
  it("still propose when no test file sits under the rule's scope", async () => {
    const f = await run(make('["tests/**/*.spec.[jt]s"]'));
    expect(f.proposals.map((p) => p.id)).toContain("convention:siblings-plug-independent");
  });
});

describe("class naming agrees with its rule", () => {
  it("mines only top-level classes and the rule only matches them", async () => {
    const repo = initRepo();
    write(repo, {
      "aicek.yml": CONFIG,
      "src/svc/a.ts": "export class AlphaService {}\nexport function f() { class Helper {} return Helper; }\n",
      "src/svc/b.ts": "export class BetaService {}\nnamespace N { export class Inner {} }\nvoid N;\n",
      "src/svc/c.ts": "export class GammaService {}\n",
    });
    gitc(repo, "add", "-A");
    commit(repo, "x");
    const f = await run(repo);
    const p = f.proposals.find((x) => x.id === "convention:naming-svc-service")!;
    expect(p.support).toBe(3);
    const yml = rule(repo, p.name, "yml");
    expect(yml).toContain("kind: program");
    const bin = join(process.cwd(), "node_modules/.bin/ast-grep");
    writeFileSync(join(repo, "src/svc/d.ts"), "export class Wrong {}\nfunction g() { class Nested {} return Nested; }\n");
    const r = spawnSync(bin, ["scan", "--rule", join(repo, ".aicek/reconfig/rules", `${p.name}.yml`), "--json=compact", "src"], { cwd: repo, encoding: "utf8" });
    const hits = (JSON.parse(r.stdout) as { text: string }[]).map((m) => m.text);
    expect(hits).toEqual(["Wrong"]);
  });
});
