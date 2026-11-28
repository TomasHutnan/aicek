/**
 * Drift analysis (rules.md, DUP-002): how a condition that copies a policy but disagrees with it
 * disagrees, as a concrete assignment of values to the policy parameter's fields.
 *
 * Pure: CondNode + atom text in, a counterexample (and, when every atom is realisable, input values) out.
 * - Atoms of the policy's receiver (`src/orders/types.ts#Order.ready`, `... == null`, `... === "A"`,
 *   `... < 5`) get a model; anything else (calls, locals, other receivers) is opaque and unconstrained.
 * - A truth-table row is feasible when each field has a value of its declared type that makes its atoms
 *   true and false as the row says. Infeasible rows are never counterexamples.
 * - The counterexample is the first feasible row where copy and policy disagree: fewest true atoms,
 *   then the sorted true-atom names compared lexicographically.
 */
import type { CondNode } from "../types.js";
import { byteCompare, sortBytes } from "../util/sort.js";
import { ATOM_CAP, atomsOf, canonicalize, evaluate } from "./conditions.js";

/** What the declared type of a field admits. `members` = a union of literals (string, number or boolean). */
export interface PathType {
  base: "boolean" | "string" | "number" | "object";
  nullable: boolean;
  optional: boolean;
  members?: (string | number | boolean)[];
}

/** Declared type of a field path under the policy parameter; null when unknown. */
export type TypeOf = (path: readonly string[]) => PathType | null;

export type Lit = string | number | boolean;

export type AtomModel =
  | { kind: "bool"; path: string[] }
  | { kind: "nullish"; path: string[]; mode: "loose" | "null" | "undefined" }
  | { kind: "eq"; path: string[]; lit: Lit }
  | { kind: "lt"; path: string[]; lit: number; pathFirst: boolean }
  | { kind: "opaque"; reason: string };

const RECV = String.raw`(?:[\w.@$/-]*\.[cm]?[jt]sx?#)?[A-Za-z_$][\w$]*(?:#\d+)?`;
const PATH = String.raw`(?:\??\.[A-Za-z_$][\w$]*)+`;
const FIELD_ATOM = new RegExp(String.raw`^(${RECV})(${PATH})(?:\s*(===|==|<)\s*(.+))?$`);
const NUM_FIRST = new RegExp(String.raw`^(-?\d+(?:\.\d+)?(?:e[+-]?\d+)?)\s*<\s*(${RECV})(${PATH})$`);

const splitPath = (p: string): string[] => p.split(/\??\./).filter((s) => s.length > 0);

/** Property names that must never become keys of a generated object. */
const RESERVED = new Set(["__proto__", "constructor", "prototype"]);

/** The receiver (`src/orders/types.ts#Order`) an atom reads a field from, or null. */
export function receiverOf(atom: string): string | null {
  const f = FIELD_ATOM.exec(atom);
  if (f) return f[1]!;
  return NUM_FIRST.exec(atom)?.[2] ?? null;
}

function literal(text: string): Lit | undefined {
  if (text === "true") return true;
  if (text === "false") return false;
  if (/^-?\d+(\.\d+)?(e[+-]?\d+)?$/.test(text)) return Number(text);
  if (text.startsWith('"')) {
    try {
      const v: unknown = JSON.parse(text);
      return typeof v === "string" ? v : undefined;
    } catch {
      return undefined;
    }
  }
  return undefined;
}

/** Reads one canonical atom as a condition on a field of `receiver`; everything else is opaque. */
export function parseAtom(atom: string, receiver: string | null): AtomModel {
  const opaque = (why: string): AtomModel => ({ kind: "opaque", reason: why });
  const shown = atom.replace(/[\w.@$/-]*\.[cm]?[jt]sx?#/g, "");
  const nf = NUM_FIRST.exec(atom);
  if (nf && !FIELD_ATOM.test(atom)) {
    if (receiver === null || nf[2] !== receiver) return opaque(`\`${shown}\` reads another receiver`);
    const path = splitPath(nf[3]!);
    if (path.some((seg) => RESERVED.has(seg))) return opaque(`\`${shown}\` reads a reserved property name`);
    return { kind: "lt", path, lit: Number(nf[1]), pathFirst: false };
  }
  const m = FIELD_ATOM.exec(atom);
  if (!m) return opaque(`\`${shown}\` is a call, a local or a computed value`);
  if (receiver === null || m[1] !== receiver) return opaque(`\`${shown}\` reads another receiver or a local`);
  const path = splitPath(m[2]!);
  if (path.some((seg) => RESERVED.has(seg))) return opaque(`\`${shown}\` reads a reserved property name`);
  const op = m[3];
  const rhs = m[4];
  if (op === undefined) return { kind: "bool", path };
  if (op === "<") {
    const n = literal(rhs!);
    return typeof n === "number" ? { kind: "lt", path, lit: n, pathFirst: true } : opaque(`\`${shown}\` compares two values`);
  }
  if (rhs === "null") return { kind: "nullish", path, mode: op === "==" ? "loose" : "null" };
  if (rhs === "undefined") return { kind: "nullish", path, mode: op === "==" ? "loose" : "undefined" };
  const lit = literal(rhs!);
  if (lit === undefined) return opaque(`\`${shown}\` compares two values`);
  return { kind: "eq", path, lit };
}

function holds(m: AtomModel, v: unknown): boolean {
  switch (m.kind) {
    case "bool":
      return Boolean(v);
    case "nullish":
      return m.mode === "loose" ? v == null : m.mode === "null" ? v === null : v === undefined;
    case "eq":
      return v === m.lit;
    case "lt":
      return typeof v === "number" && (m.pathFirst ? v < m.lit : m.lit < v);
    case "opaque":
      return false;
  }
}

const PLACEHOLDER_STRING = "witness";

function uniq<T>(xs: readonly T[]): T[] {
  const out: T[] = [];
  for (const x of xs) if (!out.some((y) => Object.is(y, x))) out.push(x);
  return out;
}

/**
 * Values to try for one field, best first. Typed: only values the declared type admits (placeholders
 * per type: string "witness", number 1, boolean true, object {}). Untyped (type null): a generic pool.
 */
export function candidatesFor(models: readonly AtomModel[], type: PathType | null): unknown[] {
  const lits = models.flatMap((m) => (m.kind === "eq" ? [m.lit] : []));
  const nums = [...new Set([...lits.filter((l): l is number => typeof l === "number"), ...models.flatMap((m) => (m.kind === "lt" ? [m.lit] : []))])].sort((a, b) => a - b);
  const strs = lits.filter((l): l is string => typeof l === "string");
  const numberPool = (): number[] => [
    ...nums.flatMap((n) => [n - 1, n, n + 1]),
    ...nums.slice(1).map((n, i) => (nums[i]! + n) / 2),
    1,
    0,
  ];
  const stringPool = (): string[] => {
    let other = PLACEHOLDER_STRING;
    for (let i = 2; strs.includes(other); i++) other = `${PLACEHOLDER_STRING}${i}`;
    return [...strs, other, ""];
  };
  if (type === null) {
    return uniq([...lits, true, false, ...stringPool(), ...numberPool(), null, undefined]);
  }
  const tail: unknown[] = [...(type.nullable ? [null] : []), ...(type.optional ? [undefined] : [])];
  if (type.members) return uniq([...type.members, ...tail]);
  switch (type.base) {
    case "boolean":
      return uniq([true, false, ...tail]);
    case "string":
      return uniq([...stringPool(), ...tail]);
    case "number":
      return uniq([...numberPool(), ...tail]);
    case "object":
      return uniq([{}, ...tail]);
  }
}

const pathKey = (p: readonly string[]): string => p.join(".");

export interface Assignment {
  path: string[];
  value: unknown;
}

/**
 * Values for the fields a row mentions, or null when the row is infeasible (some field has no value
 * that makes its atoms true and false as the row says). Opaque atoms don't constrain anything.
 */
export function assignRow(row: ReadonlyMap<string, boolean>, models: ReadonlyMap<string, AtomModel>, typeOf: TypeOf | undefined): Assignment[] | null {
  const byPath = new Map<string, { path: string[]; atoms: { model: AtomModel; value: boolean }[] }>();
  for (const [atom, value] of row) {
    const model = models.get(atom);
    if (!model || model.kind === "opaque") continue;
    const k = pathKey(model.path);
    const g = byPath.get(k) ?? { path: model.path, atoms: [] };
    g.atoms.push({ model, value });
    byPath.set(k, g);
  }
  const out: Assignment[] = [];
  const keys = [...byPath.keys()];
  for (const k of sortBytes(keys)) {
    const g = byPath.get(k)!;
    // A field that is also the prefix of another read path (`a` and `a.b`) must be a non-null object:
    // its own atoms are checked against `{}`, and the nested path carries the values.
    const container = keys.some((o) => o !== k && byPath.get(o)!.path.length > g.path.length && g.path.every((seg, i) => byPath.get(o)!.path[i] === seg));
    if (container) {
      if (!g.atoms.every((a) => holds(a.model, {}) === a.value)) return null;
      continue;
    }
    const type = typeOf ? typeOf(g.path) : null;
    const pool = candidatesFor(g.atoms.map((a) => a.model), type);
    const i = pool.findIndex((v) => g.atoms.every((a) => holds(a.model, v) === a.value));
    if (i < 0) return null;
    out.push({ path: g.path, value: pool[i] });
  }
  return out;
}

export type DriftDirection = "same" | "negated";

export interface Drift {
  direction: DriftDirection;
  /** The counterexample row: every atom of both conditions, sorted by atom. */
  row: [string, boolean][];
  /** Value of the copy's condition on the row. */
  copyValue: boolean;
  /** Value of the policy body on the row. */
  policyValue: boolean;
  /** Field values for the row; null when it can't be turned into an input (see `unrealisable`). */
  assignment: Assignment[] | null;
  unrealisable?: string;
}

/** `unestablished`: a disagreement exists, but the declared types can't tell whether a row is feasible. */
export type DriftResult = { status: "none" } | { status: "too-many-atoms" } | { status: "unestablished"; reason: string } | ({ status: "drift" } & Drift);

export interface DriftOptions {
  /** Receiver the policy reads (`src/orders/types.ts#Order`); null when it reads several or none. */
  receiver: string | null;
  typeOf?: TypeOf;
}

function popcount(n: number): number {
  let c = 0;
  for (let x = n; x > 0; x >>= 1) c += x & 1;
  return c;
}

/**
 * Compares a candidate copy with a policy body. `none` when the copy is equivalent to the policy or
 * its negation, or when every disagreement is infeasible.
 */
export function analyseDrift(copy: CondNode, policy: CondNode, options: DriftOptions): DriftResult {
  const c = canonicalize(copy);
  const p = canonicalize(policy);
  const atoms = sortBytes([...new Set([...atomsOf(c), ...atomsOf(p)])]);
  if (atoms.length > ATOM_CAP) return { status: "too-many-atoms" };
  const models = new Map(atoms.map((a) => [a, parseAtom(a, options.receiver)] as const));
  const rowOf = (mask: number): Map<string, boolean> => new Map(atoms.map((a, i) => [a, ((mask >> i) & 1) === 1] as const));

  interface R { mask: number; row: Map<string, boolean>; copy: boolean; policy: boolean; assignment: Assignment[] | null }
  const rows: R[] = [];
  for (let mask = 0; mask < 1 << atoms.length; mask++) {
    const row = rowOf(mask);
    const assignment = assignRow(row, models, options.typeOf);
    if (assignment === null) continue;
    rows.push({ mask, row, copy: evaluate(c, row), policy: evaluate(p, row), assignment });
  }
  const sameAgree = rows.filter((r) => r.copy === r.policy).length;
  const negAgree = rows.length - sameAgree;
  const direction: DriftDirection = negAgree > sameAgree ? "negated" : "same";
  // Cheap exact guard: an exact copy in either direction is DUP-001's / CHG-002's, never drift.
  const wrong = rows.filter((r) => (direction === "same" ? r.copy !== r.policy : r.copy === r.policy));
  if (wrong.length === 0) return { status: "none" };
  // Feasibility rests on declared types. Without them (or for a field type we can't enumerate) the
  // counterexample may be an impossible row, so it is not reported.
  const modelled = atoms.map((a) => models.get(a)!).filter((m): m is Exclude<AtomModel, { kind: "opaque" }> => m.kind !== "opaque");
  if (modelled.length > 0) {
    if (!options.typeOf) return { status: "unestablished", reason: "the declared types of the fields are unknown" };
    const bad = modelled.find((m) => options.typeOf!(m.path) === null);
    if (bad) return { status: "unestablished", reason: `the declared type of \`${pathKey(bad.path)}\` is not a plain boolean, string, number or object` };
  }
  const trueNames = (r: R): string[] => atoms.filter((a) => r.row.get(a));
  wrong.sort((a, b) => {
    const ta = trueNames(a);
    const tb = trueNames(b);
    if (ta.length !== tb.length) return ta.length - tb.length;
    for (let i = 0; i < ta.length; i++) {
      const d = byteCompare(ta[i]!, tb[i]!);
      if (d !== 0) return d;
    }
    return a.mask - b.mask;
  });
  const first = wrong[0]!;
  const drift: Drift = {
    direction,
    row: atoms.map((a) => [a, first.row.get(a)!] as [string, boolean]),
    copyValue: first.copy,
    policyValue: first.policy,
    assignment: null,
  };
  const opaque = atoms.map((a) => models.get(a)!).find((m) => m.kind === "opaque");
  if (opaque && opaque.kind === "opaque") {
    drift.unrealisable = opaque.reason;
  } else if (options.receiver === null) {
    drift.unrealisable = "the policy reads no single receiver";
  } else if (!options.typeOf) {
    drift.unrealisable = "the declared types of the fields are unknown";
  } else if (conflicts(first.assignment ?? [])) {
    drift.unrealisable = "a field is read both whole and by a nested path";
  } else {
    drift.assignment = first.assignment;
  }
  return { status: "drift", ...drift };
}

function conflicts(a: readonly Assignment[]): boolean {
  return a.some((x) => a.some((y) => x !== y && x.path.length < y.path.length && x.path.every((s, i) => y.path[i] === s)));
}

/** Nested input object for an assignment (`undefined` values leave the key out); keys sorted. */
export function inputOf(assignment: readonly Assignment[]): Record<string, unknown> {
  const root: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
  for (const { path, value } of [...assignment].sort((a, b) => byteCompare(pathKey(a.path), pathKey(b.path)))) {
    if (value === undefined) continue;
    let cur = root;
    path.slice(0, -1).forEach((seg) => {
      const next = cur[seg];
      if (typeof next === "object" && next !== null) cur = next as Record<string, unknown>;
      else {
        const made: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
        cur[seg] = made;
        cur = made;
      }
    });
    cur[path[path.length - 1]!] = value;
  }
  return root;
}

/** `{hold: true, shippingLabel: null}`: JS-style, keys sorted, for evidence and the witness file. */
export function renderValue(v: unknown): string {
  if (v === undefined) return "undefined";
  if (v === null || typeof v === "number" || typeof v === "boolean") return String(v);
  if (typeof v === "string") return JSON.stringify(v);
  const o = v as Record<string, unknown>;
  const keys = sortBytes(Object.keys(o));
  const key = (k: string): string => (/^[A-Za-z_$][\w$]*$/.test(k) ? k : JSON.stringify(k));
  return keys.length === 0 ? "{}" : `{ ${keys.map((k) => `${key(k)}: ${renderValue(o[k])}`).join(", ")} }`;
}
