/**
 * DUP-002 witness stage (rules.md): run each generated witness test in a throwaway copy of the head
 * snapshot, with the probe's machinery (run.ts). A witness must FAIL by its assertion with the values
 * the model predicted: that confirms the counterexample. Anything else drops the witness and says why
 * in notChecked (our counterexample was wrong, the file doesn't load, vitest is missing or timed out).
 */
import { mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { AicekConfig } from "../config/schema.js";
import { renderValue } from "../facts/drift.js";
import { driftAnalysis, renderWitness, witnessNameLength, witnessPath, type DriftOutcome, type WitnessSpec } from "../rules/own/drift.js";
import { policySitesIn } from "../rules/own/policy.js";
import type { Evidence, Facts, Finding, NotChecked, Snapshot } from "../types.js";
import { byteCompare } from "../util/sort.js";
import { runRequirementTests, Workspace } from "./run.js";
import { reportDetail } from "../util/progress.js";

export interface WitnessFile {
  /** Repo-relative, `<output dir>/witness/<fp12>.test.ts`. */
  path: string;
  text: string;
}

export interface WitnessStageInput {
  config: AicekConfig;
  head: Facts;
  headSnapshot: Snapshot;
  /** Head findings after the rules ran; DUP-002 ones with a witness spec get confirmed or left as they are. */
  findings: readonly Finding[];
  /** Repo-relative output directory (`.aicek`). */
  outDir: string;
  /** false with --no-tests: nothing runs, the skip is declared. */
  tests: boolean;
  cacheRoot?: string;
  timeoutMs?: number;
  /** Test hook: use these outcomes instead of deriving them from the head facts. */
  outcomes?: readonly DriftOutcome[];
}

export interface WitnessStageOutput {
  findings: Finding[];
  files: WitnessFile[];
  notChecked: NotChecked[];
  /** True when vitest ran at least once. */
  ran: boolean;
}

const site = (f: Finding): string => `${f.file}:${f.line}`;

export async function runWitnesses(input: WitnessStageInput): Promise<WitnessStageOutput> {
  const byFp = new Map(input.findings.filter((f) => f.rule === "DUP-002").map((f) => [f.fingerprint, f] as const));
  const targets: { finding: Finding; witness: WitnessSpec }[] = [];
  const analyses = input.outcomes
    ? { outcomes: input.outcomes, notChecked: [] as NotChecked[] }
    : Object.keys(input.config.policies)
        .map((name) => driftAnalysis(policySitesIn(input.config, input.head, name), input.config, input.head, input.headSnapshot.dir))
        .reduce((acc, a) => ({ outcomes: [...acc.outcomes, ...a.outcomes], notChecked: [...acc.notChecked, ...a.notChecked] }), { outcomes: [] as DriftOutcome[], notChecked: [] as NotChecked[] });
  const outcomes = analyses.outcomes;
  const nameLen = witnessNameLength(input.findings.filter((f) => f.rule === "DUP-002").map((f) => f.fingerprint));
  for (const o of outcomes) {
    const f = byFp.get(o.finding.fingerprint);
    if (f && o.witness) targets.push({ finding: f, witness: o.witness });
  }
  targets.sort((a, b) => byteCompare(a.finding.fingerprint, b.finding.fingerprint));
  const out: WitnessStageOutput = { findings: [...input.findings], files: [], notChecked: [...analyses.notChecked], ran: false };
  if (targets.length === 0) return sorted(out);
  const nc = (f: Finding, reason: string): void => {
    out.notChecked.push({ site: site(f), reason: `DUP-002 ${f.subject ?? ""}: ${reason}`.replace("  ", " ") });
  };
  if (!input.tests) {
    for (const t of targets) nc(t.finding, "witness skipped (--no-tests)");
    return sorted(out);
  }
  const ws = await Workspace.open(input.headSnapshot, input.cacheRoot);
  try {
    for (const [i, { finding, witness }] of targets.entries()) {
      const path = witnessPath(input.outDir, finding.fingerprint, nameLen);
      reportDetail({ detail: path, current: i + 1, total: targets.length });
      const text = renderWitness(witness, path);
      const r = await runRequirementTests(ws, `witness-${i + 1}`, new Map([[path, text]]), {
        tests: path,
        columns: ["witness"],
        ...(input.timeoutMs !== undefined ? { timeoutMs: input.timeoutMs } : {}),
      });
      if (r.status !== "load-error") out.ran = out.ran || r.status === "ran";
      if (r.status === "error") {
        nc(finding, `witness not run (${r.reason})`);
        continue;
      }
      if (r.status === "load-error") {
        nc(finding, `witness dropped: ${path} failed to load (${r.reason})`);
        continue;
      }
      if (r.results["witness"] === "PASS") {
        nc(finding, `witness dropped: ${path} passed on the copy, so the counterexample was wrong`);
        continue;
      }
      const expected = witness.direction === "same" ? witness.policyValue : !witness.policyValue;
      const fail = r.failures[0];
      if (!fail || fail.actual !== String(witness.copyValue) || fail.expected !== String(expected)) {
        nc(finding, `witness dropped: ${path} failed for another reason (${fail ? `${fail.actual}${fail.expected ? ` vs ${fail.expected}` : ""}` : "no failing test"})`);
        continue;
      }
      const handlerAllows = witness.direction === "same" ? witness.copyValue : !witness.copyValue;
      const confirmed: Evidence = {
        kind: "note",
        message: `confirmed by running ${path}: on ${renderValue(witness.input)} the copy at ${site(finding)} ${handlerAllows ? "lets it through" : "stops it"}, ${witness.policySymbol} ${witness.policyValue ? "allows it" : "rejects it"}`,
      };
      const idx = out.findings.findIndex((f) => f.fingerprint === finding.fingerprint && f.rule === "DUP-002");
      out.findings[idx] = { ...finding, evidence: [...finding.evidence, confirmed] };
      out.files.push({ path, text });
    }
  } finally {
    await ws.close();
  }
  return sorted(out);
}

function sorted(out: WitnessStageOutput): WitnessStageOutput {
  out.notChecked.sort((a, b) => byteCompare(a.site, b.site) || byteCompare(a.reason, b.reason));
  return out;
}

/** Replaces `<repoRoot>/<outDir>/witness/` with the confirmed witnesses (the directory is gone when there are none). */
export async function writeWitnessFiles(repoRoot: string, outDir: string, files: readonly WitnessFile[]): Promise<void> {
  const dir = join(repoRoot, outDir, "witness");
  await rm(dir, { recursive: true, force: true });
  for (const f of files) {
    const abs = join(repoRoot, f.path);
    await mkdir(dirname(abs), { recursive: true });
    await writeFile(abs, f.text, "utf8");
  }
}
