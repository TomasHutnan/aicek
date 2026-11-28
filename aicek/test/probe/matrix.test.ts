import { describe, expect, it } from "vitest";
import { canonicalSite, minimalCover } from "../../src/probe/matrix.js";
import { expectedActual, parseVitestJson, probeConfigText } from "../../src/probe/run.js";
import type { ProbeOutcome } from "../../src/types.js";

const COLS = ["portal", "api", "batch"];
const row = (...pass: string[]): Record<string, ProbeOutcome> =>
  Object.fromEntries(COLS.map((c) => [c, pass.includes(c) ? "PASS" : "FAIL"])) as Record<string, ProbeOutcome>;

describe("minimalCover", () => {
  it("patch A: one row covers all", () => {
    expect(minimalCover([row("portal", "api", "batch")], COLS)).toEqual({ indices: [0], approximate: false, uncovered: [] });
  });
  it("patch B: each column from exactly one site gives 3", () => {
    expect(minimalCover([row("api"), row("batch"), row("portal")], COLS)).toEqual({ indices: [0, 1, 2], approximate: false, uncovered: [] });
  });
  it("finds the exact minimum where greedy would not", () => {
    // Greedy takes row 0 (3 new columns) and then needs 2 more; the exact cover is rows 1 + 2.
    const cols = ["a", "b", "c", "d", "e", "f"];
    const r = (...p: string[]) => Object.fromEntries(cols.map((c) => [c, p.includes(c) ? "PASS" : "FAIL"])) as Record<string, ProbeOutcome>;
    const rows = [r("b", "c", "d"), r("a", "b", "c"), r("d", "e", "f"), r("a"), r("f")];
    expect(minimalCover(rows, cols).indices).toEqual([1, 2]);
  });
  it("breaks ties by sorted site order", () => {
    expect(minimalCover([row("portal"), row("portal", "api", "batch"), row("portal", "api", "batch")], COLS).indices).toEqual([1]);
    expect(minimalCover([row("portal", "api"), row("batch"), row("portal", "api", "batch")], COLS).indices).toEqual([2]);
  });
  it("reports columns no site reaches and covers the rest", () => {
    expect(minimalCover([row("portal"), row("api")], COLS)).toEqual({ indices: [0, 1], approximate: false, uncovered: ["batch"] });
  });
  it("is greedy and approximate above 12 sites", () => {
    const rows = Array.from({ length: 13 }, (_, i) => (i === 5 ? row("portal", "api") : i === 9 ? row("batch") : row()));
    expect(minimalCover(rows, COLS)).toEqual({ indices: [5, 9], approximate: true, uncovered: [] });
  });
});

describe("canonicalSite", () => {
  it("prefers the policy site", () => {
    expect(canonicalSite([
      { key: "src/api.ts:5", inPolicy: false, handlerLabel: "api" },
      { key: "src/orders/policy.ts:3", inPolicy: true, handlerLabel: null },
    ], COLS)).toBe("src/orders/policy.ts:3");
  });
  it("falls back to the first used_by handler in config order", () => {
    expect(canonicalSite([
      { key: "src/api.ts:5", inPolicy: false, handlerLabel: "api" },
      { key: "src/portal.ts:6", inPolicy: false, handlerLabel: "portal" },
    ], COLS)).toBe("src/portal.ts:6");
    expect(canonicalSite([{ key: "src/x.ts:1", inPolicy: false, handlerLabel: null }], COLS)).toBeNull();
  });
});

describe("vitest JSON", () => {
  it("reads expected and actual from the assertion message", () => {
    expect(expectedActual("AssertionError: expected 'dispatched' to be 'rejected' // Object.is equality\n    at x")).toEqual({ expected: "rejected", actual: "dispatched" });
    expect(expectedActual("AssertionError: expected 3 to equal 4")).toEqual({ expected: "4", actual: "3" });
    expect(expectedActual("Error: boom")).toEqual({ expected: "", actual: "boom" });
  });

  const file = (assertionResults: unknown[], extra: object = {}) => ({ name: "/c/tests/requirements/label.req.ts", status: "failed", assertionResults, ...extra });
  const t = (col: string, title: string, status: string, msg?: string) => ({ ancestorTitles: [col], title, status, failureMessages: msg ? [msg] : [] });

  it("groups by top-level describe and collects failures in column order", () => {
    const json = {
      testResults: [file([
        t("portal", "accepts", "passed"),
        t("batch", "rejects", "failed", "AssertionError: expected 'dispatched' to be 'rejected'"),
        t("api", "rejects", "failed", "AssertionError: expected 'dispatched' to be 'rejected'"),
        t("api", "accepts", "passed"),
        t("other", "x", "failed", "boom"),
      ])],
    };
    const r = parseVitestJson(json, ["/c"], COLS);
    expect(r).toEqual({
      status: "ran",
      results: { portal: "PASS", api: "FAIL", batch: "FAIL" },
      testsPerColumn: { portal: 1, api: 2, batch: 1 },
      otherTitles: ["other"],
      failures: [
        { column: "api", test: "tests/requirements/label.req.ts#api > rejects", input: "rejects", expected: "rejected", actual: "dispatched" },
        { column: "batch", test: "tests/requirements/label.req.ts#batch > rejects", input: "rejects", expected: "rejected", actual: "dispatched" },
      ],
    });
  });
  it("ignores describe names that collide with Object.prototype keys", () => {
    const r = parseVitestJson({ testResults: [file([t("constructor", "x", "failed", "boom"), t("toString", "y", "passed"), t("portal", "a", "passed")])] }, ["/c"], COLS);
    expect(r).toMatchObject({ status: "ran", results: { portal: "PASS", api: "FAIL", batch: "FAIL" }, failures: [] });
  });
  it("a column without tests fails; a file that didn't load is a load error", () => {
    const r = parseVitestJson({ testResults: [file([t("portal", "a", "passed")])] }, ["/c"], COLS);
    expect(r).toMatchObject({ status: "ran", results: { portal: "PASS", api: "FAIL", batch: "FAIL" }, testsPerColumn: { api: 0 } });
    expect(parseVitestJson({ testResults: [file([], { message: "Cannot find module" })] }, ["/c"], COLS)).toEqual({
      status: "load-error",
      reason: "tests/requirements/label.req.ts: failed to load",
    });
    expect(parseVitestJson({}, ["/c"], COLS)).toMatchObject({ status: "error" });
  });
  it("generates a config that extends the repo's and includes the requirement tests", () => {
    const text = probeConfigText("vitest.config.ts", "tests/requirements/label.req.ts");
    expect(text).toContain('import base from "./vitest.config.ts";');
    expect(text).toContain('include: ["tests/requirements/label.req.ts"],');
    expect(probeConfigText(null, "t.req.ts")).toContain("const base = {};");
  });
});
