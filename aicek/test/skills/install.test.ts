import { lstatSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { installSkills, listSkills, parseAgents, renderInstall } from "../../src/skills/index.js";
import { main, parseCli } from "../../src/cli.js";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", ".agents", "skills");
const dirs: string[] = [];
function tmp(): string {
  const d = mkdtempSync(join(tmpdir(), "aicek-skills-"));
  dirs.push(d);
  return d;
}
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

const all = ["claude", "codex", "opencode"] as const;
const opts = (dir: string, extra: object = {}) => ({ dir, agents: [...all], force: false, root, ...extra });

describe("skills install", () => {
  it("lists the three skills with descriptions", () => {
    const s = listSkills(root);
    expect(s.map((x) => x.name)).toEqual(["aicek-ci", "aicek-feedback-loop", "aicek-rules"]);
    for (const x of s) {
      expect(x.description.length).toBeGreaterThan(40);
      expect(x.files).toContain("SKILL.md");
    }
  });

  it("writes into a fresh dir with relative symlinks that resolve", () => {
    const d = tmp();
    const res = installSkills(opts(d));
    expect(res.ok).toBe(true);
    for (const name of ["aicek-ci", "aicek-feedback-loop", "aicek-rules"]) {
      expect(readFileSync(join(d, ".agents/skills", name, "SKILL.md"), "utf8")).toBe(readFileSync(join(root, name, "SKILL.md"), "utf8"));
      for (const agent of [".claude", ".opencode"]) {
        const link = join(d, agent, "skills", name);
        expect(lstatSync(link).isSymbolicLink()).toBe(true);
        expect(readlinkSync(link)).toBe(`../../.agents/skills/${name}`);
        expect(realpathSync(link)).toBe(realpathSync(join(d, ".agents/skills", name)));
        expect(readFileSync(join(link, "SKILL.md"), "utf8")).toContain(`name: ${name}`);
      }
    }
    expect(res.steps.some((s) => s.action === "note" && s.path === "codex")).toBe(true);
    expect(readdirSync(d).sort()).toEqual([".agents", ".claude", ".opencode"]);
  });

  it("is a no-op when everything is already in place, and the output is deterministic", () => {
    const d = tmp();
    installSkills(opts(d));
    const again = installSkills(opts(d));
    expect(again.ok).toBe(true);
    expect(again.steps.filter((s) => s.action === "wrote" || s.action === "linked" || s.action === "replaced")).toEqual([]);
    expect(renderInstall(installSkills(opts(d)))).toBe(renderInstall(again));
  });

  it("refuses a different file without --force and writes nothing", () => {
    const d = tmp();
    mkdirSync(join(d, ".agents/skills/aicek-rules"), { recursive: true });
    writeFileSync(join(d, ".agents/skills/aicek-rules/SKILL.md"), "mine\n");
    const res = installSkills(opts(d));
    expect(res.ok).toBe(false);
    expect(res.steps.filter((s) => s.action === "conflict").map((s) => s.path)).toEqual([".agents/skills/aicek-rules/SKILL.md"]);
    expect(readFileSync(join(d, ".agents/skills/aicek-rules/SKILL.md"), "utf8")).toBe("mine\n");
    expect(() => lstatSync(join(d, ".agents/skills/aicek-ci"))).toThrow();
    expect(() => lstatSync(join(d, ".claude"))).toThrow();
    const forced = installSkills(opts(d, { force: true }));
    expect(forced.ok).toBe(true);
    expect(readFileSync(join(d, ".agents/skills/aicek-rules/SKILL.md"), "utf8")).toBe(readFileSync(join(root, "aicek-rules/SKILL.md"), "utf8"));
  });

  it("refuses a real directory where a symlink belongs, even with --force", () => {
    const d = tmp();
    mkdirSync(join(d, ".claude/skills/aicek-ci"), { recursive: true });
    writeFileSync(join(d, ".claude/skills/aicek-ci/SKILL.md"), "real file\n");
    expect(installSkills(opts(d, { force: true })).ok).toBe(false);
    expect(readFileSync(join(d, ".claude/skills/aicek-ci/SKILL.md"), "utf8")).toBe("real file\n");
  });

  it("replaces a wrong symlink only with --force", () => {
    const d = tmp();
    mkdirSync(join(d, ".claude/skills"), { recursive: true });
    symlinkSync("/nonexistent", join(d, ".claude/skills/aicek-ci"));
    expect(installSkills(opts(d, { agents: ["claude"] })).ok).toBe(false);
    expect(installSkills(opts(d, { agents: ["claude"], force: true })).ok).toBe(true);
    expect(readlinkSync(join(d, ".claude/skills/aicek-ci"))).toBe("../../.agents/skills/aicek-ci");
  });

  it("refuses to write through a symlinked parent directory, even with --force", () => {
    for (const [linkPath, make] of [[".claude", "elsewhere"], [".agents/skills", "outside"], [".opencode/skills", "outside2"]] as const) {
      const d = tmp();
      const outside = tmp();
      mkdirSync(join(outside, make), { recursive: true });
      const parent = dirname(join(d, linkPath));
      mkdirSync(parent, { recursive: true });
      symlinkSync(join(outside, make), join(d, linkPath));
      for (const force of [false, true]) {
        const res = installSkills(opts(d, { force }));
        expect(res.ok).toBe(false);
        expect(res.steps.some((s) => s.action === "conflict" && /symlink/.test(s.detail ?? ""))).toBe(true);
        expect(readdirSync(join(outside, make))).toEqual([]);
      }
    }
  });

  it("links only the chosen agents", () => {
    const d = tmp();
    installSkills(opts(d, { agents: ["claude"] }));
    expect(readdirSync(d).sort()).toEqual([".agents", ".claude"]);
  });

  it("parses --agents", () => {
    expect(parseAgents("opencode, claude,claude")).toEqual(["claude", "opencode"]);
    expect(() => parseAgents("vim")).toThrow(/unknown agent/);
    expect(() => parseAgents("")).toThrow();
  });

  it("rejects a missing target dir", () => {
    expect(() => installSkills(opts(join(tmpdir(), "aicek-no-such-dir-xyz")))).toThrow(/not a directory/);
  });

  it("is wired into the CLI", async () => {
    expect(parseCli(["skills", "install", "--dir", "x", "--agents", "claude", "--force"])).toMatchObject({ cmd: "skills-install", dir: "x", agents: "claude", force: true });
    expect(parseCli(["skills", "list"])).toMatchObject({ cmd: "skills-list" });
    const d = tmp();
    expect(await main(["skills", "install", "--dir", d, "--agents", "claude"])).toBe(0);
    expect(await main(["skills", "install", "--dir", d, "--agents", "nope"])).toBe(2);
    writeFileSync(join(d, ".agents/skills/aicek-ci/SKILL.md"), "changed\n");
    expect(await main(["skills", "install", "--dir", d, "--agents", "claude"])).toBe(1);
  });
});
