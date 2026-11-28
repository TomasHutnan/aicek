import { describe, expect, it } from "vitest";
import { reformat, renameLocals, reorderFunctions } from "../../src/perturb/transforms.js";

const SRC = `import type { Order } from "./types.js";
export function a(o: Order, n = 1) {
  const x = o.id + n;
  if (x > 1) { return { x, o }; }
  return x;
}
export function b(p: Order) {
  return a(p);
}
export const k = 3;
`;

describe("perturb transforms", () => {
  it("reformat changes layout only (tokens identical)", () => {
    const out = reformat(SRC, "f.ts");
    expect(out).not.toBe(SRC);
    expect(out.split("\n").length).toBeGreaterThan(SRC.split("\n").length);
    expect(out.replace(/\s+/g, "")).toBe(SRC.replace(/\s+/g, ""));
  });

  it("reorder reverses top-level functions and keeps everything else", () => {
    const out = reorderFunctions(SRC, "f.ts");
    expect(out.indexOf("function b")).toBeLessThan(out.indexOf("function a"));
    expect([...out.replace(/\s+/g, "")].sort().join("")).toBe([...SRC.replace(/\s+/g, "")].sort().join(""));
  });

  it("rename renames params and locals (incl. shorthand), never exports", () => {
    const out = renameLocals(SRC, "f.ts");
    expect(out).toContain("function a(o_r: Order, n_r = 1)");
    expect(out).toContain("const x_r = o_r.id + n_r");
    expect(out).toContain("{ x: x_r, o: o_r }");
    expect(out).toContain("export const k = 3");
    expect(out).toContain("function b(p_r: Order)");
  });
});

describe("renameLocals safety", () => {
  it("picks a fresh name when `<name>_r` is already used", () => {
    const src = "export function f(a: number) {\n  const a_r = 2;\n  return a + a_r;\n}\n";
    const out = renameLocals(src, "f.ts");
    expect(out).toContain("function f(a_r2: number)");
    expect(out).toContain("const a_r_r = 2");
    expect(out).toContain("return a_r2 + a_r_r");
  });

  it("leaves constructor parameter properties alone", () => {
    const src = "export class C {\n  constructor(private readonly dep: number, other: number) {\n    const z = other;\n  }\n}\n";
    const out = renameLocals(src, "f.ts");
    expect(out).toContain("private readonly dep: number");
    expect(out).toContain("other_r: number");
    expect(out).toContain("const z_r = other_r");
  });
});
