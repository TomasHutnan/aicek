/**
 * Terminal rendering of a Report (cli.md#terminal-output-target). Pure: Report + options → string.
 */
import pc from "picocolors";
import type { Evidence, Finding, ProbeResult, Report, Severity } from "../types.js";
import { SEVERITY_ORDER } from "../types.js";

type Colors = ReturnType<typeof pc.createColors>;

export interface TerminalOptions {
  color?: boolean;              // default false; use shouldUseColor() at the call site
  reportSha?: string;           // sha256 of the written report.json
  reportPath?: string;          // default ".aicek/report.json"
  hashChars?: number;           // shown prefix of hashes, default 4
  evidence?: boolean;           // output.terminal.evidence: the `why:` lines, default true
  fix?: boolean;                // output.terminal.fix: `fix:` lines and the `next:` hint, default true
  notChecked?: boolean;         // output.terminal.not_checked: the not-checked list, default true
}

/** Colour only when asked, NO_COLOR is unset/empty and stdout is a TTY. */
export function shouldUseColor(opts: { color?: boolean; env?: Record<string, string | undefined>; isTTY?: boolean }): boolean {
  if (opts.color === false) return false;
  const noColor = opts.env?.["NO_COLOR"];
  if (noColor !== undefined && noColor !== "") return false;
  return opts.isTTY === true;
}

/** Colour choice: a CLI flag beats `output.terminal.color`; `auto` means TTY and no NO_COLOR. */
export function resolveColor(opts: { flag?: boolean | undefined; config: "auto" | "always" | "never"; env?: Record<string, string | undefined>; isTTY?: boolean }): boolean {
  if (opts.flag !== undefined) return opts.flag ? true : false;
  if (opts.config === "always") return true;
  if (opts.config === "never") return false;
  return shouldUseColor({ env: opts.env ?? {}, isTTY: opts.isTTY === true });
}

/** Human names for score formulas (config-format.md: metrics.score.formula). */
const FORMULAS: Record<string, string> = {
  crap_dup_sites: "Σ CRAP(m) × (1 + dup(m)) × sites(m)",
};

const FP_COLUMN = 70;           // findings' "fp" sits at column 72 (two spaces after this)
const PROBE_INDENT = " ".repeat(11);

function fmtNum(n: number): string {
  return Number.isInteger(n) ? String(n) : String(Math.round(n * 100) / 100);
}

function fmtDelta(n: number): string {
  return n >= 0 ? `+${fmtNum(n)}` : fmtNum(n);
}

function short(hash: string, n: number): string {
  return hash.length > n ? `${hash.slice(0, n)}…` : hash;
}

function symbolName(symbol: string): string {
  const i = symbol.indexOf("#");
  return i === -1 ? symbol : symbol.slice(i + 1);
}

function sevColor(c: Colors, s: Severity, text: string): string {
  switch (s) {
    case "blocker":
      return c.bold(c.red(text));
    case "high":
      return c.red(text);
    case "medium":
      return c.yellow(text);
    case "low":
      return c.cyan(text);
    default:
      return c.dim(text);
  }
}

function outcome(c: Colors, o: string | undefined, width = 0): string {
  const raw = (o ?? "-").padEnd(width);
  if (o === "PASS") return c.green(raw);
  if (o === "FAIL") return c.red(raw);
  return raw;
}

function commandLine(r: Report): string {
  switch (r.input.mode) {
    case "diff":
      return `aicek verify ${r.input.base ?? "?"}..${r.input.head}`;
    case "at":
      return `aicek verify at ${r.input.head}`;
    default:
      return "aicek verify";
  }
}

function header(r: Report, c: Colors): string[] {
  const left = commandLine(r);
  const right = `${r.config.path}@${r.config.hash.slice(0, 4)}  ${r.tool.name} ${r.tool.version}`;
  const counts = SEVERITY_ORDER.filter((s) => s !== "info").map((s) => `${r.findings.filter((f) => f.severity === s).length} ${s}`);
  const info = r.findings.filter((f) => f.severity === "info").length;
  if (info > 0) counts.push(`${info} info`);
  const score =
    (r.input.mode === "diff"
      ? `score ${fmtNum(r.score.head)}  (base ${fmtNum(r.score.base)}, ${fmtDelta(r.score.delta)})`
      : `score ${fmtNum(r.score.head)}`) + (r.score.coverage === "not-measured" ? " · coverage not measured" : "");
  const verdict = r.verdict === "PASS" ? c.bold(c.green("PASS")) : c.bold(c.red("FAIL"));
  return [`${left.padEnd(36)}  ${c.dim(right)}`, `${verdict}   ${score}   ${counts.join(" · ")}`];
}

function evidenceText(e: Evidence): string {
  if (!e.loc) return e.message;
  const where = `${e.loc.file}:${e.loc.line}`;
  return e.message.includes(where) ? e.message : `${e.message} (${where})`;
}

function probeFor(r: Report, f: Finding): ProbeResult | undefined {
  return f.subject === undefined ? undefined : r.probes.find((p) => p.policy === f.subject);
}

function sameAsPrevious(f: Finding, prev: Finding | undefined): boolean {
  return (
    prev !== undefined &&
    prev.rule === f.rule &&
    prev.subject === f.subject &&
    prev.severity === f.severity &&
    prev.message === f.message &&
    prev.fix === f.fix
  );
}

function findingLines(r: Report, f: Finding, n: number, prev: Finding | undefined, c: Colors, hn: number, showEvidence: boolean, showFix: boolean): string[] {
  const sev = sevColor(c, f.severity, f.severity.toUpperCase());
  const rule = f.subject ? `${f.rule} ${f.subject}` : f.rule;
  const where = `${f.file}:${f.line}${f.symbol ? ` (${symbolName(f.symbol)})` : ""}`;
  const plain = `#${n} ${f.severity.toUpperCase()}  ${rule}  ${where}`;
  const head = `#${n} ${sev}  ${c.bold(rule)}  ${where}`;
  const fp = c.dim(`fp ${short(f.fingerprint, hn)}`);
  if (sameAsPrevious(f, prev)) return [`${head}   ${c.dim("… same rule")}   ${fp}`];

  const pad = " ".repeat(Math.max(0, FP_COLUMN - plain.length));
  const out = [`${head}${pad}  ${fp}`, `   ${f.message}`];
  const probe = probeFor(r, f);
  // The probe row is printed once, in `cost:`, when the report carries the probe.
  if (showEvidence) f.evidence.filter((e) => !(probe && e.kind === "probe")).forEach((e, i) => out.push(`   ${i === 0 ? "why:  " : "      "}${evidenceText(e)}`));
  const cost: string[] = [];
  if (f.cost) cost.push(`rule has ${f.cost.sites} edit site${f.cost.sites === 1 ? "" : "s"}`);
  if (probe) cost.push(`probe after 1 edit: ${probe.columns.map((col) => `${col} ${outcome(c, probe.oneEdit[col])}`).join(", ")}`);
  if (cost.length > 0) out.push(`   cost: ${cost.join("; ")}`);
  if (f.fix && showFix) out.push(`   fix:  ${f.fix}`);
  return out;
}

function testLocation(testId: string): string {
  const i = testId.indexOf("#");
  return i === -1 ? testId : testId.slice(0, i);
}

function probeLines(p: ProbeResult, c: Colors): string[] {
  const widths = p.columns.map((col) => Math.max(col.length, 4) + 2);
  const head = p.columns.map((col, i) => col.padEnd(widths[i]!)).join("");
  const row = p.columns.map((col, i) => outcome(c, p.oneEdit[col], widths[i]!)).join("");
  const sites = `${p.sitesNeeded}${p.approximate ? " (approx.)" : ""}`;
  const out = [
    `${c.bold(`Probe ${p.policy}`)} (one edit at ${p.canonicalSite})`,
    `${PROBE_INDENT}${head}sites needed`,
    `${PROBE_INDENT}${row}${sites}`,
  ];
  for (const f of p.failures) {
    out.push(`   ${f.column}  ${f.input} → expected ${f.expected}, got ${f.actual}   ${c.dim(testLocation(f.test))}`);
  }
  return out;
}

function nextHint(r: Report): string | null {
  const first = r.findings[0];
  if (!first) return null;
  const flag = ({ blocker: "-B", high: "-H", medium: "-M", low: "-L", info: "-L" } as const)[first.severity];
  return `next:  ./aicek patch ${flag}      or   ./aicek patch -n1`;
}

/** The full terminal output, ending with a newline. */
export function renderTerminal(report: Report, opts: TerminalOptions = {}): string {
  const c = pc.createColors(opts.color ?? false);
  const hn = opts.hashChars ?? 4;
  const lines: string[] = [...header(report, c), ""];

  if (report.findings.length > 0) {
    report.findings.forEach((f, i) => lines.push(...findingLines(report, f, i + 1, report.findings[i - 1], c, hn, opts.evidence !== false, opts.fix !== false)));
    lines.push("");
  }
  for (const p of report.probes) lines.push(...probeLines(p, c), "");
  if (report.notChecked.length > 0 && opts.notChecked !== false) {
    lines.push(`not checked (${report.notChecked.length}):`);
    for (const nc of report.notChecked) lines.push(`   ${nc.site}  ${c.dim(nc.reason)}`);
    lines.push("");
  }

  const formula = FORMULAS[report.score.formula] ?? report.score.formula;
  lines.push(`score = ${formula}   ${c.dim(`(${report.config.path} → metrics.score)`)}`);
  const next = nextHint(report);
  if (next && opts.fix !== false) lines.push(next);
  const path = opts.reportPath ?? ".aicek/report.json";
  lines.push(`report:   ${path}${opts.reportSha ? `  sha256 ${short(opts.reportSha, hn)}` : ""}`);
  lines.push(`decision: ${short(report.decisionHash, hn)}`);
  return lines.join("\n") + "\n";
}
