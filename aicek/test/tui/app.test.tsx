import { render } from "ink-testing-library";
import { describe, expect, it, vi } from "vitest";
import { App } from "../../src/tui/app.js";
import type { Outcome, Preview, Progress, UiDeps, UiOptions, UiResult } from "../../src/tui/types.js";
import type { Report } from "../../src/types.js";
import { loadGolden } from "../golden/compare.js";

const golden = (name: string): Report => loadGolden(new URL(`../golden/${name}.report.json`, import.meta.url));
const outcome = (r: Report): Outcome => ({ report: r, reportSha: "0180".padEnd(64, "0"), reportPath: ".aicek/report.json" });
const tick = (ms = 30): Promise<void> => new Promise((r) => setTimeout(r, ms));
// eslint-disable-next-line no-control-regex
const stripAnsi = (s: string): string => s.replace(/\x1b\[[0-9;]*m/g, "");

/** Polls until `cond` holds (up to 3 s): the tests do not depend on fixed sleeps. */
async function until(cond: () => boolean, ms = 3000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error("timed out waiting for the condition");
    await tick(10);
  }
}

const KEY = { up: "\x1b[A", down: "\x1b[B", right: "\x1b[C", left: "\x1b[D", enter: "\r", tab: "\t", esc: "\x1b", ctrlC: "\x03" };

const PREVIEW: Preview = { method: "edits", files: [{ file: "src/api.ts", diff: [{ kind: "hunk", text: "@@ -3,3 +3,3 @@" }, { kind: "del", text: "if (o.ready) {" }, { kind: "add", text: "if (canDispatch(o)) {" }] }] };

interface Harness {
  apply: ReturnType<typeof vi.fn>;
  preview: ReturnType<typeof vi.fn>;
  openEditor: ReturnType<typeof vi.fn>;
  opts: UiOptions;
}

function harness(report: Report, over: Partial<UiDeps> = {}, size = { columns: 100, rows: 40 }, color = false): Harness {
  const apply = vi.fn(async () => ({ ok: true, message: "fixed #1", outcome: outcome({ ...report, findings: report.findings.slice(1) }) }));
  const preview = vi.fn(() => PREVIEW);
  const openEditor = vi.fn(() => ({ message: "no editor", spawned: false }));
  const deps: UiDeps = { verify: async () => outcome(report), preview, apply, openEditor, ...over };
  return { apply, preview, openEditor, opts: { deps, color, target: "main..patch-b", size } };
}

function mount(h: Harness): ReturnType<typeof render> & { result: () => UiResult | undefined } {
  let res: UiResult | undefined;
  const r = render(<App opts={h.opts} onDone={(x) => void (res = x)} />);
  return Object.assign(r, { result: () => res });
}

describe("session screen (patch-b report)", () => {
  it("renders header, tabs, the finding rows and the key hints", async () => {
    const t = mount(harness(golden("patch-b")));
    await tick();
    const f = t.lastFrame()!;
    expect(f).toContain("FAIL");
    expect(f).toContain("score 36");
    expect(f).toContain("2 blocker");
    expect(f).toContain("[Findings 2]");
    expect(f).toContain("Probe 1");
    expect(f).toContain("Not checked 0");
    expect(f).toMatch(/› × #1 BLOCKER {2}CHG-002 canDispatch {2}src\/api\.ts:5/);
    expect(f).toMatch(/ {2}× #2 BLOCKER {2}CHG-002 canDispatch {2}src\/batch\.ts:5/);
    expect(f).toContain("q quit");
    expect(f).not.toContain("fix   "); // collapsed
    t.unmount();
  });

  it("moves with arrows and j/k, expands with Enter and → and collapses with ←", async () => {
    const t = mount(harness(golden("patch-b")));
    await tick();
    t.stdin.write(KEY.down);
    await tick();
    expect(t.lastFrame()).toMatch(/› × #2 BLOCKER/);
    t.stdin.write("k");
    await tick();
    expect(t.lastFrame()).toMatch(/› × #1 BLOCKER/);
    t.stdin.write(KEY.enter);
    await tick();
    let f = t.lastFrame()!;
    expect(f).toContain("handler does not use the shared canDispatch");
    expect(f).toMatch(/fix {3}if \(!canDispatch\(o\)\) return reject\(o\);/);
    t.stdin.write(KEY.left);
    await tick();
    expect(t.lastFrame()).not.toContain("handler does not use");
    t.stdin.write(KEY.right);
    await tick();
    f = t.lastFrame()!;
    expect(f).toContain("handler does not use");
    t.unmount();
  });

  it("switches panels with Tab and the number keys", async () => {
    const t = mount(harness(golden("patch-b")));
    await tick();
    t.stdin.write(KEY.tab);
    await tick();
    let f = t.lastFrame()!;
    expect(f).toContain("[Probe 1]");
    expect(f).toContain("Probe canDispatch one edit at src/orders/policy.ts:3");
    expect(f).toMatch(/✓ portal/);
    expect(f).toMatch(/× api/);
    t.stdin.write("3");
    await tick();
    expect(t.lastFrame()).toContain("nothing declared as not checked");
    t.stdin.write("4");
    await tick();
    f = t.lastFrame()!;
    expect(f).toContain("[Score]");
    expect(f).toContain("Σ CRAP × (1 + copy) × sites");
    expect(f).toContain("18 = CRAP 3 × 2 (copies canDispatch) × 3 sites");
    expect(f).toContain("aicek patch -B");
    t.unmount();
  });

  it("shows Not checked entries for a report that has them", async () => {
    const c = golden("patch-c");
    const t = mount(harness(c));
    await tick();
    t.stdin.write("3");
    await tick();
    const f = t.lastFrame()!;
    expect(f).toContain(`! Not checked (${c.notChecked.length})`);
    t.unmount();
  });

  it("q quits with the verdict's exit code; Ctrl-C too", async () => {
    const fail = mount(harness(golden("patch-b")));
    await tick();
    fail.stdin.write("q");
    await tick();
    expect(fail.result()?.exitCode).toBe(1);
    const pass = mount(harness(golden("patch-a")));
    await tick();
    expect(pass.lastFrame()).toContain("PASS");
    pass.stdin.write(KEY.ctrlC);
    await tick();
    expect(pass.result()?.exitCode).toBe(0);
  });

  it("opens the editor on o and queues the plain block on c", async () => {
    const h = harness(golden("patch-b"));
    const t = mount(h);
    await tick();
    t.stdin.write("o");
    await tick();
    expect(h.openEditor).toHaveBeenCalledWith("src/api.ts", 5);
    expect(t.lastFrame()).toContain("no editor");
    t.stdin.write("c");
    await tick();
    expect(t.lastFrame()).toContain("#1 queued");
    t.stdin.write("q");
    await tick();
    expect(t.result()?.printAfter).toMatch(/^#1 BLOCKER CHG-002 canDispatch src\/api\.ts:5 \(.*\) fp=\S+\n {2}msg: /);
    expect(t.result()?.printAfter).not.toContain("\x1b");
  });
});

describe("fix preview needs a confirm", () => {
  it("p shows the diff and applies nothing; n cancels", async () => {
    const h = harness(golden("patch-b"));
    const t = mount(h);
    await tick();
    t.stdin.write("p");
    await tick();
    const f = t.lastFrame()!;
    expect(h.preview).toHaveBeenCalledTimes(1);
    expect(f).toContain("Preview of the fix for #1 CHG-002");
    expect(f).toContain("- if (o.ready) {");
    expect(f).toContain("+ if (canDispatch(o)) {");
    expect(f).toContain("y apply and commit");
    // Keys other than y never apply.
    for (const k of ["a", "Y", KEY.enter, "p", "o", "r"]) {
      t.stdin.write(k);
      await tick(10);
    }
    expect(h.apply).not.toHaveBeenCalled();
    t.stdin.write("n");
    await tick();
    expect(h.apply).not.toHaveBeenCalled();
    expect(t.lastFrame()).toContain("fix not applied");
    expect(t.lastFrame()).toContain("[Findings 2]");
    t.unmount();
  });

  it("y applies the previewed finding, then shows the new report", async () => {
    const h = harness(golden("patch-b"));
    const t = mount(h);
    await tick();
    t.stdin.write("p");
    await tick();
    t.stdin.write("y");
    await tick(80);
    expect(h.apply).toHaveBeenCalledExactlyOnceWith(1);
    const f = t.lastFrame()!;
    expect(f).toContain("fixed #1");
    expect(f).toContain("[Findings 1]");
    t.unmount();
  });

  it("a finding without a deterministic fix shows the reason and cannot be applied", async () => {
    const none: Preview = { method: "none", files: [], reason: "no deterministic fix; an agent can try: aicek patch -n1 --agent claude" };
    const h = harness(golden("patch-b"), { preview: () => none });
    const t = mount(h);
    await tick();
    t.stdin.write("p");
    await tick();
    expect(t.lastFrame()).toContain("no deterministic fix");
    expect(t.lastFrame()).not.toContain("y apply");
    t.stdin.write("y");
    await tick();
    expect(h.apply).not.toHaveBeenCalled();
    t.unmount();
  });

  it("a failing apply is shown and leaves the old report", async () => {
    const h = harness(golden("patch-b"), { apply: async () => ({ ok: false, message: "working tree is not clean" }) });
    const t = mount(h);
    await tick();
    t.stdin.write("p");
    await tick();
    t.stdin.write("y");
    await tick(80);
    expect(t.lastFrame()).toContain("working tree is not clean");
    expect(t.lastFrame()).toContain("[Findings 2]");
    t.unmount();
  });
});

describe("rendering modes", () => {
  it("emits no colour codes without colour (NO_COLOR) and keeps the pointer and active tab visible", async () => {
    const t = mount(harness(golden("patch-b"), {}, { columns: 100, rows: 40 }, false));
    await tick();
    const raw = t.lastFrame()!;
    expect(raw).toBe(stripAnsi(raw));
    expect(raw).toContain("›");
    expect(raw).toContain("[Findings 2]");
    t.unmount();
  });

  it("is wrapped to a narrow terminal and windowed to its height", async () => {
    const t = mount(harness(golden("patch-b"), {}, { columns: 50, rows: 14 }));
    await tick();
    t.stdin.write(KEY.enter);
    await tick();
    const f = t.lastFrame()!;
    for (const line of f.split("\n")) expect(line.length).toBeLessThanOrEqual(50);
    expect(f.split("\n").length).toBeLessThanOrEqual(14);
    expect(f).toContain("[Findings 2]");
    t.unmount();
  });

  it("help lists the keys", async () => {
    const t = mount(harness(golden("patch-b")));
    await tick();
    t.stdin.write("?");
    await tick();
    expect(t.lastFrame()).toContain("preview the deterministic fix");
    t.stdin.write("x");
    await tick();
    expect(t.lastFrame()).toContain("[Findings 2]");
    t.unmount();
  });

  it("PASS report with no findings", async () => {
    const r = golden("patch-a");
    const t = mount(harness({ ...r, findings: [] }));
    await tick();
    expect(t.lastFrame()).toContain("no findings");
    t.unmount();
  });
});

describe("progress and cancel (fake engine)", () => {
  const STAGES: Progress[] = [
    { stage: "snapshot", status: "start" }, { stage: "snapshot", status: "done" },
    { stage: "rules", status: "start", detail: "CHG-002" },
  ];

  it("shows stages with their state while verify runs, then the session", async () => {
    let finish!: (o: Outcome) => void;
    let emit!: (p: Progress) => void;
    const h = harness(golden("patch-b"), {
      verify: ({ onProgress }) => new Promise<Outcome>((res) => { emit = onProgress; finish = res; }),
    });
    const t = mount(h);
    await tick();
    for (const p of STAGES) emit(p);
    await tick();
    const f = t.lastFrame()!;
    expect(f).toContain("checking main..patch-b");
    expect(f).toMatch(/✓ snapshot/);
    expect(f).toMatch(/[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏] rules\s+CHG-002/);
    expect(f).toMatch(/· coverage/);
    expect(f).toContain("Esc / q / Ctrl-C cancels");
    finish(outcome(golden("patch-b")));
    await tick();
    expect(t.lastFrame()).toContain("[Findings 2]");
    t.unmount();
  });

  it.each([["Esc", KEY.esc], ["q", "q"], ["Ctrl-C", KEY.ctrlC]])("%s aborts the run and exits 130", async (_n, key) => {
    let signal!: AbortSignal;
    const h = harness(golden("patch-b"), {
      verify: ({ signal: s }) => {
        signal = s;
        return new Promise<Outcome>((_res, rej) => s.addEventListener("abort", () => rej(Object.assign(new Error("cancelled"), { name: "CancelledError" }))));
      },
    });
    const t = mount(h);
    await tick();
    expect(signal.aborted).toBe(false);
    t.stdin.write(key);
    await tick();
    expect(signal.aborted).toBe(true);
    expect(t.result()?.exitCode).toBe(130);
  });

  it("a second press leaves at once even if the engine does not react", async () => {
    const h = harness(golden("patch-b"), { verify: () => new Promise<Outcome>(() => undefined) });
    const t = mount(h);
    await tick();
    t.stdin.write("q");
    await tick();
    expect(t.lastFrame()).toContain("cancelling");
    expect(t.result()).toBeUndefined();
    t.stdin.write("q");
    await tick();
    expect(t.result()?.exitCode).toBe(130);
  });

  it("a verify failure shows an error screen (r / u / q); q then ends with exit 2 and the message", async () => {
    const verify = vi.fn(async (): Promise<Outcome> => { throw new Error("config file not found"); });
    const t = mount(harness(golden("patch-b"), { verify }));
    await until(() => t.lastFrame()!.includes("u retry"));
    const f = t.lastFrame()!;
    expect(f).toContain("× config file not found");
    expect(f).toContain("u retry · q quit");
    expect(f).not.toContain("snapshot");
    expect(t.result()).toBeUndefined();
    t.stdin.write("u");
    await until(() => verify.mock.calls.length === 2);
    await until(() => t.lastFrame()!.includes("u retry"));
    t.stdin.write("q");
    await until(() => t.result() !== undefined);
    expect(t.result()).toMatchObject({ exitCode: 2, error: "config file not found" });
  });

  it("u reruns verify and shows progress again", async () => {
    const verify = vi.fn(async () => outcome(golden("patch-b")));
    const t = mount(harness(golden("patch-b"), { verify }));
    await tick();
    t.stdin.write("u");
    await tick(60);
    expect(verify).toHaveBeenCalledTimes(2);
    expect(t.lastFrame()).toContain("[Findings 2]");
    t.unmount();
  });
});
