import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { sha256Hex } from "../../src/report/canonical.js";
import { FINGERPRINT_KEY, sarifLevel, toSarif } from "../../src/report/sarif.js";
import { writeOutputs } from "../../src/report/write.js";
import { FP_API, FP_BATCH, partialB, reportA, reportB } from "./fixtures.js";
import { finalizeReport } from "../../src/report/assemble.js";
import { GATE } from "./fixtures.js";

const dirs: string[] = [];
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), "aicek-report-"));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("report.json", () => {
  it("is canonical, byte-stable across runs and insertion order, and its sha is of the bytes", () => {
    const a = tmp();
    const b = tmp();
    const ra = writeOutputs(a, reportB(), ["json"]);
    // Same report built with reversed key insertion order.
    const src = reportB();
    const shuffled = Object.fromEntries(Object.entries(src).reverse()) as typeof src;
    const rb = writeOutputs(join(b, "nested", ".aicek"), shuffled, ["json"]);
    const bytes = readFileSync(join(a, "report.json"));
    expect(bytes.equals(readFileSync(join(b, "nested", ".aicek", "report.json")))).toBe(true);
    expect(ra.reportSha).toBe(rb.reportSha);
    expect(ra.reportSha).toBe(sha256Hex(bytes));
    expect(ra.sarifSha).toBeUndefined();
    const text = bytes.toString("utf8");
    expect(text.endsWith("}\n")).toBe(true);
    expect(text).not.toContain(a);
    expect(text.indexOf('"config"')).toBeLessThan(text.indexOf('"coverage"'));
  });
  it("changes when a line changes (report hash), unlike the decision hash", () => {
    const p = partialB();
    p.findings[0]!.line = 40;
    const moved = finalizeReport(p, { gate: GATE });
    const s1 = writeOutputs(tmp(), reportB(), ["json"]).reportSha;
    const s2 = writeOutputs(tmp(), moved, ["json"]).reportSha;
    expect(s1).not.toBe(s2);
    expect(moved.decisionHash).toBe(reportB().decisionHash);
  });
});

describe("SARIF", () => {
  it("has the 2.1.0 shape with one rule per check code", () => {
    const log = toSarif(reportB());
    expect(log.version).toBe("2.1.0");
    expect(log.$schema).toMatch(/sarif-2\.1\.0/);
    expect(log.runs).toHaveLength(1);
    const run = log.runs[0]!;
    expect(run.tool.driver.name).toBe("aicek");
    expect(run.tool.driver.version).toBe("0.1.0");
    expect(run.tool.driver.rules!.map((r) => r.id)).toEqual(["CHG-002"]);
    expect(run.results).toHaveLength(2);
    const [r1, r2] = run.results!;
    expect(r1!.ruleId).toBe("CHG-002");
    expect(r1!.ruleIndex).toBe(0);
    expect(r1!.level).toBe("error");
    expect(r1!.locations![0]!.physicalLocation!.artifactLocation!.uri).toBe("src/api.ts");
    expect(r1!.locations![0]!.physicalLocation!.region!.startLine).toBe(4);
    expect(r1!.partialFingerprints![FINGERPRINT_KEY]).toBe(FP_API);
    expect(r2!.partialFingerprints![FINGERPRINT_KEY]).toBe(FP_BATCH);
    expect(r1!.relatedLocations![0]!.physicalLocation!.region!.startLine).toBe(5);
    expect(r1!.message.text).toContain("handler does not use the shared canDispatch");
  });
  it("omits invalid related-location line and column like the main location", () => {
    const r = reportB();
    r.findings[0]!.line = 0;
    r.findings[0]!.evidence = [
      { kind: "location", message: "no line", loc: { file: "src/a.ts", line: 0, column: 0 } },
      { kind: "location", message: "no column", loc: { file: "src/a.ts", line: 3, column: 0 } },
    ];
    const res = toSarif(r).runs[0]!.results![0]!;
    expect(res.locations![0]!.physicalLocation!.region).toBeUndefined();
    const [a, b] = res.relatedLocations!;
    expect(a!.physicalLocation!.region).toBeUndefined();
    expect(b!.physicalLocation!.region).toEqual({ startLine: 3 });
  });
  it("maps severities to levels", () => {
    expect(["blocker", "high", "medium", "low", "info"].map((s) => sarifLevel(s as never))).toEqual(["error", "error", "warning", "note", "note"]);
  });
  it("has empty results and no rules for Patch A", () => {
    const run = toSarif(reportA()).runs[0]!;
    expect(run.results).toEqual([]);
    expect(run.tool.driver.rules).toEqual([]);
  });
  it("is written deterministically with no timestamps or absolute paths", () => {
    const a = tmp();
    const b = tmp();
    const sa = writeOutputs(a, reportB(), ["json", "sarif"]).sarifSha;
    const sb = writeOutputs(b, reportB(), ["sarif"]).sarifSha;
    expect(sa).toBeDefined();
    expect(sa).toBe(sb);
    const text = readFileSync(join(a, "report.sarif"), "utf8");
    expect(text).not.toMatch(/Time|"\/|file:\/\//);
    expect(JSON.parse(text)).toEqual(JSON.parse(JSON.stringify(toSarif(reportB()))));
  });
});
