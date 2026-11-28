/**
 * Shared policy resolution for CHG-002, DUP-001, the score and the probe (rules.md, config-format.md#policiesname).
 *
 * For one policy and one Facts object:
 * - the policy function (`file#symbol`) and its body condition (the single `return` expression);
 * - the `used_by` handlers (map, list or glob refs) resolved to FunctionFacts;
 * - the decision sites: conditions anywhere in `source` (minus `exclude` and `tests`) whose normalised
 *   form is truth-table equivalent to the body ("same") or to its negation ("negated", a reject-form copy);
 * - each site classified as the policy itself, inside a `used_by` handler, or outside every handler;
 * - per handler: does it reach the policy through resolved calls within MAX_HOPS hops inside `source`.
 *
 * Pure and deterministic; results are memoised per (Facts, config, policy).
 */
import picomatch from "picomatch";
import { policySymbol, usedByEntries, type AicekConfig, type PolicyConfig } from "../../config/schema.js";
import { ATOM_CAP, equivalent, negate } from "../../facts/index.js";
import type { CallFact, CondNode, ConditionFact, Facts, FunctionFact, Loc, NotChecked } from "../../types.js";
import { byteCompare, sortBytes } from "../../util/sort.js";
import { guardNotChecked } from "./guard.js";

/** Delegation may go through helpers: handler → … → policy in at most this many calls. */
export const MAX_HOPS = 3;

export type SiteRole = "policy" | "handler" | "outside";

export interface PolicySite {
  cond: ConditionFact;
  /** `${file}:${line}`, the probe's site id. */
  site: string;
  /** "same" ≡ the policy body; "negated" ≡ ¬body (a reject-form copy). The probe derives allow/reject itself. */
  polarity: "same" | "negated";
  role: SiteRole;
  /** For role "handler": the label of the (first, in config order) handler that contains it. */
  handler?: string;
  /** FunctionFact.id of the enclosing function, or `${file}#<module>` at top level. */
  symbolPath: string;
}

export interface PolicyHandler {
  label: string;
  ref: string;
  fn: FunctionFact;
  /** Call path handler → … → policy (FunctionFact ids), or null when the handler doesn't reach the policy. */
  delegation: string[] | null;
  /** Decision sites inside this handler, in source order. */
  sites: PolicySite[];
}

export interface PolicySites {
  policy: string;
  config: PolicyConfig;
  /** `${file}#${symbol}` as configured. */
  policyId: string;
  fn: FunctionFact | null;
  /** The policy's body condition (null when missing or not a single normalisable return). */
  body: ConditionFact | null;
  bodyNode: CondNode | null;
  /** Fields that make up the decision (config `fields`, else the body's field reads), sorted. */
  fields: string[];
  /** Resolved handlers in config order (glob matches sorted by id within their entry). */
  handlers: PolicyHandler[];
  /** Every decision site, sorted by (file, line, column), the policy body included. */
  sites: PolicySite[];
  /** Copies = sites that are not the policy itself. */
  copies: PolicySite[];
  /** Edit sites of the rule: 1 (the policy) + copies; 0 copies → 1. CHG-001, the findings' cost. */
  editSites: number;
  /** The probe's "one edit" site: the policy body; null when there is no usable body (then there are no sites). */
  canonicalSite: PolicySite | null;
  notChecked: NotChecked[];
  /** Every call of the analysed files (for the guard check). */
  calls: readonly CallFact[];
}

/** What policySites needs from a RuleContext. */
export interface PolicyCtx {
  config: AicekConfig;
  head: Facts;
}

const cache = new WeakMap<Facts, WeakMap<AicekConfig, Map<string, PolicySites>>>();

/** Policy sites at head. */
export function policySites(ctx: PolicyCtx, policyName: string): PolicySites {
  return policySitesIn(ctx.config, ctx.head, policyName);
}

/** Policy sites in any Facts object (base or head). Memoised. */
export function policySitesIn(config: AicekConfig, facts: Facts, policyName: string): PolicySites {
  let byConfig = cache.get(facts);
  if (!byConfig) cache.set(facts, (byConfig = new WeakMap()));
  let byName = byConfig.get(config);
  if (!byName) byConfig.set(config, (byName = new Map()));
  let r = byName.get(policyName);
  if (!r) byName.set(policyName, (r = compute(config, facts, policyName)));
  return r;
}

/** All policies in config order. */
export function allPolicySites(config: AicekConfig, facts: Facts): PolicySites[] {
  return Object.keys(config.policies).map((name) => policySitesIn(config, facts, name));
}

/** notChecked entries of every policy, sorted and deduplicated. */
export function policyNotChecked(config: AicekConfig, facts: Facts, dir?: string): NotChecked[] {
  const seen = new Map<string, NotChecked>();
  for (const p of allPolicySites(config, facts)) {
    for (const n of p.notChecked) seen.set(`${n.site}\u0000${n.reason}`, n);
    // Guard check limits (CHG-002): needs the sources, so only when the directory is known.
    if (dir !== undefined) for (const n of guardNotChecked(p, dir)) seen.set(`${n.site}\u0000${n.reason}`, n);
  }
  return [...seen.values()].sort((a, b) => byteCompare(a.site, b.site) || byteCompare(a.reason, b.reason));
}

/**
 * For the score (score.md): FunctionFact id → edit sites of the policy it copies, for every function
 * that contains a copy (inside a handler or outside; never the policy itself). Several policies: the max.
 */
export function dupSitesByFunction(config: AicekConfig, facts: Facts): Map<string, number> {
  const out = new Map<string, number>();
  for (const p of allPolicySites(config, facts)) {
    for (const s of p.copies) {
      const fn = s.cond.inFunction;
      if (fn === null) continue;
      out.set(fn, Math.max(out.get(fn) ?? 0, p.editSites));
    }
  }
  return out;
}

export const siteId = (loc: Loc): string => `${loc.file}:${loc.line}`;

/** A function or anything nested in it. */
export function within(fnId: string | null, outer: string): boolean {
  return fnId !== null && (fnId === outer || fnId.startsWith(`${outer}.`));
}

function cmpCond(a: ConditionFact, b: ConditionFact): number {
  return byteCompare(a.loc.file, b.loc.file) || a.loc.line - b.loc.line || a.loc.column - b.loc.column || byteCompare(a.id, b.id);
}

/** `order.ready`, `Order.ready`, `src/x.ts#Order#1.ready` → `ready`: the property path after the receiver. */
function fieldKey(f: string): string {
  const s = f.replace(/^.*#/, "").replace(/#\d+(?=[.?])/, "");
  const i = s.search(/\??\./);
  return i < 0 ? s : s.slice(i).replace(/^\??\./, "");
}

function inSourceMatcher(config: AicekConfig): (file: string) => boolean {
  const src = picomatch(config.source, { dot: true });
  const ex = config.exclude.length ? picomatch(config.exclude, { dot: true }) : () => false;
  const tests = picomatch(config.tests, { dot: true });
  return (f) => src(f) && !ex(f) && !tests(f);
}

function compute(config: AicekConfig, facts: Facts, name: string): PolicySites {
  const pc = config.policies[name];
  if (!pc) throw new Error(`unknown policy ${name}`);
  const notChecked: NotChecked[] = [];
  const policyId = `${pc.file}#${policySymbol(name, pc)}`;
  const fnById = new Map(facts.functions.map((f) => [f.id, f] as const));
  const inSource = inSourceMatcher(config);
  const fn = fnById.get(policyId) ?? null;

  // Policy body.
  let body: ConditionFact | null = null;
  if (!fn) {
    notChecked.push({ site: policyId, reason: `${name}: policy not found` });
  } else {
    const returns = facts.conditions.filter((c) => c.inFunction === policyId && c.context === "return");
    // A single return whose && / || / ?? account for all of the function's branches: no early
    // returns, ifs, switches or loops around it (those spread the decision over several nodes).
    const ops = returns.length === 1 ? (returns[0]!.text.match(/&&|\|\||\?\?/g) ?? []).length : -1;
    if (returns.length !== 1 || fn.complexity !== 1 + ops) {
      notChecked.push({ site: policyId, reason: `${name}: policy body is not a single boolean return` });
    } else if (returns[0]!.normalized === null) {
      notChecked.push({ site: siteId(returns[0]!.loc), reason: `${name}: policy condition not normalised (${returns[0]!.unsupported ?? "unsupported"})` });
    } else {
      body = returns[0]!;
    }
  }
  const bodyNode = body?.normalized ?? null;
  const fields = sortBytes([...new Set(pc.fields ?? body?.fieldReads ?? [])]);

  // Handlers.
  const handlers: PolicyHandler[] = [];
  const seenHandler = new Set<string>();
  for (const u of usedByEntries(pc)) {
    const globbed = picomatch.scan(u.file).isGlob || picomatch.scan(u.symbol).isGlob;
    let matched: FunctionFact[];
    if (!globbed) {
      const f = fnById.get(u.ref);
      matched = f ? [f] : [];
    } else {
      const mf = picomatch(u.file, { dot: true });
      const ms = picomatch(u.symbol, { dot: true });
      matched = facts.functions
        .filter((f) => mf(f.file) && ms(f.id.slice(f.file.length + 1)))
        .sort((a, b) => byteCompare(a.id, b.id));
    }
    if (matched.length === 0) {
      notChecked.push({ site: u.ref, reason: `${name}: used_by ${globbed ? "pattern matched no handler" : "handler not found"}` });
      continue;
    }
    for (const f of matched) {
      if (seenHandler.has(f.id) || f.id === policyId) continue;
      seenHandler.add(f.id);
      const label = u.label ?? f.id.slice(f.file.length + 1);
      handlers.push({ label, ref: u.ref, fn: f, delegation: fn ? delegationPath(f.id, policyId, facts.calls, fnById, inSource) : null, sites: [] });
    }
  }

  // Decision sites.
  const sites: PolicySite[] = [];
  if (bodyNode && body) {
    const neg = negate(bodyNode);
    const bodyAtoms = new Set(body.atoms);
    const fieldKeys = new Set(fields.map(fieldKey));
    for (const c of [...facts.conditions].sort(cmpCond)) {
      if (!inSource(c.loc.file)) continue;
      const isBody = c.id === body.id;
      const related = isBody || c.atoms.some((a) => bodyAtoms.has(a)) || c.fieldReads.some((f) => fieldKeys.has(fieldKey(f)));
      if (!related) continue;
      if (c.normalized === null) {
        notChecked.push({ site: siteId(c.loc), reason: `${name}: condition not normalised (${c.unsupported ?? "unsupported"})` });
        continue;
      }
      let polarity: PolicySite["polarity"] | null = null;
      if (isBody) polarity = "same";
      else {
        const same = equivalent(c.normalized, bodyNode);
        const opp = same === true ? false : equivalent(c.normalized, neg);
        if (same === "too-many-atoms" || opp === "too-many-atoms") {
          notChecked.push({ site: siteId(c.loc), reason: `${name}: more than ${ATOM_CAP} atoms` });
          continue;
        }
        polarity = same ? "same" : opp ? "negated" : null;
      }
      if (polarity === null) continue;
      let role: SiteRole = "outside";
      let handler: string | undefined;
      let owner: (typeof handlers)[number] | undefined;
      if (within(c.inFunction, policyId)) role = "policy";
      else {
        owner = handlers.find((x) => within(c.inFunction, x.fn.id));
        if (owner) {
          role = "handler";
          handler = owner.label;
        }
      }
      const site: PolicySite = {
        cond: c,
        site: siteId(c.loc),
        polarity,
        role,
        symbolPath: c.inFunction ?? `${c.loc.file}#<module>`,
        ...(handler !== undefined ? { handler } : {}),
      };
      sites.push(site);
      if (owner) owner.sites.push(site);
    }
  }
  const copies = sites.filter((s) => s.role !== "policy");
  const canonicalSite = sites.find((s) => s.role === "policy" && s.cond.id === body?.id) ?? null;

  return {
    policy: name,
    config: pc,
    policyId,
    fn,
    body,
    bodyNode,
    fields,
    handlers,
    sites,
    copies,
    editSites: 1 + copies.length,
    canonicalSite,
    notChecked,
    calls: facts.calls,
  };
}

/**
 * Shortest call path handler → … → policy over resolved CallFacts, at most MAX_HOPS calls.
 * Calls from functions nested in a caller count as the caller's. Intermediate functions must be in source.
 * Ties: callees in byte order, so the path is deterministic.
 */
function delegationPath(
  from: string,
  policyId: string,
  calls: readonly CallFact[],
  fnById: ReadonlyMap<string, FunctionFact>,
  inSource: (file: string) => boolean,
): string[] | null {
  const calleesOf = (caller: string): string[] =>
    sortBytes([...new Set(calls.filter((c) => c.resolved && within(c.from, caller)).map((c) => c.callee))]);
  let frontier: string[][] = [[from]];
  const visited = new Set([from]);
  for (let hop = 1; hop <= MAX_HOPS; hop++) {
    const next: string[][] = [];
    for (const path of frontier) {
      for (const callee of calleesOf(path[path.length - 1]!)) {
        if (callee === policyId) return [...path, callee];
        if (visited.has(callee)) continue;
        const f = fnById.get(callee);
        if (!f || !inSource(f.file)) continue;
        visited.add(callee);
        next.push([...path, callee]);
      }
    }
    frontier = next;
  }
  return null;
}
