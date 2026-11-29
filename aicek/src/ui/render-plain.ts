/** Plain mode: ASCII (aicek's own text), stable prefixes, one logical field per line, never wrapped, no escape codes. */
import { asciify } from "./glyphs.js";
import type { Span } from "./theme.js";
import type { FindingVM, VerifyViewModel } from "./view-model.js";

export function plainText(spans: readonly Span[]): string {
  return spans
    .map((s) => {
      const t = s.repo ? s.text : asciify(s.text);
      return s.tick ? `\`${t}\`` : t;
    })
    .join("");
}

/** One finding as the plain block (header line plus labelled rows, no trailing blank line). */
export function plainFinding(f: FindingVM): string[] {
  const out = [`#${f.n} ${f.severity.toUpperCase()} ${f.rule}${f.subject ? ` ${f.subject}` : ""} ${f.file}:${f.line}${f.symbol ? ` (${f.symbol})` : ""} fp=${f.fp}`];
  for (const r of f.rows) out.push(`  ${r.label}: ${plainText(r.spans)}`);
  return out;
}

export function renderPlain(vm: VerifyViewModel): string {
  const out: string[] = [];
  const head = [vm.verdict, `score=${vm.score.head}`];
  if (vm.score.base !== undefined) head.push(`base=${vm.score.base}`, `delta=${vm.score.delta}`);
  for (const c of vm.counts) head.push(`${c.severity}=${c.n}`);
  head.push(`range=${vm.range}`, `config=${vm.config}`, `version=${vm.version}`);
  if (vm.coverageNotMeasured) head.push("coverage=not-measured");
  out.push(head.join(" "), "");

  for (const f of vm.findings) {
    out.push(...plainFinding(f), "");
  }
  if (vm.omitted) {
    const by = vm.omitted.counts.map((c) => `${c.n} ${c.severity}`).join(", ");
    out.push(`... +${vm.omitted.count} more (${by}) in ${vm.omitted.reportPath}`, "");
  }
  for (const p of vm.probes) {
    const cells = p.outcomes.map((o) => `${o.column}=${o.outcome ?? "-"}`).join(" ");
    out.push(`PROBE ${p.policy} edit=${p.site} sites_needed=${p.sitesNeeded}${p.approximate ? " approx=yes" : ""} ${cells}`);
    for (const f of p.failures) out.push(`  fail: ${f.column}: ${plainText(f.text)} ${f.test}`);
    out.push("");
  }
  if (vm.notChecked.length > 0) {
    out.push(`NOT_CHECKED ${vm.notChecked.length}`);
    for (const n of vm.notChecked) out.push(`  - ${n.site} ${plainText(n.reason)}`);
    out.push("");
  }
  const b = vm.scoreBreakdown;
  out.push(`SCORE ${vm.score.head}${vm.score.base !== undefined ? ` base=${vm.score.base} delta=${vm.score.delta}` : ""} formula=${asciify(b.formulaPlain)}`);
  for (const t of b.rows) out.push(`  term: ${t.name} ${t.loc} crap=${t.crap} dup=${t.dup}${t.copies !== undefined ? ` copies=${t.copies}` : ""} sites=${t.sites} risk=${t.risk}`);
  if (b.plain) out.push(`  terms_without_copies: ${b.plain.count} risk=${b.plain.risk}`);
  if (b.more > 0) out.push(`  ... +${b.more} more terms in ${b.reportPath}`);
  out.push(`REPORT ${vm.report.path}${vm.report.sha ? ` sha256=${vm.report.sha}...` : ""} decision=${vm.report.decision}...`);
  if (vm.next.length > 0) out.push(`NEXT ${vm.next.map((n) => n.command).join(" | ")}`);
  return out.join("\n") + "\n";
}
