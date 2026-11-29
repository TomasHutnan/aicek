import { render } from "ink-testing-library";
import { describe, expect, it } from "vitest";
import { App } from "../../src/tui/app.js";
import { LOGO_LINES, robotSpans } from "../../src/ui/logo.js";
import type { UiDeps, UiOptions } from "../../src/tui/types.js";

const never = (): Promise<never> => new Promise(() => {});
const deps: UiDeps = { verify: never, preview: () => ({ method: "none", files: [] }), apply: never, openEditor: () => ({ message: "", spawned: false }) };
const tick = (ms = 30): Promise<void> => new Promise((r) => setTimeout(r, ms));

async function frame(size: { columns: number; rows: number }): Promise<string> {
  const opts: UiOptions = { deps, color: false, target: "main..patch-b", size, version: "0.2.3" };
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
    for (const l of robotSpans(true)) expect(f).toContain(l.map((x) => x.text).join("").trim());   // no colour: the ASCII robot
    expect(f).toContain("aicek 0.2.3 · deterministic quality gate");
    expect(f).toContain("snapshot");
  });

  it("falls back to the one-line title on a small terminal", async () => {
    for (const size of [{ columns: 45, rows: 40 }, { columns: 100, rows: 22 }]) {
      const f = await frame(size);
      expect(f).not.toContain("|  $$$$$$$|");
      expect(f).toMatch(/\[o_o\] aicek {2}checking main\.\.patch-b/);
    }
  });
});
