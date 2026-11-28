import { describe, expect, it } from "vitest";
import { finalizeReport } from "../../src/report/assemble.js";
import { renderTerminal, shouldUseColor } from "../../src/report/terminal.js";
import { GATE, partialB, REPORT_SHA, reportA, reportB } from "./fixtures.js";

describe("terminal output", () => {
  it("renders Patch B like the cli.md target", () => {
    const r = reportB();
    const d = r.decisionHash.slice(0, 4);
    expect(renderTerminal(r, { reportSha: REPORT_SHA })).toBe(
      [
        "aicek verify main..patch-b            aicek.yml@a3f9  aicek 0.1.0",
        "FAIL   score 36  (base 0, +36)   2 blocker · 0 high · 0 medium · 0 low",
        "",
        "#1 BLOCKER  CHG-002 canDispatch  src/api.ts:4 (apiDispatch)             fp 7c1e…",
        "   handler does not use the shared canDispatch",
        "   why:  inline `!o.ready || o.hold` (src/api.ts:5) ≡ ¬canDispatch (src/orders/policy.ts:3)",
        "   cost: rule has 3 edit sites; probe after 1 edit: Portal PASS, API FAIL, Batch FAIL",
        "   fix:  if (!canDispatch(o)) return reject(o);",
        "#2 BLOCKER  CHG-002 canDispatch  src/batch.ts:4 (batchDispatch)   … same rule   fp 41ad…",
        "",
        "Probe canDispatch (one edit at src/orders/policy.ts:3)",
        "           Portal  API   Batch  sites needed",
        "           PASS    FAIL  FAIL   3",
        "   API  an order without a label → expected reject, got accepted   tests/requirements/label.req.ts",
        "",
        "score = Σ CRAP(m) × (1 + dup(m)) × sites(m)   (aicek.yml → metrics.score)",
        "next:  ./aicek patch -B      or   ./aicek patch -n1",
        "report:   .aicek/report.json  sha256 9c2e…",
        `decision: ${d}…`,
        "",
      ].join("\n"),
    );
  });

  it("prints the probe row once (cost), not also under why", () => {
    const r = reportB();
    r.findings[0]!.evidence.push({ kind: "probe", message: "after 1 edit at src/orders/policy.ts:3: portal PASS, api FAIL, batch FAIL" });
    const out = renderTerminal(r);
    expect(out).not.toContain("after 1 edit at");
    expect(out).toContain("probe after 1 edit: Portal PASS, API FAIL, Batch FAIL");
  });

  it("renders Patch A with the all-PASS table and no findings", () => {
    const r = reportA();
    expect(renderTerminal(r, { reportSha: REPORT_SHA })).toBe(
      [
        "aicek verify main..patch-a            aicek.yml@a3f9  aicek 0.1.0",
        "PASS   score 4  (base 0, +4)   0 blocker · 0 high · 0 medium · 0 low",
        "",
        "Probe canDispatch (one edit at src/orders/policy.ts:3)",
        "           Portal  API   Batch  sites needed",
        "           PASS    PASS  PASS   1",
        "",
        "score = Σ CRAP(m) × (1 + dup(m)) × sites(m)   (aicek.yml → metrics.score)",
        "report:   .aicek/report.json  sha256 9c2e…",
        `decision: ${r.decisionHash.slice(0, 4)}…`,
        "",
      ].join("\n"),
    );
  });

  it("lists notChecked, full-scan headers and an approximate cover", () => {
    const p = partialB();
    p.input = { mode: "at", head: "abc123", treeHash: "e".repeat(40) };
    p.notChecked = [{ site: "src/z.ts:3", reason: "unknown direction" }, { site: "src/a.ts:1", reason: "more than 12 atoms" }];
    p.probes[0]!.approximate = true;
    const out = renderTerminal(finalizeReport(p, { gate: GATE }));
    expect(out).toContain("aicek verify at abc123  ");
    expect(out).toContain("FAIL   score 36   2 blocker");
    expect(out).toContain("not checked (2):\n   src/a.ts:1  more than 12 atoms\n   src/z.ts:3  unknown direction\n");
    expect(out).toContain("FAIL   3 (approx.)");
    expect(out).toContain("report:   .aicek/report.json\n");
  });

  it("emits no escape codes without colour and some with it", () => {
    expect(renderTerminal(reportB())).not.toMatch(/\u001b\[/);
    const colored = renderTerminal(reportB(), { color: true });
    expect(colored).toMatch(/\u001b\[/);
    expect(colored.replace(/\u001b\[[0-9;]*m/g, "")).toBe(renderTerminal(reportB()));
  });

  it("decides colour from flag, NO_COLOR and TTY", () => {
    expect(shouldUseColor({ isTTY: true, env: {} })).toBe(true);
    expect(shouldUseColor({ isTTY: false, env: {} })).toBe(false);
    expect(shouldUseColor({ isTTY: true, env: { NO_COLOR: "1" } })).toBe(false);
    expect(shouldUseColor({ isTTY: true, env: { NO_COLOR: "" } })).toBe(true);
    expect(shouldUseColor({ isTTY: true, env: {}, color: false })).toBe(false);
  });
});
