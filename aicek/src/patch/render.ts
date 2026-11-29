/**
 * Terminal output of `aicek patch`: the plain lines (stable prefixes, ASCII, streamed as the run goes) and the pretty
 * view (header with counts, one block per finding, the rerun verdict, `next`). Both come from the same PatchEntry list.
 */
import { GLYPHS } from "../ui/glyphs.js";
import { muted, nextLine, paintLines, repo, verdictBadge, path as pathSpan, type Line, type Term } from "../ui/doc.js";
import type { Span, Tone } from "../ui/theme.js";
import { wrapSpans } from "../ui/render-pretty.js";
import { sanitize } from "../ui/sanitize.js";
import type { PatchEntry, PatchView } from "./types.js";

const label = (e: PatchEntry): string => sanitize(`#${e.n} ${e.rule} ${e.file}:${e.line}`) + ` (fp ${e.fp})`;
const why = (e: PatchEntry): string => sanitize(e.plainReason ?? e.reason ?? "");

/** The plain-mode text of one finding (with its trailing newline); "" when it prints nothing. Stable: demo and LLM readers match on the prefixes. */
export function plainEntry(e: PatchEntry): string {
  switch (e.action) {
    case "fixed": return `fixed   ${label(e)}  ${(e.commit ?? "").slice(0, 7)} (${e.method ?? "edits"})\n`;
    case "skip": return `skip    ${label(e)}: ${why(e)}\n`;
    case "reject": return `reject  ${label(e)}: ${why(e)}\n`;
    case "edits": return `edits   ${label(e)}\n${(e.edits ?? []).map((x) => `   ${sanitize(x.file)}:${x.line}:${x.column}-${x.endLine}:${x.endColumn} -> ${sanitize(JSON.stringify(x.replacement))}\n`).join("")}`;
    case "task": return `task    ${label(e)} -> ${sanitize(e.agent ?? "")}\n${(e.prompt ?? "").split("\n").map((l) => `   | ${sanitize(l)}`).join("\n")}\n`;
  }
}

export function plainRerun(r: { verdict: string; score: number; remaining: number }): string {
  return `verify  ${r.verdict}  score ${r.score}  ${r.remaining} selected finding(s) remain\n`;
}

/** One status-line sentence for the interactive mode, straight from the structured view (no parsing of printed text). */
export function patchSummary(v: PatchView): string {
  if (v.nothingSelected) return "no findings selected";
  const parts: string[] = [];
  for (const e of v.entries) {
    const at = sanitize(`#${e.n} ${e.rule} ${e.file}:${e.line}`);
    if (e.action === "fixed") parts.push(`fixed ${at}${e.commit ? ` (${e.commit.slice(0, 7)})` : ""}`);
    else if (e.action === "skip" || e.action === "reject") parts.push(`${e.action} ${at}: ${why(e)}`);
  }
  const last = v.reruns[v.reruns.length - 1];
  if (last) parts.push(`verify ${last.verdict} score ${last.score}, ${last.remaining} remaining`);
  return parts.join("; ") || "nothing changed";
}

/** The whole plain output of a run (what the streamed lines add up to). */
export function plainPatch(v: PatchView): string {
  if (v.nothingSelected) return "aicek patch: no findings selected\n";
  let out = "";
  const iters = [...new Set([...v.entries.map((e) => e.iter), ...v.reruns.map((r) => r.iter)])].sort((a, b) => a - b);
  for (const i of iters) {
    for (const e of v.entries.filter((x) => x.iter === i)) out += e.quiet ? "" : plainEntry(e);
    const r = v.reruns.find((x) => x.iter === i);
    if (r) out += plainRerun(r);
  }
  if (v.dryRun) out += "dry run: nothing changed\n";
  return out;
}

const HEAD: Record<PatchEntry["action"], { glyph: string; tone: Tone }> = {
  fixed: { glyph: GLYPHS.ok, tone: "ok" },
  skip: { glyph: GLYPHS.warn, tone: "warn" },
  reject: { glyph: GLYPHS.fail, tone: "danger" },
  edits: { glyph: GLYPHS.pointer, tone: "code" },
  task: { glyph: GLYPHS.pointer, tone: "code" },
};

function entryHead(e: PatchEntry): Line {
  const h = HEAD[e.action];
  return [
    { text: `${h.glyph} #${e.n}`, tone: h.tone, bold: e.action === "reject" },
    { text: " " },
    { text: e.rule, bold: true },
    { text: " " },
    pathSpan(`${e.file}:${e.line}`),
    muted(`${e.symbol ? ` (${sanitize(e.symbol)})` : ""} · fp ${e.fp}`),
  ];
}

const trunc = (s: string, n: number): string => (s.length > n ? `${s.slice(0, Math.max(0, n - 1))}…` : s);

/** Body lines of one finding, without gutters; diff lines are never re-wrapped (indentation matters). */
function entryRows(e: PatchEntry, width: number): Line[] {
  const rows: Line[] = [];
  const lab = (text: string, tone: Tone): Span => ({ text: text.padEnd(8) + " ", tone });
  const wrapped = (l: Span, body: Span[]): void => {
    const w = wrapSpans(body, Math.max(20, width - 2 - 9));
    w.forEach((line, i) => rows.push([i === 0 ? l : { text: " ".repeat(9) }, ...line]));
  };
  switch (e.action) {
    case "fixed":
      wrapped(lab("commit", "muted"), [{ text: (e.commit ?? "").slice(0, 7), tone: "code" }, { text: " " }, { ...muted(sanitize(e.message ?? "")), repo: true }]);
      break;
    case "skip":
      wrapped(lab("skipped", "warn"), [{ text: sanitize(e.reason ?? "") }]);
      break;
    case "reject":
      wrapped(lab("rejected", "danger"), [{ text: sanitize(e.reason ?? "") }]);
      break;
    case "edits":
      if (e.diff && e.diff.length > 0) {
        for (const f of e.diff) {
          rows.push([lab("diff", "muted"), pathSpan(f.file)]);
          for (const d of f.diff) {
            const text = trunc(sanitize(d.text), width - 4);
            rows.push(d.kind === "hunk" ? [muted(text)] : d.kind === "add" ? [{ text: `+ ${text}`, tone: "ok", repo: true }] : d.kind === "del" ? [{ text: `- ${text}`, tone: "danger", repo: true }] : [{ text: `  ${text}`, repo: true }]);
          }
        }
      } else {
        for (const x of e.edits ?? []) rows.push([lab("edit", "muted"), pathSpan(`${x.file}:${x.line}`), muted(` col ${x.column}-${x.endColumn}  → `), repo(sanitize(JSON.stringify(x.replacement)), "code")]);
      }
      break;
    case "task":
      wrapped(lab("agent", "muted"), [{ text: sanitize(e.agent ?? ""), tone: "code" }, muted(" would get this prompt")]);
      for (const l of (e.prompt ?? "").split("\n")) rows.push([muted(trunc(sanitize(l), width - 4))]);
      break;
  }
  return rows;
}

/** `│` before every body line but the last, which gets `└`. */
function guttered(rows: readonly Line[]): Line[] {
  return rows.map((r, i) => [muted(i === rows.length - 1 ? GLYPHS.end : GLYPHS.bar), { text: " " }, ...r]);
}

export interface PatchRenderOptions {
  /** The command that runs a dry run for real. */
  applyCommand?: string;
  /** Where patch-log.json was written (repo-relative). */
  logPath?: string;
}

export function renderPatchPretty(v: PatchView, width: number, o: PatchRenderOptions = {}): Line[] {
  const count = (a: PatchEntry["action"][]): number => v.entries.filter((e) => a.includes(e.action)).length;
  const fixed = count(["fixed"]);
  const skipped = count(["skip"]);
  const rejected = count(["reject"]);
  const lines: Line[] = [];

  const head: Line = [];
  if (v.nothingSelected) {
    head.push(verdictBadge(v.verdict), { text: " " }, { text: "no findings selected", tone: "muted" });
  } else if (v.dryRun) {
    const would = count(["edits", "task"]);
    head.push({ text: " DRY RUN ", tone: "accent" }, { text: " " }, { text: `${would} would be fixed`, tone: would > 0 ? "ok" : "muted" }, muted(" · "), { text: `${skipped} skipped`, tone: skipped > 0 ? "warn" : "muted" }, muted(" · nothing changed"));
  } else {
    const delta = v.scoreAfter - v.scoreBefore;
    head.push(verdictBadge(v.verdict), { text: " " }, { text: `score ${v.scoreAfter}`, bold: true });
    head.push({ text: " " }, { text: `(${delta > 0 ? "+" : ""}${delta} from ${v.scoreBefore})`, tone: delta > 0 ? "danger" : delta < 0 ? "ok" : "muted" });
    head.push(muted(" · "), { text: `${fixed} applied`, tone: fixed > 0 ? "ok" : "muted" }, muted(" · "), { text: `${skipped} skipped`, tone: skipped > 0 ? "warn" : "muted" }, muted(" · "), { text: `${rejected} rejected`, tone: rejected > 0 ? "danger" : "muted" });
  }
  lines.push(head, []);

  for (const e of v.entries) lines.push(entryHead(e), ...guttered(entryRows(e, width)), []);

  for (const r of v.reruns) {
    lines.push([muted("rerun   "), { text: r.verdict, tone: r.verdict === "PASS" ? "ok" : "danger", bold: true }, { text: `  score ${r.score}` }, muted(` · ${r.remaining} of ${r.selected} selected finding${r.selected === 1 ? "" : "s"} remain`)]);
  }
  if (o.logPath && !v.dryRun && !v.nothingSelected) lines.push([muted(`log     ${o.logPath}`)]);

  const next: { command: string; label: string }[] = [];
  if (v.dryRun && o.applyCommand) next.push({ command: o.applyCommand, label: "apply these fixes" });
  else if (!v.dryRun && fixed > 0) next.push({ command: `git log -p -n${fixed}`, label: `review the ${fixed === 1 ? "commit" : "commits"}` });
  if (!v.dryRun && !v.nothingSelected && v.verdict === "FAIL") next.push({ command: "aicek verify", label: "see what is left" });
  if (v.nothingSelected && v.verdict === "FAIL") next.push({ command: "aicek verify", label: "refresh the report" });
  if (next.length > 0) lines.push(nextLine(next));
  while (lines.length > 0 && lines[lines.length - 1]!.length === 0) lines.pop();
  return lines;
}

export function renderPatch(v: PatchView, t: Term, o: PatchRenderOptions = {}): string {
  return t.mode === "pretty" ? paintLines(renderPatchPretty(v, t.width, o), t.color) : plainPatch(v);
}

