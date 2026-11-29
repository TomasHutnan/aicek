/**
 * The range picker (key r): listing from a temp clone (only `main` local, the rest remote), filtering, typed refs,
 * swap, Esc, switching while a run is in flight, sanitising, the --base/--head options and the "did you mean" hint.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { render } from "ink-testing-library";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { parseCli } from "../../src/cli.js";
import { verify as engineVerify } from "../../src/engine.js";
import { resolveCommit } from "../../src/source/git.js";
import { defaultRange, describeRange, listRefs } from "../../src/source/refs.js";
import { App } from "../../src/tui/app.js";
import { choiceLines } from "../../src/tui/picker.js";
import type { Outcome, UiDeps, UiOptions, UiTarget } from "../../src/tui/types.js";
import type { Report } from "../../src/types.js";
import { loadGolden } from "../golden/compare.js";
import { makeDemo, type DemoRepo } from "../engine/demo.js";

const golden = (name: string): Report => loadGolden(new URL(`../golden/${name}.report.json`, import.meta.url));
const outcome = (r: Report): Outcome => ({ report: r, reportSha: "0180".padEnd(64, "0"), reportPath: ".aicek/report.json" });
const tick = (ms = 60): Promise<void> => new Promise((r) => setTimeout(r, ms));
/** Polls until `cond` holds (up to 5 s): the git calls behind the picker take longer on a loaded machine than any fixed sleep. */
async function until(cond: () => boolean, ms = 5000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error("timed out waiting for the condition");
    await tick(10);
  }
}
const KEY = { up: "\x1b[A", down: "\x1b[B", enter: "\r", esc: "\x1b", bs: "\x7f" };
const EVIL = "\x1b[31mEVIL\x1b[0m";

const git = (cwd: string, ...args: string[]): string =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", "-c", "tag.gpgsign=false", ...args], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
const commit = (cwd: string, file: string, subject: string): void => {
  writeFileSync(join(cwd, file), `${subject}\n`);
  git(cwd, "add", "-A");
  git(cwd, "commit", "-q", "-m", subject);
};

let tmp: string;
let clone: string;
beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), "aicek-picker-"));
  const src = join(tmp, "src");
  mkdirSync(src);
  git(src, "init", "-q", "-b", "main");
  commit(src, "a.txt", "first");
  git(src, "tag", "v1");
  git(src, "checkout", "-q", "-b", "patch-a");
  commit(src, "a2.txt", "patch a work");
  git(src, "checkout", "-q", "-b", "patch-b", "main");
  commit(src, "b.txt", `${EVIL} subject`);
  commit(src, "b2.txt", "second b");
  git(src, "checkout", "-q", "main");
  clone = join(tmp, "clone");
  git(tmp, "clone", "-q", src, clone);
  git(clone, "checkout", "-q", "main");
});
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

describe("source/refs", () => {
  it("lists local, remote, tags and commits; a fresh clone has only main locally", async () => {
    const l = await listRefs(clone);
    expect(l.local).toEqual(["main"]);
    expect(l.remote).toEqual(["origin/main", "origin/patch-a", "origin/patch-b"]);
    expect(l.tags).toEqual(["v1"]);
    expect(l.current).toBe("main");
    expect(l.dirty).toBe(false);
    expect(l.commits.map((c) => c.subject)).toEqual(["first"]);
    expect(await defaultRange(clone, l)).toEqual({ base: "main", head: "main" });
  });

  it("describes a range by merge base, commits and files", async () => {
    const r = await describeRange(clone, "origin/main", "origin/patch-b");
    expect(r).toMatchObject({ commits: 2, files: 2 });
    expect(r.baseSha).toMatch(/^[0-9a-f]{7}$/);
    await expect(describeRange(clone, "origin/main", "nope")).rejects.toThrow(/unknown git ref: nope/);
  });

  it("an unknown ref that exists on origin gets a hint; the ref is not rewritten", async () => {
    await expect(resolveCommit(clone, "patch-b")).rejects.toThrow("unknown git ref: patch-b (did you mean origin/patch-b?)");
    await expect(resolveCommit(clone, "nowhere")).rejects.toThrow(/^unknown git ref: nowhere$/);
    await expect(resolveCommit(clone, "origin/patch-b")).resolves.toMatch(/^[0-9a-f]{40}$/);
  });
});

describe("parseCli: ui --base/--head", () => {
  it("opens on base..head", () => {
    expect(parseCli(["ui", "--base", "main", "--head", "origin/patch-c"])).toMatchObject({ cmd: "ui", target: { mode: "diff", base: "main", head: "origin/patch-c" } });
    expect(parseCli(["ui", "--base", "main"])).toMatchObject({ target: { mode: "diff", base: "main", head: "HEAD" } });
  });
  it("is a usage error with a positional target or without --base", () => {
    expect(() => parseCli(["ui", "main..x", "--base", "main"])).toThrow(/cannot be combined/);
    expect(() => parseCli(["ui", "at", "abc", "--head", "x"])).toThrow(/cannot be combined/);
    expect(() => parseCli(["ui", "--head", "x"])).toThrow(/--head needs --base/);
  });
  it("only a bare ui opens the picker first", () => {
    expect(parseCli(["ui"])).toMatchObject({ pick: true });
    expect(parseCli(["ui", "main..x"])).toMatchObject({ pick: false });
    expect(parseCli(["ui", "--base", "a", "--head", "b"])).not.toMatchObject({ pick: true });
  });
  it("--help documents the options", () => {
    const h = parseCli(["ui", "--help"]);
    expect(h).toMatchObject({ cmd: "help" });
    expect((h as { output: string }).output).toMatch(/--base <ref>[\s\S]*--head <ref>/);
  });
});

interface Rig {
  verify: ReturnType<typeof vi.fn>;
  t: ReturnType<typeof render>;
  type: (s: string) => Promise<void>;
  frame: () => string;
}
function rig(over: { verify?: UiDeps["verify"]; pick?: boolean; start?: UiTarget; repoRoot?: string; onDone?: (r: { exitCode: number }) => void } = {}): Rig {
  const verify = vi.fn(over.verify ?? (async () => outcome(golden("patch-b"))));
  const deps: UiDeps = { verify, preview: () => ({ method: "none", files: [] }), apply: async () => ({ ok: false, message: "" }), openEditor: () => ({ message: "", spawned: false }) };
  const opts: UiOptions = { deps, color: false, target: "main..patch-b", repoRoot: over.repoRoot ?? clone, size: { columns: 100, rows: 40 }, ...(over.pick ? { pick: true } : {}), ...(over.start ? { startTarget: over.start } : {}) };
  const t = render(<App opts={opts} onDone={over.onDone ?? (() => {})} />);
  return {
    verify,
    t,
    type: async (s) => {
      for (const ch of s) {
        t.stdin.write(ch);
        await tick(10);
      }
      await tick(120);
    },
    frame: () => t.lastFrame() ?? "",
  };
}
const start: UiTarget = { mode: "diff", base: "origin/main", head: "origin/patch-b" };

describe("range picker", () => {
  it("opens first without a target and lists every group for the head", async () => {
    const r = rig({ pick: true });
    await tick(300);
    expect(r.verify).not.toHaveBeenCalled();
    expect(r.frame()).toContain("choose what to check");
    expect(r.frame()).toMatch(/base {2}main/);
    await r.type("h");
    const f = r.frame();
    for (const s of ["working tree", "local branches", "remote branches", "origin/patch-b", "tags", "v1", "recent commits", "first"]) expect(f).toContain(s);
    r.t.unmount();
  });

  it("filters as you type and runs the chosen origin/ refs", async () => {
    const r = rig({ pick: true });
    await tick(300);
    await r.type("b");
    await r.type("origin/main");
    expect(r.frame()).not.toContain("origin/patch-a");
    await r.type(KEY.enter);
    await r.type("h");
    await r.type("patch-b");
    expect(r.frame()).toContain("origin/patch-b");
    expect(r.frame()).not.toContain("origin/patch-a");
    await r.type(KEY.enter);
    expect(r.frame()).toMatch(/head {2}origin\/patch-b/);
    expect(r.frame()).toContain("2 commits, 2 files differ");
    await r.type(KEY.enter);
    expect(r.verify).toHaveBeenCalledTimes(1);
    expect(r.verify.mock.calls[0]![0].target).toEqual({ mode: "diff", base: "origin/main", head: "origin/patch-b" });
    for (let i = 0; i < 60 && !/\([0-9a-f]{7}\.\./.test(r.frame()); i++) await tick(50);
    expect(r.frame()).toMatch(/origin\/main\.\.origin\/patch-b \([0-9a-f]{7}\.\.[0-9a-f]{7}\)/);
    r.t.unmount();
  });

  it("rejects a typed ref that does not resolve, with the hint for a remote-only name; accepts a valid sha", async () => {
    const r = rig({ pick: true });
    await tick(300);
    await r.type("h");
    await r.type("nope");
    await r.type(KEY.enter);
    expect(r.frame()).toContain("unknown git ref: nope");
    for (let i = 0; i < 4; i++) await r.type(KEY.bs);
    await r.type("patch-a");
    await r.type(KEY.down);   // past origin/patch-a: onto the typed row
    await r.type(KEY.enter);
    expect(r.frame()).toContain("unknown git ref: patch-a (did you mean origin/patch-a?)");
    const sha = git(clone, "rev-parse", "--short", "origin/patch-a").trim();
    for (let i = 0; i < 7; i++) await r.type(KEY.bs);
    await r.type(sha);
    await r.type(KEY.down);
    await r.type(KEY.enter);
    expect(r.frame()).toContain(`head  ${sha}`);
    r.t.unmount();
  });

  it("s swaps base and head", async () => {
    const r = rig({ start, verify: async () => outcome(golden("patch-b")) });
    await tick(200);
    await r.type("r");
    expect(r.frame()).toMatch(/base {2}origin\/main/);
    await r.type("s");
    expect(r.frame()).toMatch(/base {2}origin\/patch-b/);
    expect(r.frame()).toMatch(/head {2}origin\/main/);
    await r.type(KEY.enter);
    expect(r.verify.mock.calls.at(-1)![0].target).toEqual({ mode: "diff", base: "origin/patch-b", head: "origin/main" });
    r.t.unmount();
  });

  it("at <commit> mode and the working tree head", async () => {
    const r = rig({ start });
    await tick(200);
    await r.type("r");
    await r.type("m");
    expect(r.frame()).toContain("[at <commit>]");
    await r.type("c");
    await r.type("v1");
    await r.type(KEY.enter);
    await r.type(KEY.enter);
    expect(r.verify.mock.calls.at(-1)![0].target).toEqual({ mode: "at", commit: "v1" });
    await tick(150);
    await r.type("r");
    await r.type("m");   // back to range
    await r.type("h");
    await r.type("working");
    await r.type(KEY.enter);
    expect(r.frame()).toContain("working tree: uncommitted changes");
    await r.type(KEY.enter);
    expect(r.verify.mock.calls.at(-1)![0].target).toEqual({ mode: "tree" });
    expect(r.frame()).toContain("working tree");
    r.t.unmount();
  });

  it("Esc on the start picker (launched with no target, as the CLI does) exits 130 without running", async () => {
    const done = vi.fn();
    const r = rig({ pick: true, start: { mode: "tree" }, onDone: done });
    await tick(300);
    expect(r.frame()).toContain("choose what to check");
    await r.type(KEY.esc);
    expect(done).toHaveBeenCalledWith(expect.objectContaining({ exitCode: 130 }));
    expect(r.verify).not.toHaveBeenCalled();
    r.t.unmount();
  });

  it("Esc returns to the previous session unchanged and starts nothing", async () => {
    const r = rig({ start });
    await tick(200);
    expect(r.frame()).toContain("[Findings 2]");
    await r.type("r");
    expect(r.frame()).toContain("choose what to check");
    await r.type("h");
    await r.type("v1");
    await r.type(KEY.esc);   // closes the list
    await r.type(KEY.esc);   // leaves the picker
    expect(r.frame()).toContain("[Findings 2]");
    expect(r.frame()).toContain("origin/main..origin/patch-b");
    expect(r.verify).toHaveBeenCalledTimes(1);
    r.t.unmount();
  });

  it("recent ranges of this session come first in the lists", async () => {
    const r = rig({ start });
    await tick(200);
    await r.type("r");
    await r.type("h");
    await r.type("patch-a");
    await r.type(KEY.enter);
    await r.type(KEY.enter);
    await tick(200);
    await r.type("r");
    await r.type("h");
    expect(r.frame()).toMatch(/recent\n[\s\S]*origin\/patch-a[\s\S]*working tree/);
    r.t.unmount();
  });

  it("switching during a run aborts it, waits for it to settle, then starts the new range", async () => {
    const order: string[] = [];
    const verify: UiDeps["verify"] = ({ signal, target }) =>
      new Promise((resolve, reject) => {
        const id = target?.mode === "diff" ? target.head : "?";
        order.push(`start ${id}`);
        if (id === "origin/patch-a") return resolve(outcome(golden("patch-a")));
        signal.addEventListener("abort", () => setTimeout(() => (order.push(`settled ${id}`), reject(Object.assign(new Error("cancelled"), { name: "CancelledError" }))), 80));
      });
    const r = rig({ start, verify });
    await tick(150);
    expect(r.frame()).toContain("Esc / q / Ctrl-C cancels");
    await r.type("r");
    await until(() => r.frame().includes("mode  [range"));   // the hints show while git is still being read; the mode line only once the picker is live
    await r.type("h");
    await until(() => r.frame().includes("filter"));
    await r.type("patch-a");
    await r.type(KEY.enter);
    await until(() => r.frame().includes("Enter run"));
    await until(() => r.frame().includes("origin/patch-a") && !r.frame().includes("filter"));
    await r.type(KEY.enter);
    await until(() => order.length === 3);
    await until(() => r.frame().includes("score 4"));
    expect(order).toEqual(["start origin/patch-b", "settled origin/patch-b", "start origin/patch-a"]);
    r.t.unmount();
  });
});

describe("sanitising", () => {
  it("branch names, commit subjects and typed text never reach the screen with control characters", async () => {
    const lines = choiceLines([{ group: "local", ref: `x${EVIL}` }, { group: "commit", ref: "abc1234", detail: `${EVIL}\x07 bell` }], 0, `q${EVIL}`, 100);
    const text = JSON.stringify(lines.lines);
    // eslint-disable-next-line no-control-regex
    expect(text).not.toMatch(/\\u001b|\\u0007/);
    expect(text).toContain("\\\\x1b[31mEVIL");

    // a real commit subject with ESC, through the whole picker (a clone checked out on patch-b lists it)
    const c2 = join(tmp, "clone2");
    git(tmp, "clone", "-q", "-b", "patch-b", join(tmp, "src"), c2);
    const r = rig({ start, repoRoot: c2 });
    await until(() => r.frame().includes("Esc / q / Ctrl-C cancels") || r.frame().includes("[Findings"));
    await r.type("r");
    await until(() => r.frame().includes("mode  [range"));   // the hints show while git is still being read; the mode line only once the picker is live
    await r.type("h");
    await until(() => r.frame().includes("filter"));
    await r.type("EVIL");
    await until(() => r.frame().includes("\\x1b[31mEVIL"));
    const f = r.frame();
    expect(f).toContain("\\x1b[31mEVIL");
    expect(f).not.toContain("\x1b");
    r.t.unmount();
  });
});

describe("a real engine run is cancelled cleanly by a switch", () => {
  let demo: DemoRepo;
  beforeAll(() => {
    demo = makeDemo();
  }, 180_000);
  afterAll(() => demo?.cleanup());

  it("no temp copies are left and the new range's report is shown", async () => {
    const cacheRoot = join(demo.tmp, "aicek");
    const stages: string[] = [];
    const verify: UiDeps["verify"] = ({ signal, onProgress, target }) =>
      engineVerify({ repoRoot: demo.repo, target: target as never, cacheRoot, signal, onProgress: (e) => (stages.push(e.stage), onProgress(e)) }).then((r) => outcome(r.report));
    const r = rig({ repoRoot: demo.repo, start: { mode: "diff", base: "main", head: "patch-b" }, verify });
    for (let i = 0; i < 200 && !stages.includes("coverage"); i++) await tick(25);
    expect(stages).toContain("coverage");
    await r.type("r");
    await r.type("h");
    await r.type("patch-a");
    await r.type(KEY.enter);
    await r.type(KEY.enter);
    for (let i = 0; i < 400 && !r.frame().includes("[Findings"); i++) await tick(100);
    expect(r.frame()).toContain("score 4");
    const left: string[] = [];
    if (existsSync(cacheRoot))
      for (const n of readdirSync(cacheRoot)) {
        if (n.startsWith("snap-")) continue;
        try {
          for (const m of readdirSync(join(cacheRoot, n))) if (!/^(facts|coverage)-[0-9a-f]{32}\.json$/.test(m)) left.push(`${n}/${m}`);
        } catch {
          left.push(n);
        }
      }
    expect(left).toEqual([]);
    r.t.unmount();
  }, 240_000);
});
