/**
 * Markdown rendering of a Report (cli.md#output-files): the PR comment. Pure: Report → string, no clock,
 * no network, no raw HTML from report text (every text goes through escapeMd or a code span/fence).
 */
import type { Evidence, Finding, ProbeResult, Report } from "../types.js";

export const MD_MARKER = "<!-- aicek-report -->";
export const MD_MAX_FINDINGS = 50;       // findings table rows; the rest is "+N more in report.json"
export const MD_MAX_DETAILS = 10;        // blockers with an evidence block
const MAX_LINE = 500;

/** output.markdown; every field optional, defaults reproduce the fixed layout. */
export interface MarkdownOptions {
  maxFindings?: number;
  maxEvidenceBlocks?: number;
  ownerTable?: boolean;
  notChecked?: boolean;
}

/** Markdown-escape text that goes into a table cell or a paragraph; newlines collapse to a space. */
export function escapeMd(text: string): string {
  return text.replace(/\s+/g, " ").trim().replace(/[\\`|<>&*_[\]~#]/g, (ch) => (ch === "<" ? "&lt;" : ch === ">" ? "&gt;" : ch === "&" ? "&amp;" : `\\${ch}`));
}

function clip(text: string): string {
  return text.length > MAX_LINE ? `${text.slice(0, MAX_LINE)}…` : text;
}

/** Inline code span that survives backticks in the text; `|` is escaped so it can sit in a table cell. */
function code(text: string): string {
  const t = text.replace(/\s+/g, " ").trim();
  const runs = t.match(/`+/g) ?? [];
  const n = Math.max(0, ...runs.map((r) => r.length)) + 1;
  const fence = "`".repeat(n);
  const pad = t.startsWith("`") || t.endsWith("`") ? " " : "";
  // GFM splits cells before parsing code spans, and `\\` is itself an escape there: double a backslash
  // that precedes a pipe, so `\|` can't turn the escaped pipe back into a cell separator.
  return `${fence}${pad}${t}${pad}${fence}`.replace(/\\(?=\|)/g, "\\\\").replace(/\|/g, "\\|");
}

/** Fenced block whose fence is longer than any backtick run inside. */
function fenced(lines: string[]): string[] {
  const n = Math.max(2, ...lines.flatMap((l) => (l.match(/`+/g) ?? []).map((r) => r.length))) + 1;
  const fence = "`".repeat(n);
  return [fence, ...lines, fence];
}

function fmtNum(n: number): string {
  return Number.isInteger(n) ? String(n) : String(Math.round(n * 100) / 100);
}

function fmtDelta(n: number): string {
  return n >= 0 ? `+${fmtNum(n)}` : fmtNum(n);
}

const FORMULAS: Record<string, string> = { crap_dup_sites: "Σ CRAP × (1 + copy) × sites" };

export const MD_MAX_TERMS = 10;          // score breakdown rows; the rest is "+N more in report.json"
const MD_PLAIN_COLLAPSE = 5;             // more functions without copies than this → one summary row

function rerunCommand(r: Report): string {
  switch (r.input.mode) {
    case "diff":
      return `aicek verify ${(r.input.base ?? "?").slice(0, 12)}..${r.input.head.slice(0, 12)}`;
    case "at":
      return `aicek verify at ${r.input.head.slice(0, 12)}`;
    default:
      return "aicek verify";
  }
}

function evidenceText(e: Evidence): string {
  if (!e.loc) return e.message;
  const where = `${e.loc.file}:${e.loc.line}`;
  return e.message.includes(where) ? e.message : `${e.message} (${where})`;
}

function outcome(o: string | undefined): string {
  return o === "PASS" ? "✅ PASS" : o === "FAIL" ? "❌ FAIL" : "–";
}

function findingTable(r: Report, max: number): string[] {
  const shown = r.findings.slice(0, max);
  const out = ["| # | Severity | Rule | Location | Message |", "| --: | :-- | :-- | :-- | :-- |"];
  shown.forEach((f, i) => {
    const rule = f.subject ? `${f.rule} ${f.subject}` : f.rule;
    out.push(`| ${i + 1} | ${f.severity} | ${code(rule)} | ${code(`${f.file}:${f.line}`)} | ${escapeMd(f.message)} |`);
  });
  const more = r.findings.length - shown.length;
  if (more > 0) out.push("", `+${more} more in report.json`);
  return out;
}

/** Collapsed score breakdown: one row per scored head function, riskiest first. */
function scoreSection(r: Report): string[] {
  const terms = r.score.terms;
  if (terms.length === 0) return [];
  const noCopy = terms.filter((t) => t.dup === 0 && t.sites === 1);
  const collapse = noCopy.length > MD_PLAIN_COLLAPSE;
  const listed = (collapse ? terms.filter((t) => !(t.dup === 0 && t.sites === 1)) : [...terms]).sort((a, b) => b.risk - a.risk || (a.fn < b.fn ? -1 : a.fn > b.fn ? 1 : 0));
  const shown = listed.slice(0, MD_MAX_TERMS);
  const out = ["<details>", "<summary>Score breakdown</summary>", "", "| Function | Location | CRAP | Copy | Sites | Risk |", "| :-- | :-- | --: | :-- | --: | --: |"];
  for (const t of shown) {
    out.push(`| ${code(t.symbol)} | ${code(`${t.file}:${t.line}`)} | ${t.crap} | ${t.dup === 1 ? (t.copies !== undefined ? code(t.copies) : "yes") : "–"} | ${t.sites} | ${t.risk} |`);
  }
  if (collapse) {
    const sum = Math.round(noCopy.reduce((a, t) => a + t.risk, 0) * 1e4) / 1e4;
    out.push(`| ${noCopy.length} functions without copies | | | – | | ${sum} |`);
  }
  if (listed.length > shown.length) out.push("", `+${listed.length - shown.length} more in report.json`);
  out.push("", "</details>");
  return out;
}

function evidenceBlock(r: Report, f: Finding, n: number): string[] {
  const lines: string[] = [];
  const hasProbe = f.subject !== undefined && r.probes.some((p) => p.policy === f.subject);
  // The probe row is in the owner's table; don't print it twice.
  for (const e of f.evidence.filter((x) => !(hasProbe && x.kind === "probe"))) lines.push(clip(evidenceText(e)).replace(/\s+/g, " "));
  if (f.fix) lines.push(`fix: ${clip(f.fix).replace(/\s+/g, " ")}`);
  if (lines.length === 0) return [];
  const rule = f.subject ? `${f.rule} ${f.subject}` : f.rule;
  return [
    "<details>",
    `<summary>#${n} ${escapeMd(rule)} · ${escapeMd(`${f.file}:${f.line}`)} · evidence</summary>`,
    "",
    ...fenced(lines),
    "",
    "</details>",
  ];
}

function probeSection(p: ProbeResult): string[] {
  const sites = `${p.sitesNeeded}${p.approximate ? " (approx.)" : ""}`;
  const head = ["Policy", ...p.columns.map((c) => escapeMd(c)), "Edit sites"];
  const out = [
    `**Owner's table** · one edit at ${code(p.canonicalSite)}`,
    "",
    `| ${head.join(" | ")} |`,
    `| :-- | ${p.columns.map(() => ":--").join(" | ")} | --: |`,
    `| ${code(p.policy)} | ${p.columns.map((c) => outcome(p.oneEdit[c])).join(" | ")} | ${sites} |`,
  ];
  if (p.failures.length > 0) {
    const lines = p.failures.map((f) => clip(`${f.column}: ${f.input} → expected ${f.expected}, got ${f.actual}   [${f.test.split("#")[0]}]`).replace(/\s+/g, " "));
    out.push("", "<details>", `<summary>${p.failures.length} failing requirement${p.failures.length === 1 ? "" : "s"} after one edit</summary>`, "", ...fenced(lines), "", "</details>");
  }
  return out;
}

/** GitHub rejects comments over 65,536 characters; stay well below and cut at a line boundary. */
export const MD_MAX_CHARS = 60_000;

function capLength(md: string): string {
  if (md.length <= MD_MAX_CHARS) return md;
  const note = "\n\n_Report truncated; the full report is in `.aicek/report.json`._\n";
  let cut = md.slice(0, MD_MAX_CHARS - note.length);
  cut = cut.slice(0, cut.lastIndexOf("\n"));
  // Close an open fence or <details> so the note renders as text.
  const fences = cut.split("\n").filter((l) => /^`{3,}$/.test(l)).length;
  if (fences % 2 === 1) cut += "\n" + (cut.split("\n").reverse().find((l) => /^`{3,}$/.test(l)) as string);
  const open = (cut.match(/^<details>$/gm) ?? []).length - (cut.match(/^<\/details>$/gm) ?? []).length;
  for (let i = 0; i < open; i++) cut += "\n\n</details>";
  return cut + note;
}

/** The full Markdown report, ending with a newline. */
export function renderMarkdown(r: Report, opts: MarkdownOptions = {}): string {
  return capLength(renderMarkdownUncapped(r, opts));
}

function renderMarkdownUncapped(r: Report, opts: MarkdownOptions): string {
  const maxFindings = opts.maxFindings ?? MD_MAX_FINDINGS;
  const maxBlocks = opts.maxEvidenceBlocks ?? MD_MAX_DETAILS;
  const counts = new Map<string, number>();
  for (const f of r.findings) counts.set(f.severity, (counts.get(f.severity) ?? 0) + 1);
  const countText = ["blocker", "high", "medium", "low", "info"]
    .filter((s) => counts.has(s) || s !== "info")
    .map((s) => `${counts.get(s) ?? 0} ${s}`)
    .join(" · ");
  const score =
    r.input.mode === "diff"
      ? `base ${fmtNum(r.score.base)} → head ${fmtNum(r.score.head)} (${fmtDelta(r.score.delta)})`
      : `${fmtNum(r.score.head)}`;
  const formula = FORMULAS[r.score.formula] ?? r.score.formula;

  const lines: string[] = [
    MD_MARKER,
    `## ${r.verdict === "PASS" ? "✅ PASS" : "❌ FAIL"} · aicek change-risk score ${fmtNum(r.score.head)}`,
    "",
    `**Score** ${score} · formula ${code(formula)} · decision ${code(r.decisionHash.slice(0, 12))}`,
    "",
    `**Findings** ${countText}`,
    "",
  ];

  if (r.findings.length > 0) {
    lines.push(...findingTable(r, maxFindings), "");
    let shown = 0;
    r.findings.forEach((f, i) => {
      if (f.severity !== "blocker" || shown >= maxBlocks) return;
      const block = evidenceBlock(r, f, i + 1);
      if (block.length > 0) {
        lines.push(...block, "");
        shown++;
      }
    });
  } else {
    lines.push("No findings.", "");
  }

  const breakdown = scoreSection(r);
  if (breakdown.length > 0) lines.push(...breakdown, "");

  if (opts.ownerTable !== false) for (const p of r.probes) lines.push(...probeSection(p), "");

  if (opts.notChecked === false) {
    // output.markdown.not_checked: false leaves the section out entirely
  } else if (r.notChecked.length > 0) {
    lines.push(
      "<details>",
      `<summary>Not checked (${r.notChecked.length})</summary>`,
      "",
      ...r.notChecked.map((n) => `- ${code(n.site)}: ${escapeMd(n.reason)}`),
      "",
      "</details>",
      "",
    );
  } else {
    lines.push("Not checked: 0", "");
  }

  lines.push(r.score.coverage === "measured" ? "**Coverage** measured" : "**Coverage** not measured (every function counts as 100 % covered; the change experiment is skipped)", "");
  lines.push("---", `<sub>aicek ${escapeMd(r.tool.version)} · config ${code(`${r.config.path}@${r.config.hash.slice(0, 4)}`)} · rerun: ${code(rerunCommand(r))}</sub>`);
  return lines.join("\n") + "\n";
}
