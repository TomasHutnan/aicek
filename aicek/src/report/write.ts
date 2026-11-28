/**
 * Writes .aicek/report.json (canonical) and .aicek/report.sarif. Everything else renders from the report.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Report } from "../types.js";
import { sha256Hex, writeCanonical } from "./canonical.js";
import { renderMarkdown } from "./markdown.js";
import { toSarif } from "./sarif.js";

export const REPORT_JSON = "report.json";
export const REPORT_SARIF = "report.sarif";
export const REPORT_MD = "report.md";

/** Writes `<dir>/report.json` as canonical JSON + "\n". Returns the report hash (sha256 of the bytes written). */
export function writeReportJson(dir: string, report: Report): string {
  mkdirSync(dir, { recursive: true });
  return writeCanonical(join(dir, REPORT_JSON), report);
}

/** Writes `<dir>/report.sarif` as canonical JSON + "\n". Returns its sha256. */
export function writeReportSarif(dir: string, report: Report): string {
  mkdirSync(dir, { recursive: true });
  return writeCanonical(join(dir, REPORT_SARIF), toSarif(report));
}

/** Writes `<dir>/report.md` (rendered from the report, byte-identical per report). Returns its sha256. */
export function writeReportMarkdown(dir: string, report: Report): string {
  mkdirSync(dir, { recursive: true });
  const text = renderMarkdown(report);
  writeFileSync(join(dir, REPORT_MD), text);
  return sha256Hex(text);
}

export interface WrittenOutputs {
  reportSha: string;            // sha256 of report.json, always written
  sarifSha?: string;
  mdSha?: string;
}

/** report.json always (patch and the terminal read it); report.sarif when `sarif` is in output.formats. */
export function writeOutputs(dir: string, report: Report, formats: readonly string[]): WrittenOutputs {
  const out: WrittenOutputs = { reportSha: writeReportJson(dir, report) };
  if (formats.includes("sarif")) out.sarifSha = writeReportSarif(dir, report);
  if (formats.includes("md")) out.mdSha = writeReportMarkdown(dir, report);
  return out;
}
