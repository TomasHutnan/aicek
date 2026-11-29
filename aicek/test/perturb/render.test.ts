import { describe, expect, it } from "vitest";
import { renderPerturb, type PerturbResult } from "../../src/perturb/index.js";

const row = (run: number, variant: string, effective: boolean) => ({ run, variant, verdict: "FAIL" as const, score: 36, reportHash: "a".repeat(64), decisionHash: "b".repeat(64), inputHead: "c", effective });

describe("renderPerturb", () => {
  it("flags a variant that changed nothing", () => {
    const res: PerturbResult = { command: "x", runs: [row(1, "exact rerun", true), row(2, "reformatted", false)], exactReportsMatch: true, allDecisionsMatch: true, variantsEffective: false };
    const out = renderPerturb(res);
    expect(out).toContain("✗ variant changed nothing");
    expect(out).toContain("every variant changed the input: NO");
  });

  it("maps marks to ASCII in plain mode and colours them in pretty mode", () => {
    const res: PerturbResult = { command: "x", runs: [row(1, "exact rerun", true), row(2, "reformatted", false)], exactReportsMatch: true, allDecisionsMatch: true, variantsEffective: false };
    const plain = renderPerturb(res, { mode: "plain" });
    expect(plain).toMatch(/^[\x0a\x20-\x7e]*$/);
    expect(plain).toContain("FAIL variant changed nothing");
    const colored = renderPerturb(res, { mode: "pretty", color: true });
    expect(colored).toMatch(/\u001b\[/);
    expect(colored.replace(/\u001b\[[0-9;]*m/g, "")).toBe(renderPerturb(res));
  });
});
