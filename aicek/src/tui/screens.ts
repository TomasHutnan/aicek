/**
 * Pure screen builders: view model in, styled lines out (no React, no terminal). The Ink components only paint them,
 * so what is on screen is what these functions return and tests can assert it directly.
 */
import { GLYPHS } from "../ui/glyphs.js";
import { sanitize } from "../ui/sanitize.js";
import { LOGO_LINES, LOGO_MIN_COLUMNS, LOGO_MIN_ROWS } from "../ui/logo.js";
import { findingBody, findingHead, footerLines, notCheckedBlock, probeBlock, scoreBlock, wrapSpans, type Line } from "../ui/render-pretty.js";
import type { Span } from "../ui/theme.js";
import type { VerifyViewModel } from "../ui/view-model.js";
import type { DiffLine, Preview, Progress, RuleItem, RulesModel, RulesProgress, StageName } from "./types.js";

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

export const TABS = ["Findings", "Probe", "Not checked", "Score", "Rules"] as const;
export type Tab = (typeof TABS)[number];

const muted = (text: string): Span => ({ text, tone: "muted" });

export function tabCount(vm: VerifyViewModel, tab: Tab, rules?: RulesModel | null): number | undefined {
  if (tab === "Rules") return rules ? rules.items.filter((i) => i.kind === "proposal").length : undefined;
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
    case "Rules": return { lines: [], focus: 0 };   // built by rulesBody (it needs the panel's own state)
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
  { key: "Tab 1-5", label: "Findings / Probe / Not checked / Score / Rules" },
  { key: "R", label: "Rules panel: mine rule proposals (deterministic, no LLM)" },
  { key: "a", label: "Rules: accept the proposal into aicek.yml (asks y/n)" },
  { key: "d", label: "Rules: dismiss with a required reason (Esc cancels)" },
  { key: "D", label: "Rules: draft a rule from prose (LLM, network; needs LLM_API_KEY)" },
  { key: "p", label: "preview the deterministic fix as a diff" },
  { key: "y / n", label: "in a preview: apply and commit it / cancel" },
  { key: "o", label: "open file:line in $VISUAL / $EDITOR" },
  { key: "r", label: "choose another range (base, head, working tree or one commit); also while verify runs" },
  { key: "u", label: "rerun verify on the same range" },
  { key: "c", label: "queue the plain block of the finding, printed after quitting" },
  { key: "?", label: "this help" },
  { key: "q", label: "quit with the verdict's exit code (0 PASS, 1 FAIL)" },
];


// ---------------------------------------------------------------------------
// Live progress
// ---------------------------------------------------------------------------

export interface StageState {
  status: "running" | "done";
  detail?: string;
  current?: number;
  total?: number;
  /** The stage's count once done ("412 files"). */
  summary?: string;
}

/**
 * Collects engine events between UI frames. `apply` is cheap and can be called as often as the engine likes; the
 * app copies `snapshot()` into React state at most every 50 ms (about 20 updates per second), so a fast loop
 * (thousands of files) never costs a repaint per event. Detail text goes through sanitize() on the way in.
 */
export class ProgressBuffer {
  private state: Partial<Record<StageName, StageState>> = {};
  dirty = false;

  apply(p: Progress): void {
    const prev = this.state[p.stage];
    if (p.status === "start") this.state[p.stage] = { status: "running", ...(p.detail !== undefined ? { detail: sanitize(p.detail) } : {}), ...(p.current !== undefined ? { current: p.current } : {}), ...(p.total !== undefined ? { total: p.total } : {}) };
    else if (p.status === "done") this.state[p.stage] = { status: "done", ...(p.detail !== undefined ? { summary: sanitize(p.detail) } : {}), ...(p.total !== undefined ? { total: p.total } : {}) };
    else {
      this.state[p.stage] = { status: "running", ...(p.detail !== undefined ? { detail: sanitize(p.detail) } : prev?.detail !== undefined ? { detail: prev.detail } : {}), ...(p.current !== undefined ? { current: p.current } : {}), ...(p.total !== undefined ? { total: p.total } : {}) };
    }
    this.dirty = true;
  }

  snapshot(): Partial<Record<StageName, StageState>> {
    this.dirty = false;
    return { ...this.state };
  }
}

export const BAR_WIDTH = 12;
/** A thin bar: `━` done, `─` to go. */
export function progressBar(current: number, total: number, width = BAR_WIDTH): string {
  const filled = total > 0 ? Math.max(0, Math.min(width, Math.round((current / total) * width))) : 0;
  return "━".repeat(filled) + "─".repeat(width - filled);
}

/** `text` cut to at most `max` display columns, keeping the end (the file name) and marking the cut with `…`. */
export function truncateStart(text: string, max: number): string {
  const chars = [...text];
  if (chars.length <= max) return text;
  if (max <= 1) return max === 1 ? "…" : "";
  return `…${chars.slice(chars.length - (max - 1)).join("")}`;
}

/** One progress row: spinner, label, bar and i/n when the total is known, then the detail cut to the width. */
export function stageRow(label: string, st: StageState | undefined, frame: string, width: number, labelWidth = 9): Line {
  const mark: Span = st?.status === "done" ? { text: GLYPHS.ok, tone: "ok" } : st ? { text: frame, tone: "code" } : muted(GLYPHS.minor);
  const head: Span[] = [{ text: "  " }, mark, { text: " " }, st ? { text: label.padEnd(labelWidth), bold: st.status === "running" } : muted(label.padEnd(labelWidth))];
  if (!st) return head;
  if (st.status === "done") return [...head, ...(st.summary ? [muted(st.summary)] : [])];
  const known = st.total !== undefined && st.total > 0 && st.current !== undefined;
  const count = known ? `${st.current}/${st.total}` : "";
  const mid: Span[] = known ? [{ text: progressBar(st.current!, st.total!), tone: "accent" }, muted(` ${count} `)] : [];
  const used = 2 + 1 + 1 + labelWidth + (known ? BAR_WIDTH + count.length + 2 : 0);
  const room = Math.max(0, width - used);
  return [...head, ...mid, ...(st.detail && room > 1 ? detailSpans(st.detail, room) : [])];
}

/** `head src/a.ts` or `DUP-002 diff coverage of src/a.ts` gets a dim leading label and a path-styled file; other details (rule ids, commands) a plain tone. */
function detailSpans(detail: string, room: number): Span[] {
  const side = /^(head|base|[A-Z]+-\d+(?: base)?) (.+)$/.exec(detail);
  const prefix = side ? `${side[1]} ` : "";
  const rest = truncateStart(side ? side[2]! : detail, Math.max(1, room - prefix.length));
  const pathLike = /[/.]/.test(rest);
  return [...(prefix ? [muted(prefix)] : []), { text: rest, tone: pathLike ? "path" : "code", repo: true }];
}

export function progressLines(stages: Partial<Record<StageName, StageState>>, frame: string, width: number): Line[] {
  return STAGE_ORDER.map((s) => stageRow(STAGE_LABEL[s], stages[s], frame, width));
}

// ---------------------------------------------------------------------------
// Rules panel
// ---------------------------------------------------------------------------

export interface RulesPanelState {
  model: RulesModel | null;
  mining: boolean;
  /** Label of the running action ("mining", "drafting with the LLM (network)"). */
  label: string;
  progress: RulesProgress | null;
  error?: string;
}

const SECTION: Record<RuleItem["kind"], string> = {
  proposal: "Proposals",
  "near-miss": "Near-misses (mined, but not a proposal; dismiss with a reason)",
  rejected: "Rejected drafts",
  dismissed: "Dismissed (aicek.yml: reconfig.dismissed)",
  stale: "Stale dismissals (no longer found)",
};

export function rulesBody(st: RulesPanelState, selected: number, expanded: ReadonlySet<number>, width: number, frame: string, canDraft: boolean): Body {
  const lines: Line[] = [];
  if (st.mining) {
    lines.push([{ text: "Rules", bold: true }, muted("  mining proposals (deterministic, no LLM)")], []);
    lines.push(stageRow(sanitize(st.label), { status: "running", ...(st.progress?.detail !== undefined ? { detail: sanitize(st.progress.detail) } : {}), ...(st.progress?.current !== undefined ? { current: st.progress.current } : {}), ...(st.progress?.total !== undefined ? { total: st.progress.total } : {}) }, frame, width, 9));
    return { lines, focus: 0 };
  }
  if (!st.model) {
    lines.push([{ text: "Rules", bold: true }, muted("  aicek reconfig: propose rules from your code")], []);
    if (st.error) lines.push([{ text: sanitize(st.error), tone: "danger" }], []);
    lines.push([{ text: "R" , tone: "code" }, { text: " or Enter  mine proposals (reads the working tree, deterministic, no LLM, writes only .aicek/reconfig/)" }]);
    lines.push([{ text: "D", tone: "code" }, { text: "          draft a rule from prose (LLM, network call)" }, ...(canDraft ? [] : [muted("  unavailable: LLM_API_KEY not set")])]);
    return { lines, focus: 0 };
  }
  const items = st.model.items;
  const count = (k: RuleItem["kind"]): number => items.filter((i) => i.kind === k).length;
  lines.push([{ text: "Rules", bold: true }, muted(`  ${count("proposal")} proposals · ${count("near-miss")} near-misses · ${count("dismissed") + count("stale")} dismissed · written to ${sanitize(st.model.outDir)}/`)]);
  if (items.length === 0) {
    lines.push([{ text: "nothing to propose", tone: "ok" }]);
    return { lines, focus: 0 };
  }
  let focus = 0;
  let last: RuleItem["kind"] | null = null;
  items.forEach((it, i) => {
    if (it.kind !== last) {
      lines.push([], [{ text: SECTION[it.kind], bold: true }]);
      last = it.kind;
    }
    const isSel = i === selected;
    if (isSel) focus = lines.length;
    const marker: Span = isSel ? { text: `${GLYPHS.pointer} `, bold: true } : { text: "  " };
    const pct = it.confidence !== undefined ? `${Math.round(it.confidence * 100)}%`.padStart(4) : "";
    const row: Line = [marker, ...(it.id ? [{ text: sanitize(it.id), bold: true, repo: true } as Span] : [muted("draft")]), ...(pct ? [muted(`  ${pct}`)] : []), ...(it.basis ? [muted(`  ${sanitize(it.basis)}`)] : [])];
    lines.push(row);
    const body = wrapSpans([{ text: sanitize(it.summary), repo: true }], Math.max(20, width - 6));
    const shown = expanded.has(i) ? body : body.slice(0, 1);
    for (const l of shown) lines.push([{ text: "    " }, ...l]);
    if (!expanded.has(i)) return;
    if (it.reason) lines.push([{ text: "    " }, muted("reason "), { text: sanitize(it.reason), repo: true }]);
    for (const e of it.evidence) lines.push([{ text: "    " }, { text: sanitize(e.loc), tone: "path", repo: true }, ...(e.note ? [{ text: "  " }, { ...muted(sanitize(e.note)), repo: true } as Span] : [])]);
    if (it.yaml) {
      lines.push([{ text: "    " }, muted("config entry")]);
      for (const y of it.yaml.split("\n").filter((x) => x.trim() !== "").slice(0, 12)) lines.push([{ text: "      " }, { text: sanitize(y), repo: true }]);
    }
  });
  return { lines, focus };
}
