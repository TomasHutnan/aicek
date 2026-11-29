/** The progress screen: counts, bar, truncated and sanitised detail, throttling. */
import { render } from "ink-testing-library";
import { describe, expect, it } from "vitest";
import { App } from "../../src/tui/app.js";
import { ProgressBuffer, progressBar, stageRow, truncateStart } from "../../src/tui/screens.js";
import type { Outcome, Progress, UiDeps } from "../../src/tui/types.js";
import { loadGolden } from "../golden/compare.js";

const tick = (ms = 30): Promise<void> => new Promise((r) => setTimeout(r, ms));
const text = (l: { text: string }[]): string => l.map((s) => s.text).join("");
const out = (): Outcome => ({ report: loadGolden(new URL("../golden/patch-b.report.json", import.meta.url)), reportSha: "0".repeat(64), reportPath: ".aicek/report.json" });

describe("pure helpers", () => {
  it("bar fills proportionally; truncation keeps the end of a path", () => {
    expect(progressBar(0, 4, 8)).toBe("────────");
    expect(progressBar(2, 4, 8)).toBe("━━━━────");
    expect(progressBar(9, 4, 8)).toBe("━━━━━━━━");
    expect(truncateStart("src/very/long/path/file.ts", 12)).toBe("…ath/file.ts");
    expect(truncateStart("abc", 10)).toBe("abc");
    expect(truncateStart("abcdef", 1)).toBe("…");
  });

  it("a running row shows spinner, i/n, bar and detail; a done row shows the count", () => {
    const row = text(stageRow("facts", { status: "running", current: 12, total: 40, detail: "head src/a.ts" }, "⠋", 80));
    expect(row).toContain("⠋ facts");
    expect(row).toContain("12/40");
    expect(row).toContain("━");
    expect(row).toContain("head src/a.ts");
    expect(text(stageRow("facts", { status: "done", summary: "412 files" }, "⠋", 80))).toBe("  ✓ facts    412 files");
    // no total: no bar, no count
    expect(text(stageRow("coverage", { status: "running", detail: "head npm test" }, "⠋", 80))).not.toMatch(/━|\d+\/\d+/);
  });

  it("the detail is cut to the width (keeps the file name) and never wraps", () => {
    const row = text(stageRow("facts", { status: "running", current: 1, total: 2, detail: "head src/" + "deep/".repeat(30) + "file.ts" }, "⠋", 60));
    expect([...row].length).toBeLessThanOrEqual(60);
    expect(row).toContain("…");
    expect(row.endsWith("file.ts")).toBe(true);
  });

  it("the buffer sanitises detail, keeps the last update and keeps the previous detail when an update has none", () => {
    const b = new ProgressBuffer();
    b.apply({ stage: "facts", status: "start" });
    b.apply({ stage: "facts", status: "update", detail: "a\x1b[31m.ts", current: 1, total: 3 });
    b.apply({ stage: "facts", status: "update", current: 2, total: 3 });
    const s = b.snapshot();
    expect(s.facts?.detail).toBe("a\\x1b[31m.ts");
    expect(s.facts?.current).toBe(2);
    expect(b.dirty).toBe(false);
    b.apply({ stage: "facts", status: "done", detail: "3 files" });
    expect(b.snapshot().facts).toEqual({ status: "done", summary: "3 files" });
  });
});

describe("progress screen", () => {
  function mount(events: (emit: (p: Progress) => void) => Promise<void>, size = { columns: 100, rows: 30 }) {
    const deps: UiDeps = {
      verify: async ({ onProgress }) => { await events(onProgress); return out(); },
      preview: () => ({ method: "none", files: [] }),
      apply: async () => ({ ok: true, message: "" }),
      openEditor: () => ({ message: "", spawned: false }),
    };
    return render(<App opts={{ deps, color: false, target: "main..x", size }} onDone={() => undefined} />);
  }

  it("shows finished stages with their count and the running one with i/n, bar and detail", async () => {
    const t = mount(async (emit) => {
      emit({ stage: "snapshot", status: "start" });
      emit({ stage: "snapshot", status: "done", detail: "58 files" });
      emit({ stage: "facts", status: "start" });
      emit({ stage: "facts", status: "update", detail: "head src/api.ts", current: 12, total: 40 });
      await tick(400);
    });
    await tick(150);
    const f = t.lastFrame()!;
    expect(f).toMatch(/✓ snapshot 58 files/);
    expect(f).toMatch(/facts {4}━+─* 12\/40 head src\/api\.ts/);
    expect(f).toMatch(/· coverage/);
    expect(f).toContain("Esc / q / Ctrl-C cancels");
    t.unmount();
  });

  it("truncates a long detail to the terminal width and sanitises it", async () => {
    const t = mount(async (emit) => {
      emit({ stage: "facts", status: "start" });
      emit({ stage: "facts", status: "update", detail: `head src/${"x/".repeat(60)}\x1b[31mevil.ts`, current: 1, total: 2 });
      await tick(300);
    }, { columns: 50, rows: 30 });
    await tick(120);
    const f = t.lastFrame()!;
    expect(f).not.toContain("\x1b");
    const row = f.split("\n").find((l) => l.includes("facts"))!;
    expect(row.length).toBeLessThanOrEqual(50);
    expect(row).toContain("evil.ts");
    t.unmount();
  });

  it("throttles: a burst of 5000 events costs a bounded number of frames and the last one wins", async () => {
    const t = mount(async (emit) => {
      emit({ stage: "facts", status: "start" });
      for (let i = 1; i <= 5000; i++) emit({ stage: "facts", status: "update", detail: `head src/f${i}.ts`, current: i, total: 5000 });
      await tick(400);
    });
    await tick(300);
    expect(t.lastFrame()).toContain("5000/5000");
    expect(t.frames.length).toBeLessThan(40);   // 300 ms at 20 updates/s is about 6; generous bound
    t.unmount();
  });
});
