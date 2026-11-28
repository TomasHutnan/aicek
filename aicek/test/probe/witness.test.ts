import { existsSync, symlinkSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { runWitnesses, writeWitnessFiles } from "../../src/probe/witness.js";
import { driftOutcomes, type DriftOutcome } from "../../src/rules/own/drift.js";
import { policySitesIn } from "../../src/rules/own/policy.js";
import type { Snapshot } from "../../src/types.js";
import { cleanupTemps, DISPATCH, factsFor, makeConfig, ORDER_TYPES, POLICY, tempDir } from "../rules/helpers.js";

afterAll(cleanupTemps);

const nm = resolve(dirname(fileURLToPath(import.meta.url)), "../../../demo/base/node_modules");
const haveVitest = existsSync(join(nm, ".bin", "vitest"));
const config = makeConfig({ canDispatch: { file: "src/orders/policy.ts", used_by: { api: "src/api.ts#apiDispatch" } } });
const API = `import { dispatch, reject } from "./orders/dispatch.js";
import type { Order, Result } from "./orders/types.js";

export function apiDispatch(o: Order): Result {
  if (!o.ready) return reject(o);
  return dispatch(o);
}
`;

function setup() {
  const { facts, dir } = factsFor({ "src/orders/types.ts": ORDER_TYPES, "src/orders/dispatch.ts": DISPATCH, "src/orders/policy.ts": POLICY, "src/api.ts": API });
  symlinkSync(nm, join(dir, "node_modules"));
  const snapshot: Snapshot = { ref: "t", commit: null, treeHash: "a".repeat(40), dir };
  const p = policySitesIn(config, facts, "canDispatch");
  const outcomes = driftOutcomes(p, config, facts, dir);
  const base = { config, head: facts, headSnapshot: snapshot, findings: outcomes.map((o) => o.finding), outDir: ".aicek", cacheRoot: tempDir("aicek-witness-cache-") };
  return { base, outcomes, dir };
}

describe.skipIf(!haveVitest)("DUP-002 witness stage", () => {
  it("confirms a real counterexample: the witness fails with the predicted values", async () => {
    const { base, outcomes } = setup();
    const out = await runWitnesses({ ...base, tests: true });
    expect(out.notChecked).toEqual([]);
    expect(out.files).toHaveLength(1);
    const path = `.aicek/witness/${outcomes[0]!.finding.fingerprint.slice(0, 12)}.test.ts`;
    expect(out.files[0]!.path).toBe(path);
    expect(out.findings[0]!.evidence.at(-1)).toEqual({ kind: "note", message: `confirmed by running ${path}: on { hold: true, ready: true } the copy at src/api.ts:5 lets it through, canDispatch rejects it` });
    // Same input, same bytes.
    const again = await runWitnesses({ ...base, tests: true });
    expect(again.files).toEqual(out.files);
    expect(JSON.stringify(again.findings)).toBe(JSON.stringify(out.findings));
  }, 120_000);

  it("drops a witness that passes (the model was wrong) and says why", async () => {
    const { base, outcomes } = setup();
    // A wrong model: claims the copy gives true on the input where it really gives false.
    const wrong: DriftOutcome = { ...outcomes[0]!, witness: { ...outcomes[0]!.witness!, input: { hold: false, ready: true } } };
    const out = await runWitnesses({ ...base, tests: true, outcomes: [wrong] });
    expect(out.files).toEqual([]);
    expect(out.findings).toEqual(base.findings);
    expect(out.notChecked).toHaveLength(1);
    expect(out.notChecked[0]!.reason).toMatch(/witness dropped: .* passed on the copy, so the counterexample was wrong/);
  }, 120_000);

  it("drops a witness that fails for another reason", async () => {
    const { base, outcomes } = setup();
    const broken: DriftOutcome = { ...outcomes[0]!, witness: { ...outcomes[0]!.witness!, copyText: "!o.nope.ready" } };
    const out = await runWitnesses({ ...base, tests: true, outcomes: [broken] });
    expect(out.files).toEqual([]);
    expect(out.notChecked[0]!.reason).toMatch(/witness dropped: .* failed for another reason/);
  }, 120_000);

  it("a copy that returns the string 'true' does not confirm", async () => {
    const { base, outcomes } = setup();
    // The model says copy=false; the file's copy really returns the string "false" (a quoted token must not match).
    const stringy: DriftOutcome = { ...outcomes[0]!, witness: { ...outcomes[0]!.witness!, copyText: '"false"' } };
    const out = await runWitnesses({ ...base, tests: true, outcomes: [stringy] });
    expect(out.files).toEqual([]);
    expect(out.notChecked[0]!.reason).toMatch(/witness dropped: .* failed for another reason/);
  }, 120_000);

  it("declares the skip with --no-tests and runs nothing", async () => {
    const { base } = setup();
    const out = await runWitnesses({ ...base, tests: false });
    expect(out.ran).toBe(false);
    expect(out.files).toEqual([]);
    expect(out.notChecked).toEqual([{ site: "src/api.ts:5", reason: "DUP-002 canDispatch: witness skipped (--no-tests)" }]);
  });

  it("writes and replaces the witness directory", async () => {
    const root = tempDir("aicek-witness-out-");
    await writeWitnessFiles(root, ".aicek", [{ path: ".aicek/witness/a.test.ts", text: "x\n" }]);
    expect(readFileSync(join(root, ".aicek/witness/a.test.ts"), "utf8")).toBe("x\n");
    await writeWitnessFiles(root, ".aicek", []);
    expect(existsSync(join(root, ".aicek/witness"))).toBe(false);
  });
});
