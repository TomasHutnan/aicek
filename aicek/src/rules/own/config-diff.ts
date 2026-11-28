/**
 * Structured diff of two aicek.yml documents for GATE-001: what changed, where it sits at head,
 * and what is checked before vs. after.
 *
 * Positions come from the yaml library's node ranges on the head document (never from text search).
 * A change that no longer exists at head (a removed key or list item) is placed at the nearest
 * surviving parent node at head.
 */
import { isMap, isPair, isScalar, isSeq, LineCounter, parseDocument, type Document, type Node, type Pair } from "yaml";
import { loadConfig } from "../../config/load.js";
import { policySeverity, POLICY_CHECK_CODES, usedByEntries, type AicekConfig, type PolicyConfig } from "../../config/schema.js";
import { byteCompare, sortBytes } from "../../util/sort.js";

/** One raw change between the documents as written. */
export interface ConfigChange {
  op: "added" | "removed" | "changed";
  path: string[];             // key path; for a list item, the list's path
  item?: unknown;             // the added/removed list item (scalar lists only)
  before?: unknown;
  after?: unknown;
  line: number;               // head position (1-based)
  column: number;
  snippet?: string;           // exact source text: base for removals, head otherwise (first line)
  message: string;            // "removed policies.canDispatch.used_by.batch"
}

/** A parsed side: the YAML document with positions, its JSON form and, when valid, the typed config. */
export interface ParsedSide {
  text: string;
  doc: Document.Parsed;
  lc: LineCounter;
  raw: unknown;
  config: AicekConfig | null;
  error?: string;             // why `config` is null
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isScalarValue = (v: unknown): boolean => v === null || ["string", "number", "boolean"].includes(typeof v);

/** Parse one side. Never throws for content problems: `raw` falls back to null, `config` to null. */
export function parseSide(text: string, configPath = "aicek.yml"): ParsedSide {
  const lc = new LineCounter();
  const doc = parseDocument(text, { lineCounter: lc, uniqueKeys: true, prettyErrors: false });
  let raw: unknown = null;
  if (doc.errors.length === 0) {
    try {
      raw = doc.toJS({ maxAliasCount: 0 });
    } catch {
      raw = null;
    }
  }
  let config: AicekConfig | null = null;
  let error: string | undefined;
  try {
    // Validate against the version the file itself requires: a base written for another aicek
    // version still describes what it checked.
    const req = isObject(raw) && typeof raw["requires"] === "string" ? raw["requires"].replace(/^aicek /, "") : undefined;
    config = loadConfig(configPath, { content: text, ...(req ? { toolVersion: req } : {}) }).config;
  } catch (e) {
    error = (e as Error).message;
  }
  return { text, doc, lc, raw, config, ...(error !== undefined ? { error } : {}) };
}

// ---------------------------------------------------------------------------
// Positions
// ---------------------------------------------------------------------------

function pairOf(map: unknown, key: string): Pair<Node, Node | null> | undefined {
  if (!isMap(map)) return undefined;
  for (const it of map.items) if (isPair(it) && isScalar(it.key) && String(it.key.value) === key) return it as Pair<Node, Node | null>;
  return undefined;
}

function itemOf(seq: unknown, value: unknown): Node | undefined {
  if (!isSeq(seq)) return undefined;
  for (const it of seq.items) if (isScalar(it) && it.value === value) return it;
  return undefined;
}

/** The node that marks `path` (the key node for a mapping entry); with `item`, the list item. */
function nodeAt(side: ParsedSide, path: readonly string[], item?: unknown): Node | undefined {
  let container: unknown = side.doc.contents;
  let marker: Node | undefined;
  for (const seg of path) {
    const pair = pairOf(container, seg);
    if (!pair) return undefined;
    marker = isScalar(pair.key) ? pair.key : undefined;
    container = pair.value;
  }
  if (item !== undefined) return itemOf(container, item);
  return marker;
}

function posOf(side: ParsedSide, node: Node | undefined): { line: number; column: number } | undefined {
  if (!node?.range) return undefined;
  const p = side.lc.linePos(node.range[0]);
  return { line: p.line, column: p.col };
}

/** Head position of a change: the node itself, else the nearest surviving ancestor, else 1:1. */
function headPosition(head: ParsedSide, path: readonly string[], item: unknown): { line: number; column: number } {
  if (item !== undefined) {
    const p = posOf(head, nodeAt(head, path, item));
    if (p) return p;
  }
  for (let n = path.length; n > 0; n--) {
    const p = posOf(head, nodeAt(head, path.slice(0, n)));
    if (p) return p;
  }
  return { line: 1, column: 1 };
}

/**
 * Exact source text for a change, first line only: a mapping entry from its key to the end of the
 * line ("batch:  src/batch.ts#batchDispatch"), a list item its own range.
 */
function snippetAt(side: ParsedSide, node: Node | undefined, isItem: boolean): string | undefined {
  if (!node?.range) return undefined;
  const start = node.range[0];
  const eol = side.text.indexOf("\n", start);
  const lineEnd = eol === -1 ? side.text.length : eol;
  const s = side.text.slice(start, isItem ? Math.min(node.range[1], lineEnd) : lineEnd).trimEnd();
  return s === "" ? undefined : s;
}

// ---------------------------------------------------------------------------
// Raw diff
// ---------------------------------------------------------------------------

function render(v: unknown): string {
  if (typeof v === "string") return v;
  if (v === undefined) return "(none)";
  return JSON.stringify(v);
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => deepEqual(x, b[i]));
  if (isObject(a) && isObject(b)) {
    const ka = Object.keys(a);
    return ka.length === Object.keys(b).length && ka.every((k) => k in b && deepEqual(a[k], b[k]));
  }
  return false;
}

type RawChange = Pick<ConfigChange, "op" | "path" | "item" | "before" | "after">;

function rawDiff(a: unknown, b: unknown, path: string[], out: RawChange[]): void {
  if (isObject(a) && isObject(b)) {
    for (const k of Object.keys(a)) {
      if (!(k in b)) out.push({ op: "removed", path: [...path, k], before: a[k] });
      else rawDiff(a[k], b[k], [...path, k], out);
    }
    for (const k of Object.keys(b)) if (!(k in a)) out.push({ op: "added", path: [...path, k], after: b[k] });
    return;
  }
  if (Array.isArray(a) && Array.isArray(b) && a.every(isScalarValue) && b.every(isScalarValue)) {
    // Scalar lists (globs, list-form used_by, formats): a multiset diff, so a reorder is no change.
    const left = [...b];
    for (const x of a) {
      const i = left.findIndex((y) => y === x);
      if (i >= 0) left.splice(i, 1);
      else out.push({ op: "removed", path, item: x });
    }
    for (const y of left) out.push({ op: "added", path, item: y });
    return;
  }
  if (!deepEqual(a, b)) out.push({ op: "changed", path, before: a, after: b });
}

function messageOf(c: RawChange): string {
  const p = c.path.length > 0 ? c.path.join(".") : "config";
  if (c.item !== undefined) return `${c.op} ${p} item ${JSON.stringify(c.item)}`;
  if (c.op === "changed") return `changed ${p}: ${render(c.before)} → ${render(c.after)}`;
  return `${c.op} ${p}`;
}

/** Every raw change between base and head, sorted by head position, then message. */
export function diffConfigs(base: ParsedSide, head: ParsedSide): ConfigChange[] {
  const raws: RawChange[] = [];
  rawDiff(base.raw ?? {}, head.raw ?? {}, [], raws);
  const changes = raws.map((c): ConfigChange => {
    const pos = c.op === "removed" ? headPosition(head, c.path, undefined) : headPosition(head, c.path, c.item);
    const snippet = c.op === "removed" ? snippetAt(base, nodeAt(base, c.path, c.item), c.item !== undefined) : snippetAt(head, nodeAt(head, c.path, c.item), c.item !== undefined);
    return {
      ...c,
      ...pos,
      ...(snippet !== undefined ? { snippet } : {}),
      message: messageOf(c),
    };
  });
  return changes.sort((x, y) => x.line - y.line || x.column - y.column || byteCompare(x.message, y.message));
}

// ---------------------------------------------------------------------------
// What is checked before vs. after
// ---------------------------------------------------------------------------

const list = (xs: readonly string[]): string => (xs.length > 0 ? xs.join(", ") : "none");
const sev = (s: string | false | undefined): string => (s === false ? "off" : (s ?? "none"));

function handlers(p: PolicyConfig | undefined, byRef: boolean): string {
  if (!p) return "none (policy removed)";
  return list(usedByEntries(p).map((e) => (byRef ? e.ref : (e.label ?? e.ref))));
}

/**
 * Notes on what the gate checks before vs. after, from the two validated configs:
 * used_by handlers per policy, policy severities, conventions, builtins toggles and the gate.
 * Empty when either side doesn't validate (the raw changes still describe the edit).
 */
export function checkedNotes(base: AicekConfig | null, head: AicekConfig | null): string[] {
  if (!base || !head) return [];
  const notes: string[] = [];
  const names = sortBytes([...new Set([...Object.keys(base.policies), ...Object.keys(head.policies)])]);
  for (const name of names) {
    const b = base.policies[name];
    const h = head.policies[name];
    let before = handlers(b, false);
    let after = h ? handlers(h, false) : "none (policy removed)";
    if (!b) before = "none (policy added)";
    if (before === after && b && h) {
      before = handlers(b, true);
      after = handlers(h, true);
    }
    if (before !== after) notes.push(`${name} handlers checked: before ${before}; after ${after}`);
    if (b && h) {
      for (const code of POLICY_CHECK_CODES) {
        const sb = policySeverity(b, code);
        const sh = policySeverity(h, code);
        if (sb !== sh) notes.push(`${name} ${code}: before ${sb}; after ${sh}`);
      }
      const tb = b.experiment?.tests;
      const th = h.experiment?.tests;
      if (tb !== th) notes.push(`${name} experiment (CHG-003): before ${tb ?? "not run"}; after ${th ?? "not run"}`);
    }
  }
  const convs = sortBytes([...new Set([...Object.keys(base.conventions), ...Object.keys(head.conventions)])]);
  for (const name of convs) {
    const show = (c: AicekConfig["conventions"][string] | undefined): string => (c ? `${c.severity} (${c.uses} ${c.rule})` : "not checked");
    const b = show(base.conventions[name]);
    const h = show(head.conventions[name]);
    if (b !== h) notes.push(`convention ${name}: before ${b}; after ${h}`);
  }
  const toggles: [string, "test_tampering" | "gate_integrity" | "empty_tests" | "diff_coverage"][] = [
    ["TST-001", "test_tampering"],
    ["TST-006", "empty_tests"],
    ["TST-005", "diff_coverage"],
    ["GATE-001", "gate_integrity"],
  ];
  for (const [code, key] of toggles) {
    if (base.builtins[key] !== head.builtins[key]) notes.push(`${code}: before ${sev(base.builtins[key])}; after ${sev(head.builtins[key])}`);
  }
  if (base.gate.fail_on !== head.gate.fail_on) notes.push(`gate fails on: before ${base.gate.fail_on}; after ${head.gate.fail_on}`);
  if (base.gate.only_new !== head.gate.only_new) notes.push(`gate only_new: before ${base.gate.only_new}; after ${head.gate.only_new}`);
  if (base.metrics.score.max_increase !== head.metrics.score.max_increase) {
    notes.push(`score limit: before ${render(base.metrics.score.max_increase)}; after ${render(head.metrics.score.max_increase)}`);
  }
  if (base.metrics.crap.max !== head.metrics.crap.max || base.metrics.crap.severity !== head.metrics.crap.severity) {
    notes.push(`CHG-005: before max ${base.metrics.crap.max} ${base.metrics.crap.severity}; after max ${head.metrics.crap.max} ${head.metrics.crap.severity}`);
  }
  return notes;
}
