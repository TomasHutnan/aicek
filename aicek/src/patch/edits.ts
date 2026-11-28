/**
 * Applying FixEdits (architecture.md#contracts): 1-based line/column from AST positions, end exclusive.
 * Pure string work; no LLM, no filesystem.
 */
import type { FixEdit } from "../types.js";

/** Identity of an edit; identical edits from different findings are applied once. */
export function editKey(e: FixEdit): string {
  return JSON.stringify([e.file, e.line, e.column, e.endLine, e.endColumn, e.replacement]);
}

/** Deduplicated, sorted by (file, line, column, endLine, endColumn, replacement). */
export function dedupeEdits(edits: readonly FixEdit[]): FixEdit[] {
  const seen = new Map<string, FixEdit>();
  for (const e of edits) seen.set(editKey(e), e);
  return [...seen.values()].sort(
    (a, b) => cmp(a.file, b.file) || a.line - b.line || a.column - b.column || a.endLine - b.endLine || a.endColumn - b.endColumn || cmp(a.replacement, b.replacement),
  );
}

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function lineStarts(text: string): number[] {
  const starts = [0];
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) starts.push(i + 1);
  return starts;
}

/** Offset of a 1-based (line, column) position, or null when it lies outside the text. */
function offsetOf(text: string, starts: readonly number[], line: number, column: number): number | null {
  const start = starts[line - 1];
  if (start === undefined || column < 1) return null;
  const off = start + column - 1;
  const lineEnd = starts[line] !== undefined ? (starts[line] as number) : text.length + 1;
  return off < lineEnd && off <= text.length ? off : null;
}

export type ApplyResult = { ok: true; text: string } | { ok: false; reason: string };

/**
 * Apply the edits of ONE file to its original text, bottom-up so positions stay valid. Identical
 * edits are applied once. Edits that overlap, or positions outside the file, fail as a whole:
 * a half-applied fix is worse than none. Two insertions at one point are ordered by replacement text.
 */
export function applyEdits(text: string, edits: readonly FixEdit[]): ApplyResult {
  const starts = lineStarts(text);
  const spans: { start: number; end: number; replacement: string }[] = [];
  for (const e of dedupeEdits(edits)) {
    const start = offsetOf(text, starts, e.line, e.column);
    const end = offsetOf(text, starts, e.endLine, e.endColumn);
    if (start === null || end === null || end < start) return { ok: false, reason: `edit position ${e.file}:${e.line}:${e.column} is outside the file (stale report?)` };
    spans.push({ start, end, replacement: e.replacement });
  }
  for (let i = 1; i < spans.length; i++) {
    const prev = spans[i - 1] as { start: number; end: number };
    const cur = spans[i] as { start: number; end: number };
    if (cur.start < prev.end || (cur.start === prev.start && cur.end !== prev.end && prev.end !== prev.start)) {
      return { ok: false, reason: "edits overlap" };
    }
  }
  let out = text;
  for (let i = spans.length - 1; i >= 0; i--) {
    const s = spans[i] as { start: number; end: number; replacement: string };
    out = out.slice(0, s.start) + s.replacement + out.slice(s.end);
  }
  return { ok: true, text: out };
}
