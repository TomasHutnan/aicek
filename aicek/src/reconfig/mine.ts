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
  mineLayers(input, inSource, taken, out);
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

function mineLayers(input: MineInput, inSource: (f: string) => boolean, taken: Set<string>, out: MineResult): void {
  const { facts, dir } = input;
  const files = facts.files.filter((f) => inSource(f) && moduleOf(f) !== "");   // root-level files have no module
  const modFiles = new Map<string, string[]>();
  for (const f of files) (modFiles.get(moduleOf(f)) ?? modFiles.set(moduleOf(f), []).get(moduleOf(f))!).push(f);
  const fileSet = new Set(files);
  // edges[a][b] = files of module a importing module b (with one specifier each).
  const edges = new Map<string, Map<string, { file: string; specifier: string }[]>>();
  for (const i of facts.imports) {
    if (i.resolved === null || !fileSet.has(i.file) || !fileSet.has(i.resolved)) continue;
    const a = moduleOf(i.file);
    const b = moduleOf(i.resolved);
    if (a === b) continue;
    const row = edges.get(a) ?? edges.set(a, new Map()).get(a)!;
    (row.get(b) ?? row.set(b, []).get(b)!).push({ file: i.file, specifier: i.specifier });
  }
  const mods = [...modFiles.keys()].sort(byteCompare);
  const cands: { a: string; b: string; rev: { file: string; specifier: string }[]; files: string[] }[] = [];
  for (const a of mods) {
    for (const b of mods) {
      if (nested(a, b)) continue;
      const aFiles = modFiles.get(a)!;
      if (aFiles.length < LAYER_MIN_FILES) continue;
      if ((edges.get(a)?.get(b)?.length ?? 0) > 0) continue;
      const rev = edges.get(b)?.get(a) ?? [];
      if (new Set(rev.map((r) => r.file)).size < LAYER_MIN_REVERSE_FILES) continue;
      cands.push({ a, b, rev, files: aFiles });
    }
  }
  cands.sort((x, y) => y.rev.length - x.rev.length || byteCompare(`${x.a}>${x.b}`, `${y.a}>${y.b}`));
  for (const c of cands.slice(0, LAYER_MAX)) {
    const name = unique(`layer-${slug(c.a)}-no-${slug(c.b)}`, taken);
    const rulePath = `rules/${name}.cjs`;
    const content = [
      `/** Proposed by aicek reconfig: ${c.a}/ never imports ${c.b}/ (0 imports in ${c.files.length} files; ${c.b}/ imports ${c.a}/). */`,
      "module.exports = {",
      "  forbidden: [",
      "    {",
      `      name: ${JSON.stringify(name)},`,
      `      comment: ${JSON.stringify(`${c.a}/ must not depend on ${c.b}/`)},`,
      '      severity: "error",',
      `      from: { path: ${JSON.stringify(`^${escapeRe(c.a)}/`)} },`,
      `      to: { path: ${JSON.stringify(`^${escapeRe(c.b)}/`)} },`,
      "    },",
      "  ],",
      '  options: { tsPreCompilationDeps: true, doNotFollow: { path: "node_modules" } },',
      "};",
      "",
    ].join("\n");
    const entry = { uses: "dependency-cruiser", rule: rulePath, severity: "medium" };
    out.proposals.push({
      id: `convention:${name}`,
      kind: "convention",
      source: "mined",
      name,
      support: c.files.length,
      opportunities: c.files.length,
      confidence: 1,
      evidence: capEvidence(c.rev.map((r) => ({ loc: `${r.file}:${importLine(dir, r.file, r.specifier)}`, note: `${c.b}/ imports ${c.a}/` }))),
      summary: `${c.a}/ never imports ${c.b}/ (${c.files.length} files, 0 imports), while ${c.b}/ imports ${c.a}/ in ${new Set(c.rev.map((r) => r.file)).size} files`,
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

function mineNaming(input: MineInput, inSource: (f: string) => boolean, taken: Set<string>, out: MineResult): void {
  const { facts } = input;
  const byDir = new Map<string, FunctionFact[]>();
  for (const f of facts.functions) {
    if (!inSource(f.file) || !f.exported || f.name === "default" || symbolOf(f).includes(".")) continue;
    const d = f.file.split("/").slice(0, -1).join("/");
    (byDir.get(d) ?? byDir.set(d, []).get(d)!).push(f);
  }
  for (const d of [...byDir.keys()].sort(byteCompare)) {
    const fns = byDir.get(d)!;
    if (d === "" || fns.length < NAMING_MIN_SUPPORT) continue;
    const counts = new Map<string, number>();
    for (const f of fns) {
      const t = lastToken(f.name);
      if (t) counts.set(t, (counts.get(t) ?? 0) + 1);
    }
    const best = [...counts.entries()].sort((a, b) => b[1] - a[1] || byteCompare(a[0], b[0]))[0];
    if (!best) continue;
    const [token, support] = best;
    const confidence = ratio(support, fns.length);
    if (support < NAMING_MIN_SUPPORT || confidence < NAMING_MIN_CONFIDENCE) continue;
    if (ruleCovers(input, d, token, "function_declaration")) continue;
    const name = unique(`naming-${slug(d)}-${token.toLowerCase()}`, taken);
    const rulePath = `rules/${name}.yml`;
    const content = [
      `# Proposed by aicek reconfig: exported functions in ${d}/ end in ${token} (${support}/${fns.length}).`,
      `id: ${name}`,
      "language: typescript",
      "severity: warning",
      `message: ${JSON.stringify(`Exported functions in ${d}/ are named *${token}`)}`,
      "rule:",
      "  kind: function_declaration",
      "  inside:",
      "    kind: export_statement",
      "  has:",
      "    field: name",
      "    kind: identifier",
      "    not:",
      `      regex: ${JSON.stringify(`${token}$`)}`,
      "files:",
      `  - ${JSON.stringify(`${d}/*.ts`)}`,
      "",
    ].join("\n");
    const entry = { uses: "ast-grep", rule: rulePath, severity: "low" };
    const ev: EvidenceItem[] = fns.map((f) => ({
      loc: `${f.file}:${f.loc.line}`,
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
      opportunities: fns.length,
      confidence,
      evidence: capEvidence([...exceptions, ...ev.filter((e) => !e.note!.startsWith("exception"))].slice(0, EVIDENCE_CAP)),
      summary: `${support} of ${fns.length} exported functions in ${d}/ are named *${token}`,
      entry,
      yaml: stringify({ [name]: entry }),
      ruleFiles: [{ path: rulePath, content }],
    });
  }
}

/** An ast-grep convention of the config already checks this naming: its rule file names the directory, the token and the node kind. */
function ruleCovers(input: MineInput, dir: string, token: string, kind: string): boolean {
  for (const c of Object.values(input.config.conventions)) {
    if (c.uses !== "ast-grep") continue;
    try {
      const text = readFileSync(join(input.dir, c.rule), "utf8");
      if (text.includes(`${dir}/`) && text.includes(`${token}$`) && text.includes(kind)) return true;
    } catch {
      // unreadable rule file: it covers nothing
    }
  }
  return false;
}

interface ClassName {
  name: string;
  file: string;
  line: number;
}

/** Top-level class declarations (plain, exported, default, abstract) of a file, with the line of the name from the AST. */
function classesOf(dir: string, file: string): ClassName[] {
  try {
    const sf = ts.createSourceFile(file, readFileSync(join(dir, file), "utf8"), ts.ScriptTarget.Latest, true);
    const found: ClassName[] = [];
    for (const st of sf.statements) {
      if (ts.isClassDeclaration(st) && st.name) found.push({ name: st.name.text, file, line: sf.getLineAndCharacterOfPosition(st.name.getStart(sf)).line + 1 });
    }
    return found;
  } catch {
    return [];
  }
}

function mineClassNaming(input: MineInput, inSource: (f: string) => boolean, taken: Set<string>, out: MineResult): void {
  const byDir = new Map<string, ClassName[]>();
  for (const f of input.facts.files) {
    if (!inSource(f)) continue;
    const d = f.split("/").slice(0, -1).join("/");
    if (d === "") continue;
    const cls = classesOf(input.dir, f);
    if (cls.length > 0) (byDir.get(d) ?? byDir.set(d, []).get(d)!).push(...cls);
  }
  for (const d of [...byDir.keys()].sort(byteCompare)) {
    const classes = byDir.get(d)!;
    if (classes.length < NAMING_CLASS_MIN_SUPPORT) continue;
    const counts = new Map<string, number>();
    for (const c of classes) {
      const t = lastToken(c.name);
      if (t) counts.set(t, (counts.get(t) ?? 0) + 1);
    }
    const best = [...counts.entries()].sort((a, b) => b[1] - a[1] || byteCompare(a[0], b[0]))[0];
    if (!best) continue;
    const [token, support] = best;
    const confidence = ratio(support, classes.length);
    if (support < NAMING_CLASS_MIN_SUPPORT || confidence < NAMING_CLASS_MIN_CONFIDENCE) continue;
    if (ruleCovers(input, d, token, "class_declaration")) continue;
    const name = unique(`naming-${slug(d)}-${token.toLowerCase()}`, taken);
    const rulePath = `rules/${name}.yml`;
    const content = [
      `# Proposed by aicek reconfig: classes in ${d}/ end in ${token} (${support}/${classes.length}).`,
      `id: ${name}`,
      "language: typescript",
      "severity: error",
      `message: ${JSON.stringify(`Classes in ${d}/ must be named *${token}`)}`,
      "rule:",
      "  kind: type_identifier",
      "  inside:",
      "    any:",
      "      - kind: class_declaration",
      "      - kind: abstract_class_declaration",
      "    field: name",
      "  not:",
      `    regex: ${JSON.stringify(`${token}$`)}`,
      "files:",
      `  - ${JSON.stringify(`${d}/*.ts`)}`,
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
      summary: `all ${classes.length} classes in ${d}/ are named *${token}`,
      entry,
      yaml: stringify({ [name]: entry }),
      ruleFiles: [{ path: rulePath, content }],
    });
  }
}
