/**
 * GitHub Actions workflow commands (`::error file=..,line=..::message`) for findings.
 * Repo text is untrusted: every value is escaped per GitHub's rules, so it can't start another command.
 */
import type { Report } from "../types.js";

/** Escape the message part: `%`, CR, LF. */
export function escapeData(s: string): string {
  return s.replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
}

/** Escape a property value: the data rules plus `:` and `,`. */
export function escapeProperty(s: string): string {
  return escapeData(s).replace(/:/g, "%3A").replace(/,/g, "%2C");
}

/** One command per blocker/high (error) and medium (warning) finding, in report order. Lines come from the report. */
export function renderAnnotations(report: Report): string {
  const out: string[] = [];
  for (const f of report.findings) {
    const level = f.severity === "blocker" || f.severity === "high" ? "error" : f.severity === "medium" ? "warning" : null;
    if (!level) continue;
    const title = f.subject ? `${f.rule} ${f.subject}` : f.rule;
    const props = `file=${escapeProperty(f.file)}${f.line >= 1 ? `,line=${f.line}` : ""},title=${escapeProperty(title)}`;
    out.push(`::${level} ${props}::${escapeData(f.message)}`);
  }
  return out.length ? out.join("\n") + "\n" : "";
}
