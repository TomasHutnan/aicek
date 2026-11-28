import { describe, expect, it } from "vitest";
import { functionCoverage, lcovHash, normalizeLcovPath, parseLcov } from "../../src/score/lcov.js";

const ROOT = "/tmp/aicek/abc/coverage-head-1";

describe("normalizeLcovPath", () => {
  it.each([
    ["src/a.ts", "src/a.ts"],
    ["./src/a.ts", "src/a.ts"],
    ["src//b/../a.ts", "src/a.ts"],
    [`${ROOT}/src/a.ts`, "src/a.ts"],
    ["src\\win\\a.ts", "src/win/a.ts"],
  ])("%s → %s", (raw, want) => {
    expect(normalizeLcovPath(raw, [ROOT])).toBe(want);
  });

  it.each(["/elsewhere/src/a.ts", "../outside.ts", "", `${ROOT}-other/src/a.ts`, "C:/x/a.ts"])("drops %j", (raw) => {
    expect(normalizeLcovPath(raw, [ROOT])).toBeNull();
  });

  it("tries every root", () => {
    expect(normalizeLcovPath("/real/dir/src/a.ts", [ROOT, "/real/dir/"])).toBe("src/a.ts");
  });
});

describe("parseLcov", () => {
  const text = [
    "TN:",
    `SF:${ROOT}/src/api.ts`,
    "FNDA:3,apiDispatch", // FNDA before FN is allowed
    "FN:4,apiDispatch",
    "FNF:1",
    "DA:5,3",
    "DA:6,0,abcdef", // optional checksum
    "BRDA:5,0,0,2",
    "BRDA:5,0,1,-",
    "LF:2",
    "LH:1",
    "end_of_record",
    "SF:/elsewhere/x.ts",
    "DA:1,1",
    "end_of_record",
    "SF:src/api.ts", // a second record for the same file merges
    "DA:6,2",
    "FNDA:1,apiDispatch",
    "BRDA:5,0,1,1",
    "DA:oops",
    "end_of_record",
  ].join("\r\n");

  it("parses SF, DA, FN/FNDA and BRDA and merges records", () => {
    const r = parseLcov(text, [ROOT]);
    expect(r.ignored).toBe(1);
    expect(r.malformed).toBe(1);
    expect([...r.data.files.keys()]).toEqual(["src/api.ts"]);
    const f = r.data.files.get("src/api.ts")!;
    expect([...f.lines]).toEqual([[5, 3], [6, 2]]);
    expect(f.functions.get("apiDispatch")).toEqual({ name: "apiDispatch", line: 4, endLine: null, hits: 4 });
    expect(f.branches.get("5,0,0")!.taken).toBe(2);
    expect(f.branches.get("5,0,1")!.taken).toBe(1);
  });

  it("reads the lcov 2.x FN form with an end line", () => {
    const f = parseLcov("SF:a.ts\nFN:3,9,f\nFNDA:0,f\nend_of_record\n", [ROOT]).data.files.get("a.ts")!;
    expect(f.functions.get("f")).toEqual({ name: "f", line: 3, endLine: 9, hits: 0 });
  });

  it("drops FNDA without a matching FN", () => {
    const f = parseLcov("SF:a.ts\nFNDA:2,ghost\nend_of_record\n", [ROOT]).data.files.get("a.ts")!;
    expect(f.functions.size).toBe(0);
  });

  it("tolerates a missing final end_of_record and empty input", () => {
    expect(parseLcov("SF:a.ts\nDA:1,1", [ROOT]).data.files.get("a.ts")!.lines.get(1)).toBe(1);
    expect(parseLcov("", [ROOT]).data.files.size).toBe(0);
  });
});

describe("lcovHash", () => {
  it("ignores record order, TN/summary lines and the absolute root", () => {
    const a = parseLcov(`TN:x\nSF:${ROOT}/b.ts\nDA:1,1\nLF:1\nend_of_record\nSF:${ROOT}/a.ts\nDA:2,0\nend_of_record\n`, [ROOT]).data;
    const b = parseLcov("SF:/other/a.ts\nDA:2,0\nend_of_record\nSF:/other/b.ts\nDA:1,1\nend_of_record\n", ["/other"]).data;
    expect(lcovHash(a)).toBe(lcovHash(b));
    expect(lcovHash(a)).toMatch(/^[0-9a-f]{64}$/);
  });

  it("changes when a hit count changes", () => {
    const a = parseLcov("SF:a.ts\nDA:1,1\nend_of_record\n", [ROOT]).data;
    const b = parseLcov("SF:a.ts\nDA:1,2\nend_of_record\n", [ROOT]).data;
    expect(lcovHash(a)).not.toBe(lcovHash(b));
  });
});

describe("functionCoverage", () => {
  const data = parseLcov(
    [
      "SF:src/a.ts",
      "DA:2,1", "DA:3,0", "DA:4,1", "DA:10,5",
      "FN:20,empty", "FNDA:1,empty",
      "FN:30,neverRun", "FNDA:0,neverRun",
      "end_of_record",
    ].join("\n"),
    [ROOT],
  ).data;
  const fn = (startLine: number, endLine: number, file = "src/a.ts") => ({ file, span: { file, startLine, endLine } });

  it("covered DA lines / DA lines in the span, inclusive", () => {
    expect(functionCoverage(data, fn(1, 5))).toMatchObject({ pct: (2 / 3) * 100, source: "lines", covered: 2, total: 3 });
    expect(functionCoverage(data, fn(4, 10))).toMatchObject({ pct: 100, covered: 2, total: 2 });
    expect(functionCoverage(data, fn(3, 3))).toMatchObject({ pct: 0, source: "lines" });
  });

  it("falls back to FNDA when the span has no DA line", () => {
    expect(functionCoverage(data, fn(20, 21))).toMatchObject({ pct: 100, source: "function" });
    expect(functionCoverage(data, fn(30, 31))).toMatchObject({ pct: 0, source: "function" });
  });

  it("two FN records on one line: the byte-wise first name wins, whatever the record order", () => {
    const a = parseLcov("SF:x.ts\nFN:5,b\nFNDA:0,b\nFN:5,a\nFNDA:1,a\nend_of_record\n", [ROOT]).data;
    const b = parseLcov("SF:x.ts\nFN:5,a\nFNDA:1,a\nFN:5,b\nFNDA:0,b\nend_of_record\n", [ROOT]).data;
    expect(functionCoverage(a, fn(5, 6, "x.ts"))).toMatchObject({ pct: 100, source: "function" });
    expect(functionCoverage(b, fn(5, 6, "x.ts"))).toMatchObject({ pct: 100, source: "function" });
  });

  it("is 0 % and missing without data", () => {
    expect(functionCoverage(data, fn(40, 50))).toMatchObject({ pct: 0, source: "missing", reason: "no instrumentable lines in span" });
    expect(functionCoverage(data, fn(1, 5, "src/b.ts"))).toMatchObject({ pct: 0, source: "missing", reason: "file not in LCOV" });
    expect(functionCoverage(null, fn(1, 5))).toMatchObject({ pct: 0, source: "missing", reason: "no coverage data" });
  });
});
