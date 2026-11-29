import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { LOGO_LINES, LOGO_WIDTH, ROBOT_HEIGHT, ROBOT_LINES, ROBOT_WIDTH, robotSpans } from "../../src/ui/logo.js";
import { logoFits, robotFits, startHeader } from "../../src/tui/screens.js";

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

  it("the robot equals its artwork file (10 lines, 22 columns)", () => {
    const art = readFileSync(new URL("../fixtures/robot.txt", import.meta.url), "utf8");
    expect(ROBOT_LINES.join("\n") + "\n").toBe(art);
    expect(ROBOT_LINES).toHaveLength(ROBOT_HEIGHT);
    for (const l of ROBOT_LINES) expect([...l].length).toBe(ROBOT_WIDTH);
  });

  it("colours the check mark green and the flower red; the ASCII variant has plain ASCII only", () => {
    const spans = robotSpans(false).flat();
    expect(spans.filter((s) => s.tone === "ok").map((s) => s.text)).toEqual(["✓"]);
    expect(spans.filter((s) => s.tone === "danger").map((s) => s.text)).toEqual(["✿"]);
    const ascii = robotSpans(true).flat();
    expect(ascii.map((s) => s.text).join("")).toMatch(/^[\x20-\x7e]*$/);
    expect(ascii.filter((s) => s.tone === "ok").map((s) => s.text)).toEqual(["v"]);
    expect(ascii.filter((s) => s.tone === "danger").map((s) => s.text)).toEqual(["*"]);
  });

  it("shows the robot beside the wordmark on an 80x24 terminal, the version under the wordmark", () => {
    expect(robotFits({ columns: 80, rows: 24 })).toBe(true);
    const lines = startHeader({ columns: 80, rows: 24 }, "0.2.2", "the working tree", 3);
    const text = lines.map((l) => l.map((s) => s.text).join(""));
    expect(lines).toHaveLength(ROBOT_HEIGHT + 1);
    for (let i = 0; i < ROBOT_HEIGHT; i++) expect(text[i]!.startsWith(ROBOT_LINES[i]!)).toBe(true);
    for (let i = 0; i < LOGO_LINES.length; i++) expect(text[i]!.endsWith(LOGO_LINES[i]!)).toBe(true);
    expect(text[9]).toContain("aicek 0.2.2 · deterministic quality gate");
    for (const t of text) expect(t.length).toBeLessThanOrEqual(80);
    expect(text[10]).toBe("checking the working tree  3s");
  });

  it("shows on a 46x24 terminal with the version under it, in the accent tone", () => {
    expect(logoFits({ columns: 46, rows: 24 })).toBe(true);
    expect(robotFits({ columns: 67, rows: 30 })).toBe(false);
    const lines = startHeader({ columns: 60, rows: 30 }, "0.2.2", "the working tree", 3);
    expect(lines.slice(0, 9).map((l) => l[0]!.text)).toEqual([...LOGO_LINES]);
    expect(lines[0]![0]!.tone).toBe("accent");
    expect(lines[9]!.map((s) => s.text).join("")).toBe("aicek 0.2.2 · deterministic quality gate");
  });

  it("falls back to a one-line title when the terminal is narrower than 46 columns or shorter than 24 rows", () => {
    // shorter than 24 rows: a wide terminal still fits the robot at 23 rows (robotFits), a narrower one falls back
    for (const size of [{ columns: 45, rows: 40 }, { columns: 60, rows: 23 }, { columns: 120, rows: 22 }]) {
      const lines = startHeader(size, "0.2.2", "the working tree", 0);
      expect(lines).toHaveLength(1);
      expect(lines[0]!.map((s) => s.text).join("")).toMatch(/^\[•‿•\] aicek {2}checking the working tree/);
    }
    expect(startHeader({ columns: 45, rows: 40 }, "0.2.2", "x", 0, true)[0]![0]!.text).toBe("[o_o]");
  });
});
