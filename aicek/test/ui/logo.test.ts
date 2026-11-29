import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { LOGO_LINES, LOGO_WIDTH } from "../../src/ui/logo.js";
import { logoFits, startHeader } from "../../src/tui/screens.js";

describe("logo", () => {
  it("equals the artwork file exactly (9 lines, 44 columns)", () => {
    const art = readFileSync(new URL("../fixtures/logo.txt", import.meta.url), "utf8");
    expect(LOGO_LINES.join("\n") + "\n").toBe(art);
    expect(LOGO_LINES).toHaveLength(9);
    for (const l of LOGO_LINES) expect(l.length).toBe(LOGO_WIDTH);
  });

  it("is ASCII only", () => {
    expect(LOGO_LINES.join("\n")).toMatch(/^[\x0a\x20-\x7e]*$/);
  });

  it("shows on a 46x24 terminal with the version under it, in the accent tone", () => {
    expect(logoFits({ columns: 46, rows: 24 })).toBe(true);
    const lines = startHeader({ columns: 100, rows: 30 }, "0.2.1", "the working tree", 3);
    expect(lines.slice(0, 9).map((l) => l[0]!.text)).toEqual([...LOGO_LINES]);
    expect(lines[0]![0]!.tone).toBe("accent");
    expect(lines[9]!.map((s) => s.text).join("")).toBe("aicek 0.2.1 · deterministic quality gate");
  });

  it("falls back to a one-line title when the terminal is narrower than 46 columns or shorter than 24 rows", () => {
    for (const size of [{ columns: 45, rows: 40 }, { columns: 120, rows: 23 }]) {
      expect(logoFits(size)).toBe(false);
      const lines = startHeader(size, "0.2.1", "the working tree", 0);
      expect(lines).toHaveLength(1);
      expect(lines[0]!.map((s) => s.text).join("")).toMatch(/^aicek {2}checking the working tree/);
    }
  });
});
