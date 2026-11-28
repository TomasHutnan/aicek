import { SEVERITY_ORDER, type Finding, type Severity } from "../types.js";

/** Byte-wise (UTF-8) comparison. Never use localeCompare for anything that reaches the report. */
export function byteCompare(a: string, b: string): number {
  return Buffer.compare(Buffer.from(a, "utf8"), Buffer.from(b, "utf8"));
}

/** A sorted copy, byte-wise. */
export function sortBytes(items: readonly string[]): string[] {
  return [...items].sort(byteCompare);
}

/** A sorted copy by a string key, byte-wise; stable for equal keys. */
export function sortByKey<T>(items: readonly T[], key: (item: T) => string): T[] {
  return [...items].sort((a, b) => byteCompare(key(a), key(b)));
}

export function severityRank(s: Severity): number {
  return SEVERITY_ORDER.indexOf(s);
}

/** Finding order: severity → file → line → rule, then fingerprint as a final tie-breaker. */
export function compareFindings(a: Finding, b: Finding): number {
  return (
    severityRank(a.severity) - severityRank(b.severity) ||
    byteCompare(a.file, b.file) ||
    a.line - b.line ||
    byteCompare(a.rule, b.rule) ||
    byteCompare(a.fingerprint, b.fingerprint)
  );
}
