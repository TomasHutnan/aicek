/**
 * Deterministic mining (reconfig.md#1-mining-deterministic-no-llm): facts in, proposals out. No LLM, network or clock;
 * the same facts and config give the same list in the same order.
 *
 * - policies: groups of >= 2 equivalent (or negated-equivalent) conditions in different functions; one of them
 *   must be the sole return of a small exported function, which becomes the policy.
 * - layers: directory A never imports directory B (0 imports over >= LAYER_MIN_FILES files) while B imports A.
 * - naming: >= NAMING_MIN_SUPPORT exported functions of a directory share a last name token (>= 90 %); classes of a
 *   directory (>= NAMING_CLASS_MIN_SUPPORT) all share one (100 %). Classes are read from the source files, not from facts.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import picomatch from "picomatch";
import { stringify } from "yaml";
import { ts } from "ts-morph";
import type { AicekConfig } from "../config/schema.js";
import { ATOM_CAP, atomsOf, canonicalize, equivalent, evaluate, negate } from "../facts/index.js";
import type { CondNode } from "../types.js";
import { canonicalJson, sha256Hex } from "../report/canonical.js";
import type { ConditionFact, Facts, FunctionFact } from "../types.js";
import { byteCompare } from "../util/sort.js";
import { EVIDENCE_CAP, type EvidenceItem, type NotProposed, type Proposal } from "./types.js";

export const POLICY_MAX_LINES = 15;
export const LAYER_MIN_FILES = 3;
export const LAYER_MIN_REVERSE_FILES = 2;
export const LAYER_MAX = 10;
/** One rule lists up to this many targets in its name (layer-utils-no-client-jsx-router); more become `-<n>-modules`. */
export const LAYER_NAME_TARGETS = 3;
/**
 * A family is a directory with >= 3 subdirectories (src/middleware/<name>/, src/adapter/<runtime>/): fewer is a pair,
 * not a pattern (same floor as LAYER_MIN_FILES).
 */
export const FAMILY_MIN_CHILDREN = 3;
/** At most a quarter of the children may be imported by siblings (router/utils); more means the family is a web, not independent modules. */
export const FAMILY_MAX_SHARED = 0.25;
export const FAMILY_MAX = 6;
export const NAMING_MIN_SUPPORT = 5;
export const NAMING_MIN_CONFIDENCE = 0.9;
/**
 * Class layers (services, repositories, controllers) are small, so 5 members would hide most of them; 3 is the least
 * for a pattern. With so few members one exception already means there is no convention, hence 100 % (no 90 % slack:
 * 2 of 3 is a coin flip, and 9 of 10 only starts at 10 members).
 */
export const NAMING_CLASS_MIN_SUPPORT = 3;
export const NAMING_CLASS_MIN_CONFIDENCE = 1;

export interface MineInput {
  facts: Facts;
  config: AicekConfig;
  /** Snapshot directory (only read to find import lines). */
  dir: string;
}

/** MineInput plus the config's test files: layer rules must not fire on them (the gate scans every file of `source`). */
interface MineCtx extends MineInput {
  testFiles: string[];
  testRes: string[] | null;
}

/**
 * A glob as a short regex that dependency-cruiser accepts (picomatch's own regex is rejected as "unsafe"). Only what
 * test globs need is supported: `**` as `**` / `**\/` / `/**` segments, `*` and `?` inside one segment, `{a,b}` of >= 2
 * literal items. Anything else (classes, negations, extglobs, `a**b`, unbalanced or single-item braces) gives null:
 * the caller must not guess.
 */
export function globToRegex(glob: string): string | null {
  if (/[[\]()!+@\\]/.test(glob) || glob === "") return null;
  let re = "";
  let i = 0;
  const atStart = (): boolean => i === 0 || glob[i - 1] === "/";
  while (i < glob.length) {
    const c = glob[i]!;
    if (c === "*" && glob[i + 1] === "*") {
      const after = glob[i + 2];
      if (!atStart() || (after !== undefined && after !== "/")) return null;   // a**b
      if (after === "/") {
        re += "(|.*/)";   // no quantified group: safe-regex rejects `(.*/)?`
        i += 3;
      } else {
        // trailing `**`: after `x/` anything; the bare `x/**` also matches `x` itself
        re = re.endsWith("/") && glob.length > 3 ? `${re.slice(0, -1)}(|/.*)` : `${re}.*`;
        i += 2;
      }
    } else if (c === "*") {
      re += "[^/]*";
      i++;
    } else if (c === "?") {
      re += "[^/]";
      i++;
    } else if (c === "{") {
      const close = glob.indexOf("}", i);
      if (close < 0) return null;
      const items = glob.slice(i + 1, close).split(",");
      if (items.length < 2 || items.some((x) => /[{*?/]/.test(x))) return null;
      re += `(${items.map(escapeRe).join("|")})`;
      i = close + 1;
    } else if (c === "}" || c === ",") {
      if (c === "}") return null;
      re += ",";
      i++;
    } else {
      re += escapeRe(c);
      i++;
    }
  }
  return `^${re}$`;
}

/** The config's test globs as regexes, or null when one cannot be expressed exactly (then no test exclusion is possible). */
function testRegexes(tests: string[]): string[] | null {
  const res = tests.map(globToRegex);
  return res.every((r): r is string => r !== null) ? res : null;
}

/** `from` clause of a dependency-cruiser rule: the path, minus test files when some sit under `scopeDirs`; null when that exclusion cannot be expressed. */
function fromClause(ctx: MineCtx, path: string, scopeDirs: string[]): string | null {
  const hit = ctx.testFiles.some((f) => scopeDirs.some((d) => f.startsWith(`${d}/`)));
  if (hit && ctx.testRes === null) return null;
  return `{ path: ${JSON.stringify(path)}${hit ? `, pathNot: ${JSON.stringify(ctx.testRes)}` : ""} }`;
}

export interface MineResult {
  proposals: Proposal[];
  notProposed: NotProposed[];
}

const NAME = /^[A-Za-z_][A-Za-z0-9_-]*$/;

export function ratio(support: number, opportunities: number): number {
  return opportunities === 0 ? 0 : Math.round((support / opportunities) * 1000) / 1000;
}

export function proposalOrder(a: Proposal, b: Proposal): number {
  return b.confidence - a.confidence || b.support - a.support || byteCompare(a.id, b.id);
}

export function capEvidence(items: EvidenceItem[]): EvidenceItem[] {
  const seen = new Set<string>();
  const uniq = items.filter((e) => (seen.has(e.loc) ? false : (seen.add(e.loc), true)));
  return uniq.sort((a, b) => cmpLoc(a.loc, b.loc)).slice(0, EVIDENCE_CAP);
}

function cmpLoc(a: string, b: string): number {
  const [fa, la] = splitLoc(a);
  const [fb, lb] = splitLoc(b);
  return byteCompare(fa, fb) || la - lb;
}
function splitLoc(s: string): [string, number] {
  const i = s.lastIndexOf(":");
  return [s.slice(0, i), Number(s.slice(i + 1))];
}

const sanitize = (s: string): string => s.replace(/[^A-Za-z0-9_-]/g, "_").replace(/^([^A-Za-z_])/, "_$1");
const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const slug = (dir: string): string => dir.replace(/^src\//, "").replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "").toLowerCase() || "root";

export function mine(input: MineInput): MineResult {
  const { facts, config } = input;
  const isTest = picomatch(config.tests, { dot: true });
  const exclude = config.exclude.length > 0 ? picomatch(config.exclude, { dot: true }) : () => false;
  const isSrc = picomatch(config.source, { dot: true });
  const inSource = (f: string): boolean => isSrc(f) && !exclude(f) && !isTest(f);
  const taken = new Set([...Object.keys(config.policies), ...Object.keys(config.conventions)]);
  const out: MineResult = { proposals: [], notProposed: [] };
  minePolicies(facts, config, inSource, taken, out);
  const ctx: MineCtx = { ...input, testFiles: facts.files.filter((f) => isTest(f)), testRes: testRegexes(config.tests) };
  mineLayers(ctx, inSource, taken, out);
  mineSiblings(ctx, inSource, taken, out);
  mineNaming(input, inSource, taken, out);
  mineClassNaming(input, inSource, taken, out);
  out.proposals.sort(proposalOrder);
  shortenNearMissIds(out.notProposed);
  out.notProposed.sort((a, b) => byteCompare(a.site, b.site) || byteCompare(a.reason, b.reason));
  return out;
}

const NEAR_MISS = "near-miss:";
export const NEAR_MISS_HEX_MIN = 12;

/**
 * sha256 (hex) of the canonical form of a condition group: its sorted atoms plus its truth table, the smaller of
 * the table and its complement, so either polarity of a copy gives the same group. No paths, lines or formatting.
 */
export function groupHash(n: CondNode): string {
  const atoms = atomsOf(n);
  if (atoms.length > ATOM_CAP) return sha256Hex(`ATOMS\n${atoms.join("\n")}\nTREE\n${[canonicalJson(canonicalize(n)), canonicalJson(negate(n))].sort(byteCompare)[0]}`);
  const env = new Map<string, boolean>();
  let table = "";
  for (let row = 0; row < 1 << atoms.length; row++) {
    atoms.forEach((a, i) => env.set(a, ((row >> i) & 1) === 1));
    table += evaluate(n, env) ? "1" : "0";
  }
  const flipped = [...table].map((b) => (b === "1" ? "0" : "1")).join("");
  return sha256Hex(`ATOMS\n${atoms.join("\n")}\nTABLE\n${[table, flipped].sort(byteCompare)[0]}`);
}

/** Near-miss ids carry the full hash until here; shortest unique prefix, at least NEAR_MISS_HEX_MIN hex. */
function shortenNearMissIds(items: NotProposed[]): void {
  const full = [...new Set(items.filter((n) => n.id?.startsWith(NEAR_MISS)).map((n) => n.id!.slice(NEAR_MISS.length)))];
  let len = NEAR_MISS_HEX_MIN;
  while (len < 64 && new Set(full.map((h) => h.slice(0, len))).size !== full.length) len++;
  for (const n of items) if (n.id?.startsWith(NEAR_MISS)) n.id = `${NEAR_MISS}${n.id.slice(NEAR_MISS.length, NEAR_MISS.length + len)}`;
}

function unique(name: string, taken: Set<string>): string {
  let n = name;
  for (let i = 2; taken.has(n); i++) n = `${name}_${i}`;
  taken.add(n);
  return n;
}

// ---------------------------------------------------------------------------
// Policies
// ---------------------------------------------------------------------------

interface Cluster {
  rep: ConditionFact;
  members: ConditionFact[];
}

const symbolOf = (f: FunctionFact): string => f.id.slice(f.file.length + 1);

function minePolicies(facts: Facts, config: AicekConfig, inSource: (f: string) => boolean, taken: Set<string>, out: MineResult): void {
  const fnById = new Map(facts.functions.map((f) => [f.id, f] as const));
  const conds = facts.conditions.filter(
    (c) => c.normalized !== null && c.inFunction !== null && c.atoms.length >= 2 && c.fieldReads.length >= 1 && inSource(c.loc.file) && fnById.has(c.inFunction),
  );

  // Bucket by exact atom set, then cluster by truth-table equivalence (either polarity).
  const buckets = new Map<string, ConditionFact[]>();
  for (const c of conds) {
    const k = c.atoms.join("\u0000");
    (buckets.get(k) ?? buckets.set(k, []).get(k)!).push(c);
  }
  const clusters: Cluster[] = [];
  for (const k of [...buckets.keys()].sort(byteCompare)) {
    const local: Cluster[] = [];
    for (const c of buckets.get(k)!) {
      const hit = local.find((cl) => equivalent(cl.rep.normalized!, c.normalized!) === true || equivalent(negate(cl.rep.normalized!), c.normalized!) === true);
      if (hit) hit.members.push(c);
      else local.push({ rep: c, members: [c] });
    }
    clusters.push(...local);
  }

  const calleeCallers = new Map<string, Set<string>>();
  for (const call of facts.calls) {
    if (!call.resolved || call.from.endsWith("#<module>") || call.from === call.callee) continue;
    (calleeCallers.get(call.callee) ?? calleeCallers.set(call.callee, new Set()).get(call.callee)!).add(call.from);
  }

  for (const cl of clusters) {
    const fns = [...new Set(cl.members.map((m) => m.inFunction!))].sort(byteCompare);
    if (fns.length < 2) continue;
    const site = `${cl.members[0]!.loc.file}:${cl.members[0]!.loc.line}`;

    // Candidate policy functions: sole return of a small exported top-level function.
    const candidates = cl.members
      .filter((m) => m.context === "return")
      .map((m) => ({ m, fn: fnById.get(m.inFunction!)! }))
      .filter(({ m, fn }) => {
        if (!fn.exported || symbolOf(fn).includes(".") || fn.span.endLine - fn.span.startLine + 1 > POLICY_MAX_LINES) return false;
        const returns = facts.conditions.filter((c) => c.inFunction === fn.id && c.context === "return");
        const ops = (m.text.match(/&&|\|\||\?\?/g) ?? []).length;
        return returns.length === 1 && fn.complexity === 1 + ops;
      });
    if (candidates.length === 0) {
      out.notProposed.push({ id: `${NEAR_MISS}${groupHash(cl.rep.normalized!)}`, site, reason: `${cl.members.length} equivalent conditions in ${fns.length} functions, but none is the sole return of a small exported function` });
      continue;
    }
    candidates.sort(
      (a, b) => (calleeCallers.get(b.fn.id)?.size ?? 0) - (calleeCallers.get(a.fn.id)?.size ?? 0) || byteCompare(a.fn.id, b.fn.id),
    );
    const { m: body, fn: policyFn } = candidates[0]!;
    const policyName = symbolOf(policyFn);
    if (Object.entries(config.policies).some(([k, p]) => p.file === policyFn.file && (p.symbol ?? k) === policyName)) continue;

    // Handlers: the other functions with a copy, plus every function that already calls the policy.
    const handlerIds = new Set(fns.filter((id) => id !== policyFn.id));
    for (const caller of calleeCallers.get(policyFn.id) ?? []) {
      const f = fnById.get(caller);
      if (f && f.id !== policyFn.id && inSource(f.file)) handlerIds.add(f.id);
    }
    const handlers = [...handlerIds].map((id) => fnById.get(id)!).filter((f) => f.id.startsWith(f.file + "#")).sort((a, b) => byteCompare(a.id, b.id));
    if (handlers.length === 0) continue;

    const usedBy: Record<string, string> = {};
    for (const h of handlers) {
      let label = sanitize(symbolOf(h));
      for (let i = 2; label in usedBy; i++) label = `${sanitize(symbolOf(h))}_${i}`;
      usedBy[label] = h.id;
    }

    // Opportunities: functions that decide over the same atoms, or call the policy.
    const atoms = new Set(body.atoms);
    const opp = new Set<string>(handlerIds);
    for (const c of conds) if (c.inFunction !== policyFn.id && c.atoms.some((a) => atoms.has(a))) opp.add(c.inFunction!);
    const opportunities = opp.size;

    const name = unique(sanitize(policyName), taken);
    const entry = { file: policyFn.file, ...(name !== policyName ? { symbol: policyName } : {}), used_by: usedBy };
    const evidence: EvidenceItem[] = cl.members.map((m) => {
      const same = equivalent(body.normalized!, m.normalized!) === true;
      return { loc: `${m.loc.file}:${m.loc.line}`, note: `${m.inFunction === policyFn.id ? "policy body" : same ? "inline copy" : "inline copy (reject form)"} in ${symbolOf(fnById.get(m.inFunction!)!)}` };
    });
    for (const h of handlers) {
      if (fns.includes(h.id)) continue;
      evidence.push({ loc: `${h.file}:${h.loc.line}`, note: `${symbolOf(h)} calls ${policyName}` });
    }
    out.proposals.push({
      id: `policy:${name}`,
      kind: "policy",
      source: "mined",
      name,
      support: handlers.length,
      opportunities,
      confidence: ratio(handlers.length, opportunities),
      evidence: capEvidence(evidence),
      summary: `${policyName} (${policyFn.file}) is the single decision for ${handlers.length} handler(s): ${Object.keys(usedBy).join(", ")}`,
      entry,
      yaml: stringify({ [name]: entry }),
      ruleFiles: [],
    });
  }
}

// ---------------------------------------------------------------------------
// Layers (dependency-cruiser)
// ---------------------------------------------------------------------------

/** A module is the directory truncated to two segments ("src/orders"); shorter directories are their own module. */
export function moduleOf(file: string): string {
  const parts = file.split("/").slice(0, -1);
  return parts.slice(0, 2).join("/");
}

const nested = (a: string, b: string): boolean => a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`);

function importLine(dir: string, file: string, specifier: string): number {
  try {
    const sf = ts.createSourceFile(file, readFileSync(join(dir, file), "utf8"), ts.ScriptTarget.Latest, true);
    for (const st of sf.statements) {
      if ((ts.isImportDeclaration(st) || ts.isExportDeclaration(st)) && st.moduleSpecifier && ts.isStringLiteral(st.moduleSpecifier) && st.moduleSpecifier.text === specifier) {
        return sf.getLineAndCharacterOfPosition(st.getStart(sf)).line + 1;
      }
    }
  } catch {
    // unreadable: fall through
  }
  return 1;
}

interface Edge {
  file: string;
  specifier: string;
}

const dcOptions = '  options: { tsPreCompilationDeps: true, doNotFollow: { path: "node_modules" } },';

/** `^(src/a|src/b)/` for several directories, `^src/a/` for one. */
const dirsRe = (dirs: string[]): string => (dirs.length === 1 ? `^${escapeRe(dirs[0]!)}/` : `^(${dirs.map(escapeRe).join("|")})/`);

/** Round-robin over the groups so that every target keeps some evidence under the cap. */
function interleave<T>(groups: T[][]): T[] {
  const res: T[] = [];
  for (let i = 0; groups.some((g) => i < g.length); i++) for (const g of groups) if (i < g.length) res.push(g[i]!);
  return res;
}

function mineLayers(input: MineCtx, inSource: (f: string) => boolean, taken: Set<string>, out: MineResult): void {
  const { facts, dir } = input;
  const files = facts.files.filter((f) => inSource(f) && moduleOf(f) !== "");   // root-level files have no module
  const modFiles = new Map<string, string[]>();
  for (const f of files) (modFiles.get(moduleOf(f)) ?? modFiles.set(moduleOf(f), []).get(moduleOf(f))!).push(f);
  const fileSet = new Set(files);
  // edges[a][b] = files of module a importing module b (with one specifier each).
  const edges = new Map<string, Map<string, Edge[]>>();
  for (const i of facts.imports) {
    if (i.resolved === null || !fileSet.has(i.file) || !fileSet.has(i.resolved)) continue;
    const a = moduleOf(i.file);
    const b = moduleOf(i.resolved);
    if (a === b) continue;
    const row = edges.get(a) ?? edges.set(a, new Map()).get(a)!;
    (row.get(b) ?? row.set(b, []).get(b)!).push({ file: i.file, specifier: i.specifier });
  }
  const mods = [...modFiles.keys()].sort(byteCompare);
  // Per lower module A: every B that imports A (from >= LAYER_MIN_REVERSE_FILES files) while A never imports B.
  const groups: { a: string; bs: { b: string; rev: Edge[] }[]; files: string[]; weight: number }[] = [];
  for (const a of mods) {
    const aFiles = modFiles.get(a)!;
    if (aFiles.length < LAYER_MIN_FILES) continue;
    const bs: { b: string; rev: Edge[] }[] = [];
    for (const b of mods) {
      if (nested(a, b) || (edges.get(a)?.get(b)?.length ?? 0) > 0) continue;
      const rev = edges.get(b)?.get(a) ?? [];
      if (new Set(rev.map((r) => r.file)).size >= LAYER_MIN_REVERSE_FILES) bs.push({ b, rev });
    }
    if (bs.length > 0) groups.push({ a, bs, files: aFiles, weight: bs.reduce((n, x) => n + x.rev.length, 0) });
  }
  groups.sort((x, y) => y.weight - x.weight || byteCompare(x.a, y.a));
  for (const g of groups.slice(0, LAYER_MAX)) {
    const bs = g.bs.map((x) => x.b);
    const label = bs.length <= LAYER_NAME_TARGETS ? bs.map(slug).join("-") : `${bs.length}-modules`;
    const name = unique(`layer-${slug(g.a)}-no-${label}`, taken);
    const rulePath = `rules/${name}.cjs`;
    const from = fromClause(input, `^${escapeRe(g.a)}/`, [g.a]);
    if (from === null) {
      out.notProposed.push({ site: `${g.a}/`, reason: `layer ${name}: the config's tests globs cannot be written as a dependency-cruiser regex, so test files could not be excluded` });
      continue;
    }
    const list = bs.map((b) => `${b}/`).join(", ");
    const content = [
      `/** Proposed by aicek reconfig: ${g.a}/ never imports ${list} (0 imports in ${g.files.length} files; they import ${g.a}/). */`,
      "module.exports = {",
      "  forbidden: [",
      "    {",
      `      name: ${JSON.stringify(name)},`,
      `      comment: ${JSON.stringify(`${g.a}/ must not depend on ${list}`)},`,
      '      severity: "error",',
      `      from: ${from},`,
      `      to: { path: ${JSON.stringify(dirsRe(bs))} },`,
      "    },",
      "  ],",
      dcOptions,
      "};",
      "",
    ].join("\n");
    const entry = { uses: "dependency-cruiser", rule: rulePath, severity: "medium" };
    const revFiles = new Set(g.bs.flatMap((x) => x.rev.map((r) => r.file)));
    out.proposals.push({
      id: `convention:${name}`,
      kind: "convention",
      source: "mined",
      name,
      support: g.files.length,
      opportunities: g.files.length,
      confidence: 1,
      evidence: capEvidence(
        interleave(g.bs.map((x) => x.rev.map((r) => ({ loc: `${r.file}:${importLine(dir, r.file, r.specifier)}`, note: `${x.b}/ imports ${g.a}/` })))),
      ),
      summary: `${g.a}/ never imports ${list} (${g.files.length} files, 0 imports), while they import ${g.a}/ in ${revFiles.size} files`,
      entry,
      yaml: stringify({ [name]: entry }),
      ruleFiles: [{ path: rulePath, content }],
    });
  }
}

// ---------------------------------------------------------------------------
// Families: sibling modules that never import each other
// ---------------------------------------------------------------------------

/** A directory whose subdirectories are many sibling modules (src/middleware/<name>/, src/adapter/<runtime>/). */
export interface Family {
  dir: string;
  /** child directory name -> its source files (any depth below the child). */
  children: Map<string, string[]>;
}

/** Directories of >= 2 path segments with >= FAMILY_MIN_CHILDREN subdirectories that hold source files. */
export function familiesOf(files: string[]): Family[] {
  const byDir = new Map<string, Map<string, string[]>>();
  for (const f of files) {
    const parts = f.split("/");
    for (let i = 2; i < parts.length - 1; i++) {
      const d = parts.slice(0, i).join("/");
      const kids = byDir.get(d) ?? byDir.set(d, new Map()).get(d)!;
      (kids.get(parts[i]!) ?? kids.set(parts[i]!, []).get(parts[i]!)!).push(f);
    }
  }
  return [...byDir.keys()]
    .sort(byteCompare)
    .filter((d) => byDir.get(d)!.size >= FAMILY_MIN_CHILDREN)
    .map((d) => ({ dir: d, children: byDir.get(d)! }));
}

/** `file:line` of the first statement of a file (AST position), line 1 when unreadable. */
function firstStatementLoc(dir: string, file: string): string {
  try {
    const sf = ts.createSourceFile(file, readFileSync(join(dir, file), "utf8"), ts.ScriptTarget.Latest, true);
    const st = sf.statements[0];
    return `${file}:${st ? sf.getLineAndCharacterOfPosition(st.getStart(sf)).line + 1 : 1}`;
  } catch {
    return `${file}:1`;
  }
}

function mineSiblings(input: MineCtx, inSource: (f: string) => boolean, taken: Set<string>, out: MineResult): void {
  const { facts, dir } = input;
  const files = facts.files.filter(inSource);
  const fileSet = new Set(files);
  const cands: { fam: Family; indep: string[]; shared: string[]; rev: Map<string, Edge[]> }[] = [];
  for (const fam of familiesOf(files)) {
    const childOf = (f: string): string | null => (f.startsWith(`${fam.dir}/`) && f.split("/").length > fam.dir.split("/").length + 1 ? f.split("/")[fam.dir.split("/").length]! : null);
    // inbound[c] = imports of child c from files of other children
    const inbound = new Map<string, Edge[]>();
    for (const i of facts.imports) {
      if (i.resolved === null || !fileSet.has(i.file) || !fileSet.has(i.resolved)) continue;
      const from = childOf(i.file);
      const to = childOf(i.resolved);
      if (from === null || to === null || from === to) continue;
      (inbound.get(to) ?? inbound.set(to, []).get(to)!).push({ file: i.file, specifier: i.specifier });
    }
    const names = [...fam.children.keys()].sort(byteCompare);
    // A child that another sibling imports is a shared module (router/utils), not an independent sibling. It is left
    // out of the rule; the rest can then never import each other by construction, so the rule only means something
    // while few children are shared.
    const shared = names.filter((n) => inbound.has(n));
    const indep = names.filter((n) => !inbound.has(n));
    if (indep.length < FAMILY_MIN_CHILDREN || shared.length > names.length * FAMILY_MAX_SHARED) continue;
    cands.push({ fam, indep, shared, rev: inbound });
  }
  cands.sort((x, y) => y.indep.length - x.indep.length || byteCompare(x.fam.dir, y.fam.dir));
  for (const c of cands.slice(0, FAMILY_MAX)) {
    const d = c.fam.dir;
    const name = unique(`siblings-${slug(d)}-independent`, taken);
    const rulePath = `rules/${name}.cjs`;
    // Without shared children the rule covers every future child; otherwise it names the independent ones.
    const group = c.shared.length === 0 ? "([^/]+)" : `(${c.indep.map(escapeRe).join("|")})`;
    const from = fromClause(input, `^${escapeRe(d)}/${group}/`, [d]);
    if (from === null) {
      out.notProposed.push({ site: `${d}/`, reason: `siblings ${name}: the config's tests globs cannot be written as a dependency-cruiser regex, so test files could not be excluded` });
      continue;
    }
    const content = [
      `/** Proposed by aicek reconfig: the ${c.indep.length} modules ${d}/<name>/ never import each other${c.shared.length > 0 ? ` (shared: ${c.shared.join(", ")})` : ""}. */`,
      "module.exports = {",
      "  forbidden: [",
      "    {",
      `      name: ${JSON.stringify(name)},`,
      `      comment: ${JSON.stringify(`${d}/<name>/ modules must not import each other`)},`,
      '      severity: "error",',
      `      from: ${from},`,
      `      to: { path: ${JSON.stringify(`^${escapeRe(d)}/${group}/`)}, pathNot: ${JSON.stringify(`^${escapeRe(d)}/$1/`)} },`,
      "    },",
      "  ],",
      dcOptions,
      "};",
      "",
    ].join("\n");
    const entry = { uses: "dependency-cruiser", rule: rulePath, severity: "medium" };
    const sharedUse = c.shared.flatMap((s) => (c.rev.get(s) ?? []).map((r) => ({ loc: `${r.file}:${importLine(dir, r.file, r.specifier)}`, note: `imports shared ${d}/${s}/` })));
    const members = c.indep.map((n) => ({ loc: firstStatementLoc(dir, [...c.fam.children.get(n)!].sort(byteCompare)[0]!), note: `${d}/${n}/ imports no sibling` }));
    out.proposals.push({
      id: `convention:${name}`,
      kind: "convention",
      source: "mined",
      name,
      support: c.indep.length,
      opportunities: c.fam.children.size,
      confidence: ratio(c.indep.length, c.fam.children.size),
      evidence: capEvidence([...sharedUse.slice(0, 3), ...members]),
      summary: `${c.indep.length} of ${c.fam.children.size} modules in ${d}/ import no sibling module${c.shared.length > 0 ? ` (shared by others: ${c.shared.join(", ")})` : ""}`,
      entry,
      yaml: stringify({ [name]: entry }),
      ruleFiles: [{ path: rulePath, content }],
    });
  }
}

// ---------------------------------------------------------------------------
// Naming (ast-grep)
// ---------------------------------------------------------------------------

/** Last camelCase token of a name, e.g. `apiDispatch` → `Dispatch`; null for all-lowercase or short tokens. */
export function lastToken(name: string): string | null {
  const m = /([A-Z][a-z0-9]+)$/.exec(name);
  return m && m[1]!.length >= 3 ? m[1]! : null;
}

/** A set of names that should share a suffix: all of a directory, or one file name across the children of a family. */
interface NameGroup {
  /** How the rule and message name it: `src/services/` or `src/router/<child>/router.ts`. */
  where: string;
  glob: string;
  slug: string;
  items: { name: string; file: string; line: number }[];
  /** Name token that is no information here (the directory is called cookie, the function getCookie). */
  skipToken: (token: string) => boolean;
}

/** Groups of items per directory, plus per (family, file name) across >= FAMILY_MIN_CHILDREN children (src/router/<x>/router.ts). */
function nameGroups(files: string[], itemsOf: (file: string) => NameGroup["items"]): NameGroup[] {
  const groups: NameGroup[] = [];
  const perFile = new Map<string, NameGroup["items"]>();
  const byDir = new Map<string, NameGroup["items"]>();
  for (const f of files) {
    const items = itemsOf(f);
    if (items.length === 0) continue;
    perFile.set(f, items);
    const d = f.split("/").slice(0, -1).join("/");
    if (d !== "") (byDir.get(d) ?? byDir.set(d, []).get(d)!).push(...items);
  }
  for (const d of [...byDir.keys()].sort(byteCompare)) {
    const segs = d.split("/").map((s) => s.toLowerCase());
    groups.push({ where: `${d}/`, glob: `${d}/*.ts`, slug: slug(d), items: byDir.get(d)!, skipToken: (t) => segs.includes(t.toLowerCase()) });
  }
  for (const fam of familiesOf(files)) {
    const byBase = new Map<string, { child: string; items: NameGroup["items"] }[]>();
    const depth = fam.dir.split("/").length;
    for (const [child, fs] of fam.children) {
      for (const f of fs) {
        const parts = f.split("/");
        if (parts.length !== depth + 2 || !perFile.has(f)) continue;   // directly in the child directory only
        const base = parts[depth + 1]!;
        (byBase.get(base) ?? byBase.set(base, []).get(base)!).push({ child, items: perFile.get(f)! });
      }
    }
    for (const base of [...byBase.keys()].sort(byteCompare)) {
      const parts = byBase.get(base)!;
      if (new Set(parts.map((p) => p.child)).size < FAMILY_MIN_CHILDREN) continue;
      groups.push({ where: `${fam.dir}/*/${base}`, glob: `${fam.dir}/*/${base}`, slug: `${slug(fam.dir)}-${base.replace(/\.ts$/, "").toLowerCase()}`, items: parts.flatMap((p) => p.items), skipToken: () => false });
    }
  }
  return groups;
}

function mineNaming(input: MineInput, inSource: (f: string) => boolean, taken: Set<string>, out: MineResult): void {
  const fnsByFile = new Map<string, FunctionFact[]>();
  for (const f of input.facts.functions) {
    if (!inSource(f.file) || !f.exported || f.name === "default" || symbolOf(f).includes(".")) continue;
    (fnsByFile.get(f.file) ?? fnsByFile.set(f.file, []).get(f.file)!).push(f);
  }
  const groups = nameGroups([...fnsByFile.keys()].sort(byteCompare), (file) => fnsByFile.get(file)!.map((f) => ({ name: f.name, file, line: f.loc.line })));
  for (const g of groups) {
    if (g.items.length < NAMING_MIN_SUPPORT) continue;
    const best = bestToken(g);
    if (!best) continue;
    const [token, support] = best;
    const confidence = ratio(support, g.items.length);
    if (support < NAMING_MIN_SUPPORT || confidence < NAMING_MIN_CONFIDENCE) continue;
    if (ruleCovers(input, g.where, token, "function_declaration")) continue;
    const name = unique(`naming-${g.slug}-${token.toLowerCase()}`, taken);
    const rulePath = `rules/${name}.yml`;
    const content = [
      `# Proposed by aicek reconfig: exported functions in ${g.where} end in ${token} (${support}/${g.items.length}).`,
      `id: ${name}`,
      "language: typescript",
      "severity: warning",
      `message: ${JSON.stringify(`Exported functions in ${g.where} are named *${token}`)}`,
      "rule:",
      "  any:",
      "    - kind: function_declaration",
      "      inside:",
      "        kind: export_statement",
      "      has:",
      "        field: name",
      "        kind: identifier",
      "        not:",
      `          regex: ${JSON.stringify(`${token}$`)}`,
      "    # export const name = () => ... / function () { ... }",
      "    - kind: variable_declarator",
      "      inside:",
      "        kind: lexical_declaration",
      "        inside:",
      "          kind: export_statement",
      "      all:",
      "        - has:",
      "            field: name",
      "            kind: identifier",
      "            not:",
      `              regex: ${JSON.stringify(`${token}$`)}`,
      "        - has:",
      "            field: value",
      "            any:",
      "              - kind: arrow_function",
      "              - kind: function_expression",
      "files:",
      `  - ${JSON.stringify(g.glob)}`,
      "",
    ].join("\n");
    const entry = { uses: "ast-grep", rule: rulePath, severity: "low" };
    const ev: EvidenceItem[] = g.items.map((f) => ({
      loc: `${f.file}:${f.line}`,
      note: lastToken(f.name) === token ? `${f.name} ends in ${token}` : `exception: ${f.name}`,
    }));
    // Exceptions first: they decide whether the owner accepts the rule.
    const exceptions = ev.filter((e) => e.note!.startsWith("exception"));
    out.proposals.push({
      id: `convention:${name}`,
      kind: "convention",
      source: "mined",
      name,
      support,
      opportunities: g.items.length,
      confidence,
      evidence: capEvidence([...exceptions, ...ev.filter((e) => !e.note!.startsWith("exception"))].slice(0, EVIDENCE_CAP)),
      summary: `${support} of ${g.items.length} exported functions in ${g.where} are named *${token}`,
      entry,
      yaml: stringify({ [name]: entry }),
      ruleFiles: [{ path: rulePath, content }],
    });
  }
}

/** Most common last token of the group (ties: byte order), unless it is one the group's skipToken calls redundant. */
function bestToken(g: NameGroup): [string, number] | null {
  const counts = new Map<string, number>();
  for (const i of g.items) {
    const t = lastToken(i.name);
    if (t) counts.set(t, (counts.get(t) ?? 0) + 1);
  }
  const best = [...counts.entries()].sort((a, b) => b[1] - a[1] || byteCompare(a[0], b[0]))[0];
  return best && !g.skipToken(best[0]) ? best : null;
}

/** An ast-grep convention of the config already checks this naming: its rule file names the place, the token and the node kind. */
function ruleCovers(input: MineInput, where: string, token: string, kind: string): boolean {
  for (const c of Object.values(input.config.conventions)) {
    if (c.uses !== "ast-grep") continue;
    try {
      const text = readFileSync(join(input.dir, c.rule), "utf8");
      if (text.includes(where) && text.includes(`${token}$`) && text.includes(kind)) return true;
    } catch {
      // unreadable rule file: it covers nothing
    }
  }
  return false;
}

/** Top-level class declarations (plain, exported, default, abstract) of a file, with the line of the name from the AST. */
function classesOf(dir: string, file: string): NameGroup["items"] {
  try {
    const sf = ts.createSourceFile(file, readFileSync(join(dir, file), "utf8"), ts.ScriptTarget.Latest, true);
    const found: NameGroup["items"] = [];
    for (const st of sf.statements) {
      if (ts.isClassDeclaration(st) && st.name) found.push({ name: st.name.text, file, line: sf.getLineAndCharacterOfPosition(st.name.getStart(sf)).line + 1 });
    }
    return found;
  } catch {
    return [];
  }
}

function mineClassNaming(input: MineInput, inSource: (f: string) => boolean, taken: Set<string>, out: MineResult): void {
  const groups = nameGroups(input.facts.files.filter(inSource).sort(byteCompare), (file) => classesOf(input.dir, file));
  for (const g of groups) {
    const classes = g.items;
    if (classes.length < NAMING_CLASS_MIN_SUPPORT) continue;
    const best = bestToken(g);
    if (!best) continue;
    const [token, support] = best;
    const confidence = ratio(support, classes.length);
    if (support < NAMING_CLASS_MIN_SUPPORT || confidence < NAMING_CLASS_MIN_CONFIDENCE) continue;
    if (ruleCovers(input, g.where, token, "class_declaration")) continue;
    const name = unique(`naming-${g.slug}-${token.toLowerCase()}`, taken);
    const rulePath = `rules/${name}.yml`;
    const content = [
      `# Proposed by aicek reconfig: classes in ${g.where} end in ${token} (${support}/${classes.length}).`,
      `id: ${name}`,
      "language: typescript",
      "severity: error",
      `message: ${JSON.stringify(`Classes in ${g.where} must be named *${token}`)}`,
      "rule:",
      "  kind: type_identifier",
      "  inside:",
      "    any:",
      "      - kind: class_declaration",
      "      - kind: abstract_class_declaration",
      "    field: name",
      "    # top-level classes only, like the facts the proposal was mined from",
      "    inside:",
      "      any:",
      "        - kind: program",
      "        - kind: export_statement",
      "          inside:",
      "            kind: program",
      "  not:",
      `    regex: ${JSON.stringify(`${token}$`)}`,
      "files:",
      `  - ${JSON.stringify(g.glob)}`,
      "",
    ].join("\n");
    const entry = { uses: "ast-grep", rule: rulePath, severity: "medium" };
    out.proposals.push({
      id: `convention:${name}`,
      kind: "convention",
      source: "mined",
      name,
      support,
      opportunities: classes.length,
      confidence,
      evidence: capEvidence(classes.map((c) => ({ loc: `${c.file}:${c.line}`, note: `class ${c.name} ends in ${token}` }))),
      summary: `all ${classes.length} classes in ${g.where} are named *${token}`,
      entry,
      yaml: stringify({ [name]: entry }),
      ruleFiles: [{ path: rulePath, content }],
    });
  }
}
