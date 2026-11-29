import { render } from "ink-testing-library";
import { describe, expect, it } from "vitest";
import { App } from "../../src/tui/app.js";
import { LOGO_LINES } from "../../src/ui/logo.js";
import type { UiDeps, UiOptions } from "../../src/tui/types.js";

const never = (): Promise<never> => new Promise(() => {});
const deps: UiDeps = { verify: never, preview: () => ({ method: "none", files: [] }), apply: never, openEditor: () => ({ message: "", spawned: false }) };
const tick = (ms = 30): Promise<void> => new Promise((r) => setTimeout(r, ms));

async function frame(size: { columns: number; rows: number }): Promise<string> {
  const opts: UiOptions = { deps, color: false, target: "main..patch-b", size, version: "0.2.2" };
  const t = render(<App opts={opts} onDone={() => {}} />);
  await tick();
  const f = t.lastFrame()!;
  t.unmount();
  return f;
}

describe("start screen", () => {
  it("shows the logo and the version on a roomy terminal", async () => {
    const f = await frame({ columns: 100, rows: 30 });
    for (const l of LOGO_LINES) expect(f).toContain(l.trimEnd());
    expect(f).toContain("aicek 0.2.2 · deterministic quality gate");
    expect(f).toContain("snapshot");
  });

  it("falls back to the one-line title on a small terminal", async () => {
    for (const size of [{ columns: 45, rows: 40 }, { columns: 100, rows: 23 }]) {
      const f = await frame(size);
      expect(f).not.toContain("|  $$$$$$$|");
      expect(f).toMatch(/aicek {2}checking main\.\.patch-b/);
    }
  });
});
