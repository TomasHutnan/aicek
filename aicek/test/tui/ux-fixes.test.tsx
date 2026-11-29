/**
 * Interactive-mode rough edges found by walking the UI in a pseudo-terminal: bad start refs open the picker
 * (never a torn-down spinner), engine errors stay in the session, long labels and hints fit the width.
 * Waits poll the frame instead of sleeping a fixed time.
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { render } from "ink-testing-library";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { App } from "../../src/tui/app.js";
import { diagnoseTarget } from "../../src/source/refs.js";
import { fitHints, HELP, shrinkLabel } from "../../src/tui/screens.js";
import type { Outcome, UiDeps, UiOptions, UiResult, UiTarget } from "../../src/tui/types.js";
import type { Report } from "../../src/types.js";
import { loadGolden } from "../golden/compare.js";

const golden = (name: string): Report => loadGolden(new URL(`../golden/${name}.report.json`, import.meta.url));
const outcome = (r: Report): Outcome => ({ report: r, reportSha: "0180".padEnd(64, "0"), reportPath: ".aicek/report.json" });
const tick = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
async function until(cond: () => boolean, ms = 5000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error("timed out waiting for the condition");
    await tick(10);
  }
}
const KEY = { enter: "\r", esc: "\x1b" };

const git = (cwd: string, ...args: string[]): string =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

let tmp: string;
let clone: string;
beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), "aicek-ux-"));
  const src = join(tmp, "src");
  mkdirSync(src);
  git(src, "init", "-q", "-b", "main");
  writeFileSync(join(src, "a.txt"), "a\n");
  git(src, "add", "-A");
  git(src, "commit", "-q", "-m", "first");
  git(src, "checkout", "-q", "-b", "patch-b");
  writeFileSync(join(src, "b.txt"), "b\n");
  git(src, "add", "-A");
  git(src, "commit", "-q", "-m", "b");
  git(src, "checkout", "-q", "main");
  clone = join(tmp, "clone");
  git(tmp, "clone", "-q", src, clone);
});
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

describe("diagnoseTarget", () => {
  it("is null when every ref resolves, and for the working tree", async () => {
    expect(await diagnoseTarget(clone, { mode: "diff", base: "main", head: "origin/patch-b" })).toBeNull();
    expect(await diagnoseTarget(clone, { mode: "tree" })).toBeNull();
    expect(await diagnoseTarget(clone, { mode: "at", commit: "HEAD" })).toBeNull();
  });

  it("names the unknown ref and suggests the remote-tracking twin; never rewrites", async () => {
    expect(await diagnoseTarget(clone, { mode: "diff", base: "main", head: "patch-b" })).toEqual({
      message: "unknown git ref: patch-b",
      suggestion: { mode: "diff", base: "main", head: "origin/patch-b" },
    });
    expect(await diagnoseTarget(clone, { mode: "at", commit: "patch-b" })).toMatchObject({ suggestion: { mode: "at", commit: "origin/patch-b" } });
  });

  it("gives no suggestion when a bad ref has no twin", async () => {
    expect(await diagnoseTarget(clone, { mode: "diff", base: "main", head: "nope" })).toEqual({ message: "unknown git ref: nope" });
    expect(await diagnoseTarget(clone, { mode: "diff", base: "nope", head: "patch-b" })).toEqual({ message: "unknown git ref: nope" });
    expect(await diagnoseTarget(clone, { mode: "diff", base: "-x", head: "main" })).toEqual({ message: "invalid ref: -x" });
  });
});

describe("bad start ref in the session", () => {
  const mount = (verify: UiDeps["verify"], problem: UiOptions["startProblem"], start: UiTarget = { mode: "diff", base: "main", head: "patch-b" }) => {
    let res: UiResult | undefined;
    const deps: UiDeps = { verify, preview: () => ({ method: "none", files: [] }), apply: async () => ({ ok: false, message: "" }), openEditor: () => ({ message: "", spawned: false }) };
    const opts: UiOptions = { deps, color: false, target: "main..patch-b", repoRoot: clone, startTarget: start, pick: true, ...(problem ? { startProblem: problem } : {}), size: { columns: 80, rows: 24 }, version: "0.2.2" };
    const t = render(<App opts={opts} onDone={(x) => void (res = x)} />);
    return Object.assign(t, { result: () => res });
  };

  it("opens the picker prefilled with the error and the suggestion; no spinner, no run until Enter confirms", async () => {
    const verify = vi.fn(async () => outcome(golden("patch-b")));
    const t = mount(verify, { message: "unknown git ref: patch-b", suggestion: { mode: "diff", base: "main", head: "origin/patch-b" } });
    await until(() => t.lastFrame()!.includes("Enter to use it"));
    const f = t.lastFrame()!;
    expect(f).toContain("did you mean main..origin/patch-b? Enter to use it");
    expect(f).toContain("unknown git ref: patch-b");
    expect(f).toMatch(/head {2}patch-b/);   // what was typed stays in the field
    expect(f).not.toContain("snapshot");
    expect(verify).not.toHaveBeenCalled();
    t.stdin.write(KEY.enter);
    await until(() => verify.mock.calls.length === 1);
    expect((verify.mock.calls[0] as unknown[])[0]).toMatchObject({ target: { mode: "diff", base: "main", head: "origin/patch-b" } });
    await until(() => t.lastFrame()!.includes("[Findings 2]"));
    t.unmount();
  });

  it("without a suggestion Enter does not run; the error shows once; Esc leaves with 130", async () => {
    const verify = vi.fn(async () => outcome(golden("patch-b")));
    const t = mount(verify, { message: "unknown git ref: nope" }, { mode: "diff", base: "main", head: "nope" });
    await until(() => t.lastFrame()!.includes("unknown git ref: nope"));
    await until(() => t.lastFrame()!.includes("Enter run"));
    expect(t.lastFrame()!.split("unknown git ref: nope").length - 1).toBe(1);
    t.stdin.write(KEY.enter);
    await tick(150);
    expect(verify).not.toHaveBeenCalled();
    expect(t.lastFrame()).toContain("unknown git ref: nope");
    t.stdin.write(KEY.esc);
    await until(() => t.result() !== undefined);
    expect(t.result()?.exitCode).toBe(130);
  });
});

describe("header after a rerun", () => {
  it("names the shas of the range again after u (the label was reset by the rerun)", async () => {
    const verify = vi.fn(async () => outcome(golden("patch-b")));
    const deps: UiDeps = { verify, preview: () => ({ method: "none", files: [] }), apply: async () => ({ ok: false, message: "" }), openEditor: () => ({ message: "", spawned: false }) };
    const opts: UiOptions = { deps, color: false, target: "main..origin/patch-b", repoRoot: clone, startTarget: { mode: "diff", base: "main", head: "origin/patch-b" }, size: { columns: 100, rows: 30 } };
    const t = render(<App opts={opts} onDone={() => {}} />);
    const sha = /main\.\.origin\/patch-b \([0-9a-f]{7}\.\.[0-9a-f]{7}\)/;
    await until(() => sha.test(t.lastFrame()!));
    t.stdin.write("u");
    await until(() => verify.mock.calls.length === 2);
    await until(() => t.lastFrame()!.includes("[Findings 2]") && sha.test(t.lastFrame()!));
    t.unmount();
  });
});

describe("aicek ui <bad range> without a terminal", () => {
  it("exits 2 with the did-you-mean message and prints nothing else (no spinner frames)", () => {
    const cli = new URL("../../src/cli.ts", import.meta.url).pathname;
    const r = spawnSync(process.execPath, ["--import", import.meta.resolve("tsx"), cli, "ui", "main..patch-b"], { cwd: clone, encoding: "utf8", input: "", env: { ...process.env, NO_COLOR: "1" } });
    expect(r.status).toBe(2);
    expect(r.stderr.trim()).toBe("aicek: unknown git ref: patch-b (did you mean origin/patch-b?)");
    expect(r.stdout).toBe("");
  });
});

describe("fitting the width", () => {
  it("shrinkLabel keeps the shas and shortens long branch names in the middle", () => {
    const long = "a-very-long-branch-name-that-keeps-going-and-going";
    const label = `${long}..patch-b (3b3d27b..0daaf16)`;
    const s = shrinkLabel(label, 60);
    expect(s.length).toBeLessThanOrEqual(60);
    expect(s).toContain("(3b3d27b..0daaf16)");
    expect(s).toContain("…");
    expect(s).toContain("..patch-b");
    expect(shrinkLabel("main..patch-b", 60)).toBe("main..patch-b");
    expect(shrinkLabel(`at ${long}${long}`, 30).length).toBeLessThanOrEqual(30);
  });

  it("fitHints drops optional hints from the end, never help and quit", () => {
    const opt = ["↑↓ move", "Enter expand", "Tab panel", "p preview"];
    expect(fitHints(opt, ["? help", "q quit"], 200)).toBe("↑↓ move  Enter expand  Tab panel  p preview  ? help  q quit");
    const small = fitHints(opt, ["? help", "q quit"], 30);
    expect(small.length).toBeLessThanOrEqual(30);
    expect(small.endsWith("? help  q quit")).toBe(true);
  });

  it("every help line fits an 80-column terminal and the whole help fits 24 rows", () => {
    for (const h of HELP) expect(h.key.padEnd(10).length + h.label.length).toBeLessThanOrEqual(80);
    expect(HELP.length + 1).toBeLessThanOrEqual(24 - 7);
  });

  it("the results screen keeps '? help  q quit' at 80 columns and shrinks inactive tabs at 40", async () => {
    const mk = (columns: number): ReturnType<typeof render> => {
      const deps: UiDeps = { verify: async () => outcome(golden("patch-b")), preview: () => ({ method: "none", files: [] }), apply: async () => ({ ok: false, message: "" }), openEditor: () => ({ message: "", spawned: false }) };
      return render(<App opts={{ deps, color: false, target: "x", size: { columns, rows: 24 } }} onDone={() => {}} />);
    };
    const a = mk(80);
    await until(() => a.lastFrame()!.includes("[Findings 2]"));
    for (const line of a.lastFrame()!.split("\n")) expect(line.length).toBeLessThanOrEqual(80);
    expect(a.lastFrame()).toContain("? help  q quit");
    a.unmount();
    const b = mk(40);
    await until(() => b.lastFrame()!.includes("[Findings 2]"));
    expect(b.lastFrame()).toMatch(/\[Findings 2\] +2 +3 +4 +5/);
    b.unmount();
  });
});
