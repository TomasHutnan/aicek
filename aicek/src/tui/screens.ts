/**
 * Pure screen builders: view model in, styled lines out (no React, no terminal). The Ink components only paint them,
 * so what is on screen is what these functions return and tests can assert it directly.
 */
import { GLYPHS } from "../ui/glyphs.js";
import { sanitize } from "../ui/sanitize.js";
import { LOGO_LINES, LOGO_MIN_COLUMNS, LOGO_MIN_ROWS } from "../ui/logo.js";
import { findingBody, findingHead, footerLines, notCheckedBlock, probeBlock, scoreBlock, type Line } from "../ui/render-pretty.js";
import type { Span } from "../ui/theme.js";
import type { VerifyViewModel } from "../ui/view-model.js";
import type { DiffLine, Preview, StageName } from "./types.js";

/** True when the logo fits: at least 46 columns and 24 rows (the start screen is 23 lines high with it). */
export function logoFits(size: { columns: number; rows: number }): boolean {
  return size.columns >= LOGO_MIN_COLUMNS && size.rows >= LOGO_MIN_ROWS;
}

/**
 * The top of the start / progress screen. Big enough: the logo in the accent tone with the version under it.
 * Otherwise a one-line `aicek` title. The results screen never shows it (it keeps the compact header).
 */
export function startHeader(size: { columns: number; rows: number }, version: string, target: string, secs: number): Line[] {
  const title: Line = [{ text: "aicek", bold: true }, muted(`  checking ${sanitize(target)}`), muted(`  ${secs}s`)];
  if (!logoFits(size)) return [title];
  return [
    ...LOGO_LINES.map((l): Line => [{ text: l, tone: "accent" }]),
    [muted(`aicek ${version} · deterministic quality gate`)],
    [],
    [muted(`checking ${sanitize(target)}  ${secs}s`)],
  ];
}

export const TABS = ["Findings", "Probe", "Not checked", "Score"] as const;
export type Tab = (typeof TABS)[number];

const muted = (text: string): Span => ({ text, tone: "muted" });

export function tabCount(vm: VerifyViewModel, tab: Tab): number | undefined {
  return tab === "Findings" ? vm.findings.length : tab === "Probe" ? vm.probes.length : tab === "Not checked" ? vm.notChecked.length : undefined;
}

export interface Body {
  lines: Line[];
  /** Index of the line to keep in view (the selected finding's row). */
  focus: number;
}

/** One row per finding (pointer on the selected one); an expanded finding shows its evidence block below it. */
export function findingsBody(vm: VerifyViewModel, selected: number, expanded: ReadonlySet<number>, width: number): Body {
  if (vm.findings.length === 0) return { lines: [[{ text: "no findings", tone: "ok" }]], focus: 0 };
  const lines: Line[] = [];
  let focus = 0;
  vm.findings.forEach((f, i) => {
    const isSel = i === selected;
    if (isSel) focus = lines.length;
    const open = expanded.has(i);
    const marker: Span = isSel ? { text: `${GLYPHS.pointer} `, bold: true } : { text: "  " };
    lines.push([marker, ...findingHead(f)]);
    if (open) for (const l of findingBody(f, width - 2)) lines.push([{ text: "  " }, ...l]);
  });
  if (vm.omitted) lines.push([muted(`… +${vm.omitted.count} more in ${vm.omitted.reportPath}`)]);
  return { lines, focus };
}

export function probeBody(vm: VerifyViewModel, width: number): Body {
  if (vm.probes.length === 0) return { lines: [[muted("no change experiment configured or run (aicek.yml: policies.<name>.experiment)")]], focus: 0 };
  const lines: Line[] = [];
  vm.probes.forEach((p, i) => {
    if (i > 0) lines.push([]);
    lines.push(...probeBlock(p, width));
  });
  return { lines, focus: 0 };
}

export function notCheckedBody(vm: VerifyViewModel, width: number): Body {
  if (vm.notChecked.length === 0) return { lines: [[{ text: "nothing declared as not checked", tone: "ok" }]], focus: 0 };
  return { lines: notCheckedBlock(vm, width), focus: 0 };
}

export function scoreBody(vm: VerifyViewModel): Body {
  const s = vm.score;
  const lines: Line[] = [
    [{ text: "score ", tone: "muted" }, { text: s.head, bold: true }, ...(s.delta !== undefined ? [muted(`  base ${s.base}  delta `), { text: s.delta, tone: s.deltaSign > 0 ? ("danger" as const) : s.deltaSign < 0 ? ("ok" as const) : ("muted" as const) }] : [])],
    [muted("counts ")].concat(vm.counts.flatMap((c, i) => [...(i > 0 ? [muted(" · ")] : []), { text: `${c.n} ${c.severity}` }])),
    [],
    ...scoreBlock(vm, 100),   // the per-function breakdown, same rows as `verify`
    [],
    ...footerLines(vm),
  ];
  if (vm.coverageNotMeasured) lines.splice(2, 0, [{ text: "coverage not measured (--no-tests or no metrics.coverage)", tone: "warn" }]);
  return { lines, focus: 0 };
}

export function tabBody(vm: VerifyViewModel, tab: Tab, selected: number, expanded: ReadonlySet<number>, width: number): Body {
  switch (tab) {
    case "Findings": return findingsBody(vm, selected, expanded, width);
    case "Probe": return probeBody(vm, width);
    case "Not checked": return notCheckedBody(vm, width);
    case "Score": return scoreBody(vm);
  }
}

/** The preview screen: title, the reason there is none, or one diff per file. */
export function previewBody(n: number, rule: string, p: Preview, width: number): Body {
  const lines: Line[] = [[{ text: `Preview of the fix for #${n} ${sanitize(rule)}`, bold: true }], []];
  if (p.method === "none" || p.files.length === 0) {
    lines.push([{ text: sanitize(p.reason ?? "nothing to apply"), tone: "warn" }]);
    return { lines, focus: 0 };
  }
  for (const f of p.files) {
    lines.push([{ text: sanitize(f.file), tone: "path", repo: true }]);
    for (const d of f.diff) lines.push(diffLine(d, width));
    lines.push([]);
  }
  return { lines, focus: 0 };
}

function diffLine(d: DiffLine, width: number): Line {
  d = { ...d, text: sanitize(d.text) };   // source lines may carry ESC and other control characters
  const text = d.text.length > width - 2 ? `${d.text.slice(0, Math.max(0, width - 3))}…` : d.text;
  switch (d.kind) {
    case "hunk": return [muted(text)];
    case "add": return [{ text: `+ ${text}`, tone: "ok", repo: true }];
    case "del": return [{ text: `- ${text}`, tone: "danger", repo: true }];
    default: return [{ text: `  ${text}`, repo: true }];
  }
}

/** At most `height` lines of `lines`, scrolled so that `focus` is visible (a little context above it). */
export function windowLines(lines: readonly Line[], height: number, focus: number): { shown: Line[]; first: number } {
  if (height <= 0) return { shown: [], first: 0 };
  if (lines.length <= height) return { shown: [...lines], first: 0 };
  const first = Math.max(0, Math.min(focus - 1, lines.length - height));
  return { shown: lines.slice(first, first + height), first };
}

export const STAGE_LABEL: Record<StageName, string> = {
  snapshot: "snapshot",
  coverage: "coverage",
  facts: "facts",
  rules: "rules",
  probe: "probe",
  witness: "witness",
  score: "score",
  write: "report",
};
export const STAGE_ORDER: readonly StageName[] = ["snapshot", "coverage", "facts", "rules", "probe", "witness", "score", "write"];

export interface KeyHint {
  key: string;
  label: string;
}
export const HELP: readonly KeyHint[] = [
  { key: "↑/↓ j/k", label: "move between findings" },
  { key: "Enter →", label: "expand the evidence of the selected finding" },
  { key: "←", label: "collapse it" },
  { key: "Tab 1-4", label: "Findings / Probe / Not checked / Score" },
  { key: "p", label: "preview the deterministic fix as a diff" },
  { key: "y / n", label: "in a preview: apply and commit it / cancel" },
  { key: "o", label: "open file:line in $VISUAL / $EDITOR" },
  { key: "r", label: "rerun verify" },
  { key: "c", label: "queue the plain block of the finding, printed after quitting" },
  { key: "?", label: "this help" },
  { key: "q", label: "quit with the verdict's exit code (0 PASS, 1 FAIL)" },
];
