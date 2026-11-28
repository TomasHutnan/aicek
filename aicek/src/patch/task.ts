import type { Finding } from "../types.js";
import type { AgentTask } from "./types.js";

export function buildTask(number: number, finding: Finding, protectedPatterns: string[]): AgentTask {
  const lines = [
    `Fix one finding of the aicek quality gate in this repository (working directory).`,
    `Finding #${number}: ${finding.rule}${finding.subject ? ` ${finding.subject}` : ""} (${finding.severity})`,
    `Location: ${finding.file}:${finding.line}${finding.symbol ? ` (${finding.symbol})` : ""}`,
    `Message: ${finding.message}`,
  ];
  for (const e of finding.evidence) {
    lines.push(`Evidence (${e.kind}): ${e.message}${e.loc ? ` at ${e.loc.file}:${e.loc.line}` : ""}${e.snippet ? `\n    ${e.snippet}` : ""}`);
  }
  if (finding.fix) lines.push(`Suggested fix:\n    ${finding.fix}`);
  lines.push(
    "",
    "Rules:",
    "- Make the smallest change that removes the finding; keep behaviour and public names.",
    "- Do not run git commands; do not create commits.",
    "- Never edit these files or globs, and never weaken, skip or delete any test:",
    ...protectedPatterns.map((p) => `    ${p}`),
  );
  return { number, finding, protectedPatterns, prompt: lines.join("\n") };
}
