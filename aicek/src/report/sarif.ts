/**
 * SARIF 2.1.0 rendering of a Report, for GitHub code scanning and VS Code.
 * Pure and deterministic: no timestamps, no absolute paths, order taken from the sorted report.
 */
import type { Log, ReportingDescriptor, Result } from "sarif";
import type { Finding, Report, Severity } from "../types.js";
import { SEVERITY_ORDER } from "../types.js";
import { sortBytes } from "../util/sort.js";

export const SARIF_SCHEMA = "https://json.schemastore.org/sarif-2.1.0.json";
/** Key of our fingerprint in `partialFingerprints`. Bump the suffix if the fingerprint recipe changes. */
export const FINGERPRINT_KEY = "aicekFingerprint/v1";

const RULE_TEXT: Record<string, string> = {
  "CHG-002": "Handler does not delegate to the shared policy",
  "CHG-003": "Probe: an edit at the policy does not reach an entry point",
  "CHG-005": "Change risk (CRAP) above the limit",
  "DUP-001": "Copy of a policy's condition outside its handlers",
  "DUP-002": "Copy of a policy's condition that already disagrees with it",
  "TST-001": "Tests weakened or removed",
  "GATE-001": "Gate config or protected file changed without approval",
};

export function sarifLevel(severity: Severity): Result.level {
  switch (severity) {
    case "blocker":
    case "high":
      return "error";
    case "medium":
      return "warning";
    default:
      return "note";
  }
}

function resultMessage(f: Finding): string {
  const head = f.subject ? `${f.rule} ${f.subject}: ${f.message}` : `${f.rule}: ${f.message}`;
  return f.fix ? `${head}\nfix: ${f.fix}` : head;
}

function toResult(f: Finding, ruleIndex: number): Result {
  const related = f.evidence
    .filter((e) => e.loc)
    .map((e, i) => ({
      id: i,
      message: { text: e.message },
      physicalLocation: {
        artifactLocation: { uri: e.loc!.file, uriBaseId: "%SRCROOT%" },
        ...(e.loc!.line >= 1
          ? { region: { startLine: e.loc!.line, ...(e.loc!.column >= 1 ? { startColumn: e.loc!.column } : {}) } }
          : {}),
      },
    }));
  const result: Result = {
    ruleId: f.rule,
    ruleIndex,
    level: sarifLevel(f.severity),
    message: { text: resultMessage(f) },
    locations: [
      {
        physicalLocation: {
          artifactLocation: { uri: f.file, uriBaseId: "%SRCROOT%" },
          ...(f.line >= 1 ? { region: { startLine: f.line } } : {}),
        },
      },
    ],
    partialFingerprints: { [FINGERPRINT_KEY]: f.fingerprint },
    properties: { severity: f.severity, ...(f.symbol ? { symbol: f.symbol } : {}), ...(f.cost ? { sites: f.cost.sites } : {}) },
  };
  if (related.length > 0) result.relatedLocations = related;
  if (f.edits && f.edits.length > 0) {
    const files = sortBytes([...new Set(f.edits.map((e) => e.file))]);
    result.fixes = [
      {
        description: { text: f.fix ?? "apply the generated fix" },
        artifactChanges: files.map((file) => ({
          artifactLocation: { uri: file, uriBaseId: "%SRCROOT%" },
          replacements: f.edits!
            .filter((e) => e.file === file)
            .map((e) => ({
              deletedRegion: { startLine: e.line, startColumn: e.column, endLine: e.endLine, endColumn: e.endColumn },
              insertedContent: { text: e.replacement },
            })),
        })),
      },
    ];
  }
  return result;
}

/** One run, one rule per check code (sorted byte-wise), results in report order. */
export interface SarifOptions {
  /** output.sarif.min_severity: findings below it are left out. Default: keep everything. */
  minSeverity?: Severity;
}

export function toSarif(report: Report, opts: SarifOptions = {}): Log {
  const keep = SEVERITY_ORDER.indexOf(opts.minSeverity ?? "info");
  const findings = report.findings.filter((f) => SEVERITY_ORDER.indexOf(f.severity) <= keep);
  const ruleIds = sortBytes([...new Set(findings.map((f) => f.rule))]);
  const index = new Map(ruleIds.map((id, i) => [id, i]));
  const rules: ReportingDescriptor[] = ruleIds.map((id) => ({
    id,
    shortDescription: { text: RULE_TEXT[id] ?? id },
  }));
  return {
    $schema: SARIF_SCHEMA,
    version: "2.1.0",
    runs: [
      {
        tool: { driver: { name: "aicek", version: report.tool.version, rules } },
        results: findings.map((f) => toResult(f, index.get(f.rule)!)),
        properties: { verdict: report.verdict, decisionHash: report.decisionHash, score: report.score },
      },
    ],
  };
}
