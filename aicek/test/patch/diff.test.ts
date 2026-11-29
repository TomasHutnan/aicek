import { copyFileSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { lineDiff } from "../../src/patch/diff.js";
import { previewFix } from "../../src/patch/index.js";
import type { Report } from "../../src/types.js";
import { loadGolden } from "../golden/compare.js";

describe("lineDiff", () => {
  it("is empty for equal text", () => expect(lineDiff("a\nb\n", "a\nb\n")).toEqual([]));

  it("shows one hunk with context", () => {
    const before = ["1", "2", "3", "4", "5", "6", "7", "8", "9"].join("\n") + "\n";
    const after = ["1", "2", "3", "4", "five", "6", "7", "8", "9"].join("\n") + "\n";
    expect(lineDiff(before, after).map((d) => `${d.kind}:${d.text}`)).toEqual([
      "hunk:@@ -2,7 +2,7 @@", "ctx:2", "ctx:3", "ctx:4", "del:5", "add:five", "ctx:6", "ctx:7", "ctx:8",
    ]);
  });

  it("separates distant changes into two hunks", () => {
    const lines = Array.from({ length: 30 }, (_, i) => `l${i}`);
    const changed = [...lines];
    changed[2] = "X";
    changed[25] = "Y";
    const d = lineDiff(lines.join("\n"), changed.join("\n"));
    expect(d.filter((x) => x.kind === "hunk")).toHaveLength(2);
    expect(d.filter((x) => x.kind === "add").map((x) => x.text)).toEqual(["X", "Y"]);
  });

  it("handles pure insertions and deletions", () => {
    expect(lineDiff("a\nc\n", "a\nb\nc\n").filter((d) => d.kind === "add").map((d) => d.text)).toEqual(["b"]);
    expect(lineDiff("a\nb\nc\n", "a\nc\n").filter((d) => d.kind === "del").map((d) => d.text)).toEqual(["b"]);
  });
});

describe("previewFix", () => {
  const report = loadGolden(new URL("../golden/patch-b.report.json", import.meta.url));

  function repo(): { dir: string; done: () => void } {
    const dir = mkdtempSync(join(tmpdir(), "aicek-prev-"));
    mkdirSync(join(dir, "src"));
    copyFileSync(new URL("../../../demo/base/aicek.yml", import.meta.url), join(dir, "aicek.yml"));
    return { dir, done: () => rmSync(dir, { recursive: true, force: true }) };
  }

  it("explains when a finding has no deterministic fix", () => {
    const r: Report = { ...report, findings: report.findings.map((f) => ({ ...f, edits: undefined })) };
    const { dir, done } = repo();
    try {
      const p = previewFix(dir, "aicek.yml", r, 1);
      expect(p.method).toBe("none");
      expect(p.reason).toMatch(/no deterministic fix.*aicek patch -n1 --agent claude/);
      expect(previewFix(dir, "aicek.yml", r, 9).reason).toBe("no finding #9");
    } finally {
      done();
    }
  });

  it("refuses stale positions without writing anything", () => {
    const { dir, done } = repo();
    try {
      writeFileSync(join(dir, "src/api.ts"), "x\n");
      const p = previewFix(dir, "aicek.yml", report, 1);
      expect(p.method).toBe("none");
      expect(p.reason).toMatch(/outside the file|stale/);
    } finally {
      done();
    }
  });
});
