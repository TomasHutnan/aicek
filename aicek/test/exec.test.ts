import { describe, expect, it } from "vitest";
import { ToolError } from "../src/errors.js";
import { run } from "../src/util/exec.js";

describe("exec wrapper", () => {
  it("runs with the fixed environment and local bins first on PATH", async () => {
    const r = await run("node", ["-e", "console.log([process.env.LC_ALL, process.env.TZ, process.env.NO_COLOR, process.env.PATH.split(require('path').delimiter)[0]].join('|'))"], { cwd: process.cwd() });
    expect(r.exitCode).toBe(0);
    const [lc, tz, noColor, firstPath] = r.stdout.trim().split("|");
    expect([lc, tz, noColor]).toEqual(["C", "UTC", "1"]);
    expect(firstPath).toMatch(/node_modules[\\/]\.bin$/);
  });
  it("returns non-zero exit codes instead of throwing", async () => {
    expect((await run("node", ["-e", "process.exit(3)"], { cwd: process.cwd() })).exitCode).toBe(3);
  });
  it("refuses npx and reports missing binaries as ToolError", async () => {
    await expect(run("npx", ["vitest"], { cwd: process.cwd() })).rejects.toBeInstanceOf(ToolError);
    await expect(run("definitely-not-a-binary-xyz", [], { cwd: process.cwd() })).rejects.toBeInstanceOf(ToolError);
  });
});

describe("forbidden launchers", () => {
  it("matches by basename and strips Windows extensions", async () => {
    const { isForbiddenCommand } = await import("../src/util/exec.js");
    for (const c of ["npx", "/usr/bin/npx", "./npx", "NPX.CMD", "C:\\nodejs\\npx.exe", "node_modules/.bin/pnpx", "bunx"]) {
      expect(isForbiddenCommand(c), c).toBe(true);
    }
    for (const c of ["node", "vitest", "/usr/bin/npxx", "npx-helper"]) expect(isForbiddenCommand(c), c).toBe(false);
    await expect(run("/usr/bin/npx", ["vitest"], { cwd: process.cwd() })).rejects.toBeInstanceOf(ToolError);
  });
});
