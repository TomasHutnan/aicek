/** Pretty mode: glyphs, colour roles from theme.ts, prose wrapped at a fixed width. */
import { GLYPHS } from "./glyphs.js";
import { charWidth, displayWidth } from "./sanitize.js";
import { makePainter, SEVERITY_TONE, type Span } from "./theme.js";
import type { FindingVM, ProbeVM, RowLabel, ScoreBreakdownVM, TermVM, VerifyViewModel } from "./view-model.js";

export type Line = Span[];

const muted = (text: string): Span => ({ text, tone: "muted" });

/** Greedy word wrap that keeps each word's style and the width of the gaps between words; no gap = glued. */
export function wrapSpans(body: readonly Span[], avail: number): Line[] {
  const atoms: { span: Span; gap: number }[] = [];
  let gap = 0;
  for (const span of body) {
    for (const part of span.text.split(/(\s+)/)) {
      if (part === "") continue;
      if (/^\s+$/.test(part)) gap += part.length;
      else {
        atoms.push({ span: { ...span, text: part }, gap });
        gap = 0;
      }
    }
  }
  const lines: Line[] = [];
  let cur: Line = [];
  let curLen = 0;
  const flush = (): void => {
    lines.push(cur);
    cur = [];
    curLen = 0;
  };
  for (const { span, gap } of atoms) {
    const w = displayWidth(span.text);
    if (w > avail) {
      // A token wider than a whole line: hard-break it by display width.
      if (cur.length > 0) flush();
      let chunk = "";
      let cw = 0;
      for (const ch of span.text) {
        const x = charWidth(ch);
        if (cw + x > avail) {
          lines.push([{ ...span, text: chunk }]);
          chunk = "";
          cw = 0;
        }
        chunk += ch;
        cw += x;
      }
      cur = [{ ...span, text: chunk }];
      curLen = cw;
      continue;
    }
    const sep = cur.length > 0 ? gap : 0;
    if (cur.length > 0 && curLen + sep + w > avail) flush();
    else if (sep > 0) {
      cur.push({ text: " ".repeat(sep) });
      curLen += sep;
    }
    cur.push(span);
    curLen += w;
  }
  if (cur.length > 0 || lines.length === 0) lines.push(cur);
  return lines;
}

/** Gutter + optional label + wrapped body. `last` switches the first gutter glyph to └. */
export function gutterRows(rows: { label?: string | undefined; labelTone?: "ok" | "warn" | "danger" | undefined; spans: Span[] }[], width: number, labelWidth: number): Line[] {
  const out: Line[] = [];
  rows.forEach((r, i) => {
    const isLast = i === rows.length - 1;
    const indent = 2 + (r.label ? labelWidth + 1 : 0);
    const wrapped = wrapSpans(r.spans, Math.max(20, width - indent));
    wrapped.forEach((w, j) => {
      const gutter = muted(j === 0 && isLast ? GLYPHS.end : GLYPHS.bar);
      // The └ closes the block, so continuation lines of the last row keep │ below it only when more follow.
      const g = isLast && j > 0 ? muted(" ") : gutter;
      const lab: Span[] = r.label
        ? [j === 0 ? { text: r.label.padEnd(labelWidth), tone: r.labelTone ?? "muted" } : { text: " ".repeat(labelWidth) }, { text: " " }]
        : [];
      out.push([g, { text: " " }, ...lab, ...w]);
    });
  });
  return out;
}

const GLYPH_BY_SEVERITY = { blocker: GLYPHS.fail, high: GLYPHS.fail, medium: GLYPHS.warn, low: GLYPHS.minor, info: GLYPHS.minor } as const;

/** The first line of a finding: severity, rule, subject, location. Shared with the interactive list. */
export function findingHead(f: FindingVM): Line {
  const tone = SEVERITY_TONE[f.severity];
  const bold = f.severity === "blocker";
  return [
    { text: `${GLYPH_BY_SEVERITY[f.severity]} #${f.n} ${f.severity.toUpperCase()}`, tone, bold },
    { text: "  " },
    { text: f.rule, bold: true },
    ...(f.subject ? [{ text: " " }, { text: f.subject, tone: "code" as const, repo: true }] : []),
    { text: "  " },
    { text: `${f.file}:${f.line}`, tone: "path", repo: true },
    muted(`${f.symbol ? ` (${f.symbol})` : ""} · fp ${f.fp}`),
  ];
}

/** The evidence rows (msg, why, input, proof, cost, fix) behind the gutter. */
export function findingBody(f: FindingVM, width: number): Line[] {
  const rows = f.rows.map((r) => ({
    label: r.label === "msg" ? undefined : r.label,
    ...(r.label === "proof" || r.label === "fix" ? { labelTone: "ok" as const } : {}),
    spans: r.spans,
  }));
  return gutterRows(rows, width, 5);
}

function findingBlock(f: FindingVM, width: number): Line[] {
  return [findingHead(f), ...findingBody(f, width)];
}

export function probeBlock(p: ProbeVM, width: number): Line[] {
  const head: Line = [
    { text: "Probe", bold: true },
    { text: " " },
    { text: p.policy, tone: "code", repo: true },
    muted(" one edit at "),
    { text: p.site, tone: "path", repo: true },
    muted(` · ${p.sitesNeeded} site${p.sitesNeeded === 1 ? "" : "s"} needed${p.approximate ? " (approx.)" : ""}`),
  ];
  const cells: Span[] = [];
  p.outcomes.forEach((o, i) => {
    if (i > 0) cells.push({ text: "   " });
    if (o.outcome === "PASS") cells.push({ text: `${GLYPHS.ok} ${o.column}`, tone: "ok" });
    else if (o.outcome === "FAIL") cells.push({ text: `${GLYPHS.fail} ${o.column}`, tone: "danger", bold: true });
    else cells.push(muted(`- ${o.column}`));
  });
  const rows: { spans: Span[] }[] = [{ spans: cells }];
  for (const f of p.failures) rows.push({ spans: [{ text: f.column, tone: "danger" }, { text: "  " }, ...f.text, { text: "  " }, muted(f.test)] });
  return [head, ...gutterRows(rows, width, 0)];
}

const pad = (n: number): Span => ({ text: " ".repeat(Math.max(0, n)) });

function termRow(t: TermVM, nameW: number, riskW: number): Span[] {
  const spans: Span[] = [{ text: t.name, tone: "code", repo: true }, pad(nameW - displayWidth(t.name) + 2), pad(riskW - t.risk.length), { text: t.risk, bold: true }, muted(" = "), { text: `CRAP ${t.crap}` }];
  if (t.dup === 1) {
    spans.push(muted(" × "), { text: "2" });
    if (t.copies) spans.push(muted(" (copies "), { text: t.copies, tone: "code", repo: true }, muted(")"));
    else spans.push(muted(" (copy)"));
  }
  if (t.dup === 1 || t.sites !== "1") spans.push(muted(" × "), { text: `${t.sites} site${t.sites === "1" ? "" : "s"}` });
  spans.push({ text: "   " }, { text: t.loc, tone: "path", repo: true });
  return spans;
}

/** The "Score" block: header, then one row per scored function (gutter like findings). */
export function scoreBlock(vm: VerifyViewModel, width: number): Line[] {
  const b: ScoreBreakdownVM = vm.scoreBreakdown;
  const head: Line = [{ text: "Score", bold: true }, { text: " " }, { text: vm.score.head, bold: true }];
  if (vm.score.delta !== undefined) head.push({ text: " " }, muted(`(${vm.score.delta} from ${vm.score.base})`));
  head.push({ text: "  " }, muted(b.formula));
  const nameW = Math.max(0, ...b.rows.map((t) => displayWidth(t.name)));
  const riskW = Math.max(0, ...b.rows.map((t) => t.risk.length));
  const rows: { spans: Span[] }[] = b.rows.map((t) => ({ spans: termRow(t, nameW, riskW) }));
  if (b.plain) rows.push({ spans: [muted(`+ ${b.plain.count} functions without copies: ${b.plain.risk}`)] });
  if (b.more > 0) rows.push({ spans: [muted(`+${b.more} more in ${b.reportPath}`)] });
  return rows.length === 0 ? [head] : [head, ...gutterRows(rows, width, 0)];
}

/** Verdict, score, counts (`main`) and where it was measured (`meta`). */
export function headerParts(vm: VerifyViewModel): { main: Line; meta: Line } {
  const line: Line = [
    { text: ` ${vm.verdict} `, tone: vm.verdict === "FAIL" ? "badgeFail" : "badgePass" },
    { text: " " },
    { text: `score ${vm.score.head}`, bold: true },
  ];
  if (vm.score.delta !== undefined) {
    line.push({ text: " " }, { text: `(${vm.score.delta} from ${vm.score.base})`, tone: vm.score.deltaSign > 0 ? "danger" : vm.score.deltaSign < 0 ? "ok" : "muted" });
  }
  const counts = vm.counts.filter((c) => c.n > 0);
  line.push(muted(" · "));
  if (counts.length === 0) line.push({ text: "no findings", tone: "ok" });
  counts.forEach((c, i) => {
    if (i > 0) line.push(muted(" · "));
    line.push({ text: `${c.n} ${c.severity}`, tone: SEVERITY_TONE[c.severity], bold: c.severity === "blocker" });
  });
  if (vm.coverageNotMeasured) line.push(muted(" · "), { text: "coverage not measured", tone: "warn" });
  return { main: line, meta: [muted(`${vm.range} · ${vm.config} · aicek ${vm.version}`)] };
}

function header(vm: VerifyViewModel): Line {
  const { main, meta } = headerParts(vm);
  return [...main, { text: "   " }, ...meta];
}

export function notCheckedBlock(vm: VerifyViewModel, width: number): Line[] {
  return [
    [{ text: `! Not checked (${vm.notChecked.length})`, tone: "warn" }],
    ...gutterRows(vm.notChecked.map((n) => ({ spans: [...n.reason, { text: "  " }, { ...muted(n.site), repo: true }] })), width, 0),
  ];
}

/** score formula, report location and the next commands. */
export function footerLines(vm: VerifyViewModel): Line[] {
  const lines: Line[] = [];
  lines.push([muted(`report  ${vm.report.path}${vm.report.sha ? ` · sha256 ${vm.report.sha}…` : ""} · decision ${vm.report.decision}…`)]);
  if (vm.next.length > 0) {
    const next: Line = [{ text: "next    ", bold: true }];
    vm.next.forEach((n, i) => {
      if (i > 0) next.push({ text: "   " });
      next.push({ text: n.command, tone: "code" }, { text: " " }, muted(n.label));
    });
    lines.push(next);
  }
  return lines;
}

export function renderPrettyLines(vm: VerifyViewModel, width: number): Line[] {
  const lines: Line[] = [header(vm), []];
  for (const f of vm.findings) lines.push(...findingBlock(f, width), []);
  if (vm.omitted) {
    const by = vm.omitted.counts.map((c) => `${c.n} ${c.severity}`).join(", ");
    lines.push([muted(`… +${vm.omitted.count} more (${by}) in ${vm.omitted.reportPath}`)], []);
  }
  for (const p of vm.probes) lines.push(...probeBlock(p, width), []);
  if (vm.notChecked.length > 0) lines.push(...notCheckedBlock(vm, width), []);
  lines.push(...scoreBlock(vm, width), []);
  lines.push(...footerLines(vm));
  return lines;
}

export function renderPretty(vm: VerifyViewModel, opts: { width: number; color: boolean }): string {
  const paint = makePainter(opts.color);
  return renderPrettyLines(vm, opts.width).map((l) => l.map(paint).join("")).join("\n") + "\n";
}
