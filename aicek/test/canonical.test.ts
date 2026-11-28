import { describe, expect, it } from "vitest";
import { canonicalHash, canonicalJson, sha256Hex } from "../src/report/canonical.js";
import { byteCompare, compareFindings, sortBytes } from "../src/util/sort.js";
import { splitCommand } from "../src/util/exec.js";
import type { Finding } from "../src/types.js";

describe("canonical JSON", () => {
  it("sorts keys and is independent of insertion order", () => {
    expect(canonicalJson({ b: 1, a: { d: [3, 1], c: "x" } })).toBe('{"a":{"c":"x","d":[3,1]},"b":1}');
    expect(canonicalHash({ x: 1, y: 2 })).toBe(canonicalHash({ y: 2, x: 1 }));
  });
  it("is stable across repeated runs", () => {
    const v = { findings: [{ rule: "CHG-002", line: 11 }], score: { base: 0, head: 36 } };
    const hashes = new Set(Array.from({ length: 10 }, () => canonicalHash(structuredClone(v))));
    expect(hashes.size).toBe(1);
  });
  it("hashes with sha256 hex", () => {
    expect(sha256Hex("")).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
  });
});

describe("byte sort", () => {
  it("orders by UTF-8 bytes, not locale", () => {
    expect(sortBytes(["b", "B", "a", "_", "é", "Z"])).toEqual(["B", "Z", "_", "a", "b", "é"]);
    expect(byteCompare("src/a.ts", "src/a.ts")).toBe(0);
  });
  it("orders findings severity → file → line → rule", () => {
    const f = (severity: Finding["severity"], file: string, line: number, rule: string): Finding => ({
      rule, severity, file, line, message: "", evidence: [], fingerprint: `${rule}${file}${line}`,
    });
    const sorted = [f("high", "a.ts", 1, "DUP-001"), f("blocker", "b.ts", 9, "CHG-002"), f("blocker", "b.ts", 2, "X"), f("blocker", "a.ts", 5, "CHG-002")].sort(compareFindings);
    expect(sorted.map((x) => `${x.severity} ${x.file}:${x.line}`)).toEqual(["blocker a.ts:5", "blocker b.ts:2", "blocker b.ts:9", "high a.ts:1"]);
  });
});

describe("splitCommand", () => {
  it("splits with quotes", () => {
    expect(splitCommand(`vitest run --coverage --coverage.reporter=lcov "a b"`)).toEqual(["vitest", "run", "--coverage", "--coverage.reporter=lcov", "a b"]);
  });
  it("joins adjacent quoted and unquoted segments into one word", () => {
    expect(splitCommand(`run --flag="a b" x'y z'w`)).toEqual(["run", "--flag=a b", "xy zw"]);
    expect(splitCommand(`a ""  '' b`)).toEqual(["a", "", "", "b"]);
    expect(splitCommand(String.raw`  spaced\ arg  "q\"uote" 'lit\eral'  `)).toEqual(["spaced arg", 'q"uote', String.raw`lit\eral`]);
  });
  it("rejects unterminated quotes", () => {
    expect(() => splitCommand(`vitest "run`)).toThrow(/unterminated/);
  });
});
