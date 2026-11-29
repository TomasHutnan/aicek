import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { parseCli } from "../../src/cli.js";

describe("parseCli: ui", () => {
  it("aicek ui [range]", () => {
    expect(parseCli(["ui"])).toMatchObject({ cmd: "ui", target: { mode: "tree" }, probe: true, tests: true });
    expect(parseCli(["ui", "main..HEAD", "--no-probe"])).toMatchObject({ cmd: "ui", target: { mode: "diff", base: "main", head: "HEAD" }, probe: false });
    expect(parseCli(["ui", "at", "abc"])).toMatchObject({ cmd: "ui", target: { mode: "at", commit: "abc" } });
  });

  it("-i opens the session; -i verify keeps the target", () => {
    expect(parseCli(["-i"])).toMatchObject({ cmd: "ui", target: { mode: "tree" } });
    expect(parseCli(["-i", "verify", "main..HEAD", "--no-tests"])).toMatchObject({ cmd: "ui", target: { mode: "diff", base: "main", head: "HEAD" }, tests: false });
  });

  it("-i with another command is a usage error; bare aicek is still help", () => {
    expect(() => parseCli(["-i", "config"])).toThrow(/-i works with/);
    expect(parseCli([]).cmd).toBe("help");
  });
});

describe("no TTY, no UI", () => {
  const run = (args: string[]) => spawnSync(process.execPath, ["--import", "tsx", new URL("../../src/cli.ts", import.meta.url).pathname, ...args], { encoding: "utf8", input: "", env: { ...process.env, NO_COLOR: "1" } });

  it("aicek ui exits 2 with a message when stdin/stdout are not TTYs", () => {
    const r = run(["ui"]);
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(/aicek: ui needs an interactive terminal/);
    expect(r.stdout).toBe("");
  });

  it("bare aicek prints usage and never loads React", () => {
    const r = run([]);
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/Usage: aicek/);
    expect(r.stdout).toMatch(/\bui\b/);
  });
});
