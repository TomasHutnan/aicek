/**
 * A small line diff for previews (interactive mode). Pure string work, deterministic: common prefix and suffix
 * are trimmed, the middle is an LCS table (a block replace when it would be huge), hunks carry 3 lines of context.
 */
export interface DiffLine {
  kind: "hunk" | "ctx" | "add" | "del";
  text: string;
}

const CONTEXT = 3;
const MAX_CELLS = 4_000_000;

function splitLines(s: string): string[] {
  const parts = s.split("\n");
  if (parts[parts.length - 1] === "") parts.pop();
  return parts;
}

type Op = { op: " " | "+" | "-"; text: string };

function diffOps(a: string[], b: string[]): Op[] {
  let pre = 0;
  while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre++;
  let suf = 0;
  while (suf < a.length - pre && suf < b.length - pre && a[a.length - 1 - suf] === b[b.length - 1 - suf]) suf++;
  const ma = a.slice(pre, a.length - suf);
  const mb = b.slice(pre, b.length - suf);
  const ops: Op[] = a.slice(0, pre).map((text) => ({ op: " " as const, text }));
  if ((ma.length + 1) * (mb.length + 1) > MAX_CELLS) {
    ops.push(...ma.map((text) => ({ op: "-" as const, text })), ...mb.map((text) => ({ op: "+" as const, text })));
  } else {
    const w = mb.length + 1;
    const t = new Uint32Array((ma.length + 1) * w);
    for (let i = ma.length - 1; i >= 0; i--) {
      for (let j = mb.length - 1; j >= 0; j--) {
        t[i * w + j] = ma[i] === mb[j] ? t[(i + 1) * w + j + 1]! + 1 : Math.max(t[(i + 1) * w + j]!, t[i * w + j + 1]!);
      }
    }
    let i = 0;
    let j = 0;
    while (i < ma.length && j < mb.length) {
      if (ma[i] === mb[j]) { ops.push({ op: " ", text: ma[i]! }); i++; j++; }
      else if (t[(i + 1) * w + j]! >= t[i * w + j + 1]!) ops.push({ op: "-", text: ma[i++]! });
      else ops.push({ op: "+", text: mb[j++]! });
    }
    while (i < ma.length) ops.push({ op: "-", text: ma[i++]! });
    while (j < mb.length) ops.push({ op: "+", text: mb[j++]! });
  }
  ops.push(...a.slice(a.length - suf).map((text) => ({ op: " " as const, text })));
  return ops;
}

/** Hunks of the change from `before` to `after`; empty when they are equal. */
export function lineDiff(before: string, after: string): DiffLine[] {
  const ops = diffOps(splitLines(before), splitLines(after));
  const changed = ops.map((o, i) => (o.op === " " ? -1 : i)).filter((i) => i >= 0);
  if (changed.length === 0) return [];
  // Merge changes whose context windows touch into one hunk.
  const ranges: [number, number][] = [];
  for (const i of changed) {
    const lo = Math.max(0, i - CONTEXT);
    const hi = Math.min(ops.length - 1, i + CONTEXT);
    const last = ranges[ranges.length - 1];
    if (last && lo <= last[1] + 1) last[1] = hi;
    else ranges.push([lo, hi]);
  }
  const out: DiffLine[] = [];
  let oldNo = 1;
  let newNo = 1;
  let at = 0;
  for (const [lo, hi] of ranges) {
    for (; at < lo; at++) {
      if (ops[at]!.op !== "+") oldNo++;
      if (ops[at]!.op !== "-") newNo++;
    }
    const slice = ops.slice(lo, hi + 1);
    const oldLen = slice.filter((o) => o.op !== "+").length;
    const newLen = slice.filter((o) => o.op !== "-").length;
    out.push({ kind: "hunk", text: `@@ -${oldNo},${oldLen} +${newNo},${newLen} @@` });
    for (const o of slice) out.push({ kind: o.op === " " ? "ctx" : o.op === "+" ? "add" : "del", text: o.text });
    for (; at <= hi; at++) {
      if (ops[at]!.op !== "+") oldNo++;
      if (ops[at]!.op !== "-") newNo++;
    }
  }
  return out;
}
