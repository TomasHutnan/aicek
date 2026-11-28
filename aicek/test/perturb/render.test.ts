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
});
