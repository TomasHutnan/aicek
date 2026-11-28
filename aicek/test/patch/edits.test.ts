import { describe, expect, it } from "vitest";
import { applyEdits, dedupeEdits } from "../../src/patch/edits.js";
import type { FixEdit } from "../../src/types.js";

const e = (line: number, column: number, endLine: number, endColumn: number, replacement: string, file = "a.ts"): FixEdit => ({ file, line, column, endLine, endColumn, replacement });

describe("applyEdits", () => {
  const text = "import x;\nif (!a || b) return;\n";
  it("applies bottom-up, once per identical edit", () => {
    const imp = e(1, 10, 1, 10, "\nimport y;");
    const cond = e(2, 5, 2, 12, "!ok(a)");
    const r = applyEdits(text, [imp, cond, imp]);
    expect(r).toEqual({ ok: true, text: "import x;\nimport y;\nif (!ok(a)) return;\n" });
  });
  it("rejects overlaps and positions outside the file", () => {
    expect(applyEdits(text, [e(2, 5, 2, 12, "x"), e(2, 8, 2, 10, "y")])).toMatchObject({ ok: false });
    expect(applyEdits(text, [e(9, 1, 9, 2, "x")])).toMatchObject({ ok: false });
  });
  it("dedupes", () => {
    expect(dedupeEdits([e(1, 1, 1, 1, "x"), e(1, 1, 1, 1, "x")])).toHaveLength(1);
  });
});
