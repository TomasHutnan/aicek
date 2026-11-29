import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const pkgDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const repo = resolve(pkgDir, "..");
const version = (JSON.parse(readFileSync(join(pkgDir, "package.json"), "utf8")) as { version: string }).version;
const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

describe("npm package", () => {
  // Needs a build (`npm run build`), like the perturb tests.
  it.skipIf(!existsSync(join(pkgDir, "dist", "cli.js")))("ships what the CLI needs and nothing else", () => {
    const out = execFileSync("npm", ["pack", "--dry-run", "--json", "--ignore-scripts"], { cwd: pkgDir, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    const parsed = JSON.parse(out) as unknown;
    // npm 10 prints an array, newer npm an object keyed by package name.
    const entry = (Array.isArray(parsed) ? parsed[0] : Object.values(parsed as object)[0]) as { name: string; files: { path: string }[] };
    expect(entry.name).toBe("ai-cek");
    const files = entry.files.map((f) => f.path);
    expect(files).toContain("dist/cli.js");
    expect(files).toContain("bin/aicek");
    expect(files).toContain("package.json");
    expect(files.some((f) => f.startsWith("dist/bundled-skills/aicek-feedback-loop/"))).toBe(true);
    expect(files.filter((f) => /^(src|test)\//.test(f))).toEqual([]);
    expect(files.filter((f) => f.endsWith(".map"))).toEqual([]);
  });
});

describe("demo repo generation", () => {
  it("make-demo-repo.sh --local-tarball makes a repo that depends on ai-cek", () => {
    const tmp = mkdtempSync(join(tmpdir(), "aicek-demo-gen-"));
    dirs.push(tmp);
    const tgz = join(tmp, `ai-cek-${version}.tgz`);
    writeFileSync(tgz, "not a real tarball: --skip-lock never installs it");
    const target = join(tmp, "demo");
    execFileSync(join(repo, "scripts", "make-demo-repo.sh"), ["--local-tarball", tgz, "--skip-lock", target], { stdio: "ignore" });
    const pkg = JSON.parse(readFileSync(join(target, "package.json"), "utf8")) as { devDependencies: Record<string, string>; scripts: Record<string, string> };
    expect(pkg.devDependencies["ai-cek"]).toBe(`file:${tgz}`);
    expect(pkg.scripts["gate"]).toBe("aicek verify");
    expect(pkg.scripts["gate:ui"]).toBe("aicek ui");
    expect(pkg.scripts["aicek"]).toBe("aicek");
    expect(readFileSync(join(target, ".npmrc"), "utf8")).toBe("allow-remote=root\n");
    const readme = readFileSync(join(target, "README.md"), "utf8");
    expect(readme).toContain(`aicek ${version}`);
    expect(readme).not.toMatch(/\{\{|<!-- row:/);
    expect(readme).toContain("`patch-b`");
    // demo/base itself must not depend on aicek (its tests link its node_modules; no circular dependency on a release).
    const base = JSON.parse(readFileSync(join(repo, "demo", "base", "package.json"), "utf8")) as { devDependencies: Record<string, string> };
    expect(base.devDependencies["ai-cek"]).toBeUndefined();
  });

  it("defaults to the release URL of the package version", () => {
    const script = readFileSync(join(repo, "scripts", "make-demo-repo.sh"), "utf8");
    expect(script).toContain("releases/download/v${version}/ai-cek-${version}.tgz");
  });
});
