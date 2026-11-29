import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadGolden } from "../golden/compare.js";
import { finalizeReport } from "../../src/report/assemble.js";
import { MD_MARKER, MD_MAX_CHARS, MD_MAX_FINDINGS, escapeMd, renderMarkdown } from "../../src/report/markdown.js";
import { writeOutputs } from "../../src/report/write.js";
import { parseCli } from "../../src/cli.js";
import { GATE, partialA, partialB, reportB, reportWithTerms } from "./fixtures.js";
import type { Finding } from "../../src/types.js";

const golden = (n: string) => new URL(`../golden/${n}.report.json`, import.meta.url);
/** Fills the golden's `<hash>`/`<sha>` placeholders with fixed hex so the snapshots look like real output. */
function concrete(name: string) {
  const r = loadGolden(golden(name));
  const hex = (seed: string, n: number) => seed.repeat(Math.ceil(n / seed.length)).slice(0, n);
  r.decisionHash = hex("51f0c2", 64);
  r.config.hash = hex("a3f9", 64);
  if (r.input.base) r.input.base = hex("1b2c3d", 40);
  r.input.head = hex("9e8d7c", 40);
  r.input.treeHash = hex("e", 40);
  return r;
}
const snap = (n: string) => new URL(`./${n}.md`, import.meta.url).pathname;

describe("markdown report: golden snapshots", () => {
  for (const name of ["patch-a", "patch-b", "patch-c", "edit-config"]) {
    it(`renders ${name} deterministically`, async () => {
      const md = renderMarkdown(concrete(name));
      expect(renderMarkdown(concrete(name))).toBe(md);
      expect(md.startsWith(`${MD_MARKER}\n`)).toBe(true);
      expect(md).not.toMatch(/\d{4}-\d\d-\d\dT/);
      await expect(md).toMatchFileSnapshot(snap(name));
    });
  }

  it("Patch B: blockers, evidence in details, owner's table", () => {
    const md = renderMarkdown(reportB());
    expect(md).toContain("## ❌ FAIL");
    expect(md).toContain("base 0 → head 36 (+36)");
    expect(md).toContain("| 1 | blocker | `CHG-002 canDispatch` | `src/api.ts:4` |");
    expect(md).toContain("<details>");
    expect(md).toContain("| Policy | Portal | API | Batch | Edit sites |");
    expect(md).toContain("| `canDispatch` | ✅ PASS | ❌ FAIL | ❌ FAIL | 3 |");
    expect(md).toContain("**Coverage** measured");
  });
});

describe("markdown report: edge cases", () => {
  it("PASS with no findings", () => {
    const p = partialA();
    const md = renderMarkdown(finalizeReport(p, { gate: GATE }));
    expect(md).toContain("## ✅ PASS");
    expect(md).toContain("No findings.");
    expect(md).not.toContain("| # |");
  });

  it("no tests: coverage not measured, no owner's table", () => {
    const p = partialB();
    p.score = { ...p.score, coverage: "not-measured" };
    p.probes = [];
    p.notChecked = [{ site: "CHG-003", reason: "CHG-003 skipped (--no-tests)" }];
    const md = renderMarkdown(finalizeReport(p, { gate: GATE }));
    expect(md).toContain("**Coverage** not measured");
    expect(md).not.toContain("Owner's table");
    expect(md).toContain("<summary>Not checked (1)</summary>");
  });

  it("a backslash before a pipe in a code span can't end the table cell", () => {
    const p = partialB();
    p.findings = [{ ...(p.findings[0] as Finding), subject: "a\\|b" }];
    const md = renderMarkdown(finalizeReport(p, { gate: GATE }));
    const row = md.split("\n").find((l) => l.startsWith("| 1 |")) as string;
    expect(row).toContain("a\\\\\\|b`");
    // cmark-gfm cell scan: `\\x` is one escaped char, a bare `|` ends the cell.
    const cells = row.replace(/\\./g, "xx").split("|").length - 2;
    expect(cells).toBe(5);
  });

  it("caps the comment length at a line boundary and closes open blocks", () => {
    const p = partialB();
    const f = p.findings[0] as Finding;
    p.findings = Array.from({ length: 10 }, (_, i) => ({ ...f, fingerprint: `${i}`.padStart(64, "0"), evidence: Array.from({ length: 200 }, () => ({ kind: "note", message: "x".repeat(400) })) as Finding["evidence"] }));
    const md = renderMarkdown(finalizeReport(p, { gate: GATE }));
    expect(md.length).toBeLessThanOrEqual(MD_MAX_CHARS);
    expect(md).toContain("Report truncated");
    expect((md.match(/^<details>$/gm) ?? []).length).toBe((md.match(/^<\/details>$/gm) ?? []).length);
  });

  it("escapes pipes, backticks and HTML in messages; never emits raw HTML from report text", () => {
    const p = partialB();
    p.findings = [
      { ...p.findings[0]!, message: "a | b `c` <script>alert(1)</script> & *x* _y_", file: "src/we`ird|.ts", evidence: [{ kind: "equivalence", message: "```\n</details><img src=x>" }] },
    ];
    const md = renderMarkdown(finalizeReport(p, { gate: GATE }));
    expect(md).toContain("a \\| b \\`c\\` &lt;script&gt;alert(1)&lt;/script&gt; &amp; \\*x\\* \\_y\\_");
    expect(md).not.toContain("<script>");
    expect(md).toContain("``src/we`ird\\|.ts:4``");
    // the evidence sits in a fence longer than its own backtick run
    expect(md).toContain("````\n``` </details><img src=x>\nfix:");
    expect(escapeMd("line1\nline2")).toBe("line1 line2");
  });

  it("caps the findings table at 50 rows", () => {
    const p = partialB();
    const base = p.findings[0]!;
    p.findings = Array.from({ length: 53 }, (_, i): Finding => ({ ...base, severity: "low", line: i + 1, fingerprint: String(i).padStart(2, "0").repeat(32) }));
    const md = renderMarkdown(finalizeReport(p, { gate: GATE }));
    expect(md.split("\n").filter((l) => /^\| \d+ \|/.test(l))).toHaveLength(MD_MAX_FINDINGS);
    expect(md).toContain("+3 more in report.json");
  });
});

describe("markdown output file and flag", () => {
  it("writes report.md only when md is in formats, byte-identical across runs", () => {
    const a = mkdtempSync(join(tmpdir(), "aicek-md-"));
    const b = mkdtempSync(join(tmpdir(), "aicek-md-"));
    try {
      const ra = writeOutputs(a, reportB(), ["json", "md"]);
      writeOutputs(b, reportB(), ["json", "md"]);
      expect(readFileSync(join(a, "report.md"), "utf8")).toBe(readFileSync(join(b, "report.md"), "utf8"));
      expect(ra.mdSha).toBeDefined();
      const c = mkdtempSync(join(tmpdir(), "aicek-md-"));
      expect(writeOutputs(c, reportB(), ["json"]).mdSha).toBeUndefined();
      rmSync(c, { recursive: true, force: true });
    } finally {
      rmSync(a, { recursive: true, force: true });
      rmSync(b, { recursive: true, force: true });
    }
  });

  it("--format accepts md", () => {
    expect(parseCli(["verify", "--format", "text,md"])).toMatchObject({ formats: ["text", "md"] });
  });
});

describe("score breakdown", () => {
  it("is a collapsed table with the factors per function", () => {
    const md = renderMarkdown(reportB());
    expect(md).toContain("<summary>Score breakdown</summary>");
    expect(md).toContain("| Function | Location | CRAP | Copy | Sites | Risk |");
    expect(md).toContain("| `apiDispatch` | `src/api.ts:4` | 3 | `canDispatch` | 3 | 18 |");
  });
  it("sums copy-free functions when there are many, caps rows and escapes hostile text", () => {
    const md = renderMarkdown(reportWithTerms(12, 7));
    expect(md).toContain("| 7 functions without copies | | | – | | 7 |");
    expect(md.match(/^\| `copy\d+`/gm)?.length).toBe(10);
    expect(md).toContain("+2 more in report.json");
    const evil = renderMarkdown(reportWithTerms(1, 0, true));
    expect(evil).not.toMatch(/<script/);
  });
  it("is left out when nothing is scored", () => {
    expect(renderMarkdown(loadGolden(golden("edit-config")))).not.toContain("Score breakdown");
  });
});
