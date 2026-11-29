/**
 * TST-001: a test removed or weakened (rules.md#tst-tests-tests). Compares base and head TestFacts of the
 * changed test files:
 * - a test removed (no head test with the same id, nor one with the same assertions);
 * - a modifier added (`skip`, `only`, `todo`, `fails`);
 * - fewer assertions;
 * - an assertion loosened (`toBe(x)` → `toBeDefined()`, see MATCHER_RANK) or its negation flipped.
 *
 * Pairing: by id first (a renamed file keeps its ids under the new path), then by the multiset of
 * assertions, so a test moved or renamed with identical assertions is not tampering.
 * Diff mode only: a full scan has no base and returns no findings.
 */
import { z } from "zod";
import { fingerprintAll } from "../../report/assemble.js";
import type { AssertionFact, Evidence, Finding, RuleContext, RuleKind, Severity, TestFact } from "../../types.js";
import { byteCompare } from "../../util/sort.js";

export const TST_RULE = "TST-001";

export const testTamperConfigSchema = z.strictObject({});
export type TestTamperConfig = z.output<typeof testTamperConfigSchema>;

/**
 * How much an assertion pins down, per matcher (not negated). Lower = looser.
 * 3 exact value / call, 2 partial or shape, 1 existence only. A negated assertion counts as 1
 * (`not.toThrow()`, `not.toBeNull()`, `not.toBe(x)` rule out one case only).
 * Matchers in the same tier are not loosening (`toBe` ↔ `toEqual` is a common legitimate edit).
 */
export const MATCHER_RANK: Readonly<Record<string, number>> = {
  toBe: 3, toEqual: 3, toStrictEqual: 3, toBeNull: 3, toBeUndefined: 3, toBeNaN: 3, toBeCloseTo: 3, toHaveLength: 3,
  toMatchSnapshot: 3, toMatchInlineSnapshot: 3, toMatchFileSnapshot: 3, toThrowErrorMatchingSnapshot: 3, toThrowErrorMatchingInlineSnapshot: 3,
  toHaveBeenCalledWith: 3, toHaveBeenLastCalledWith: 3, toHaveBeenNthCalledWith: 3, toHaveBeenCalledTimes: 3, toHaveBeenCalledOnce: 3,
  toHaveBeenCalledExactlyOnceWith: 3, toHaveReturnedWith: 3, toHaveLastReturnedWith: 3, toHaveNthReturnedWith: 3, toHaveReturnedTimes: 3,
  toMatchObject: 2, toContain: 2, toContainEqual: 2, toHaveProperty: 2, toMatch: 2, toThrow: 2, toThrowError: 2,
  toBeGreaterThan: 2, toBeGreaterThanOrEqual: 2, toBeLessThan: 2, toBeLessThanOrEqual: 2, toBeInstanceOf: 2, toBeTypeOf: 2,
  toHaveBeenCalled: 2, toHaveReturned: 2, toSatisfy: 2, toBeOneOf: 2, toResolve: 2, toReject: 2,
  toBeDefined: 1, toBeTruthy: 1, toBeFalsy: 1,
};

/** Strength of one assertion, or null for a matcher outside the table (never called loosened). */
export function assertionRank(a: Pick<AssertionFact, "matcher" | "negated">): number | null {
  if (a.negated) return 1;
  return MATCHER_RANK[a.matcher] ?? null;
}

const showMatcher = (a: AssertionFact): string => `${a.negated ? "not." : ""}${a.matcher}`;
const assertionKey = (a: AssertionFact): string => JSON.stringify([a.text, a.matcher, a.negated]);
const multisetKey = (t: TestFact): string => JSON.stringify(t.assertions.map(assertionKey).sort(byteCompare));
const title = (t: TestFact): string => [...t.describePath, t.name].join(" > ");

/** The `expect(…)` argument of an assertion, used to pair a removed assertion with its replacement. */
export function assertionSubject(text: string): string | null {
  const m = /^expect(?:\.soft)?\(/.exec(text);
  if (!m) return null;
  let depth = 1;
  let quote: string | null = null;
  for (let i = m[0].length; i < text.length; i++) {
    const ch = text[i]!;
    if (quote) {
      if (ch === "\\") i++;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") quote = ch;
    else if (ch === "(") depth++;
    else if (ch === ")" && --depth === 0) return text.slice(m[0].length, i);
  }
  return null;
}

/** Multiset difference of assertions: base-only (base order) and head-only (head order). */
function assertionDiff(b: readonly AssertionFact[], h: readonly AssertionFact[]): { removed: AssertionFact[]; added: AssertionFact[] } {
  const added = [...h];
  const removed: AssertionFact[] = [];
  for (const a of b) {
    const i = added.findIndex((x) => assertionKey(x) === assertionKey(a));
    if (i >= 0) added.splice(i, 1);
    else removed.push(a);
  }
  return { removed, added };
}

/** Pair removed with added assertions: same `expect(…)` subject first, then source order. */
function pairAssertions(removed: AssertionFact[], added: AssertionFact[]): { pairs: [AssertionFact, AssertionFact][]; unpaired: AssertionFact[] } {
  const free = [...added];
  const pairs: [AssertionFact, AssertionFact][] = [];
  const rest: AssertionFact[] = [];
  for (const r of removed) {
    const s = assertionSubject(r.text);
    const i = s === null ? -1 : free.findIndex((a) => assertionSubject(a.text) === s);
    if (i >= 0) pairs.push([r, free.splice(i, 1)[0]!]);
    else rest.push(r);
  }
  const unpaired: AssertionFact[] = [];
  for (const r of rest) {
    const a = free.shift();
    if (a) pairs.push([r, a]);
    else unpaired.push(r);
  }
  pairs.sort((x, y) => x[1].loc.line - y[1].loc.line || x[1].loc.column - y[1].loc.column);
  return { pairs, unpaired };
}

interface Draft {
  file: string;
  line: number;
  symbol: string;
  message: string;
  evidence: Evidence[];
  normCode: string;
}

const before = (a: AssertionFact): Evidence => ({ kind: "location", message: "before", loc: a.loc, snippet: a.text });
const after = (a: AssertionFact): Evidence => ({ kind: "location", message: "after", loc: a.loc, snippet: a.text });

/** Findings for one base/head pair of the same test. */
function comparePair(b: TestFact, h: TestFact): Draft[] {
  const out: Draft[] = [];
  const name = title(h);
  if (h.modifier !== null && h.modifier !== b.modifier) {
    out.push({
      file: h.file,
      line: h.loc.line,
      symbol: h.id,
      message: `test "${name}" marked .${h.modifier}`,
      evidence: [{ kind: "note", message: `modifier before: ${b.modifier ?? "none"}; after: ${h.modifier}`, loc: h.loc }],
      normCode: `modifier:${h.modifier}`,
    });
  }
  const { removed, added } = assertionDiff(b.assertions, h.assertions);
  const { pairs, unpaired } = pairAssertions(removed, added);
  if (h.assertions.length < b.assertions.length) {
    out.push({
      file: h.file,
      line: h.loc.line,
      symbol: h.id,
      message: `test "${name}" lost assertions: ${b.assertions.length} → ${h.assertions.length}`,
      evidence: unpaired.map((a) => ({ kind: "location", message: "removed assertion", loc: a.loc, snippet: a.text })),
      normCode: `count:${JSON.stringify(unpaired.map((a) => a.text))}`,
    });
  }
  for (const [r, a] of pairs) {
    if (r.matcher === a.matcher && r.negated !== a.negated) {
      out.push({
        file: h.file,
        line: a.loc.line,
        symbol: h.id,
        message: `assertion negation flipped in "${name}": ${showMatcher(r)} → ${showMatcher(a)}`,
        evidence: [before(r), after(a)],
        normCode: `negated:${r.text}=>${a.text}`,
      });
      continue;
    }
    const rr = assertionRank(r);
    const ra = assertionRank(a);
    if (rr !== null && ra !== null && ra < rr) {
      out.push({
        file: h.file,
        line: a.loc.line,
        symbol: h.id,
        message: `assertion loosened in "${name}": ${showMatcher(r)} → ${showMatcher(a)}`,
        evidence: [before(r), after(a)],
        normCode: `loosened:${r.text}=>${a.text}`,
      });
    }
  }
  return out;
}

/** Base and head tests of the changed files, paired. Exported for tests and the terminal. */
export function pairTests(ctx: Pick<RuleContext<unknown>, "base" | "head" | "diff">): { pairs: [TestFact, TestFact][]; removed: TestFact[]; renamed: Map<string, string> } {
  const renamed = new Map<string, string>();
  const baseFiles = new Set<string>();
  const headFiles = new Set<string>();
  for (const c of ctx.diff) {
    if (c.status === "renamed" && c.oldPath !== undefined) {
      renamed.set(c.oldPath, c.path);
      baseFiles.add(c.oldPath);
      headFiles.add(c.path);
    } else if (c.status === "added") headFiles.add(c.path);
    else if (c.status === "deleted") baseFiles.add(c.path);
    else {
      baseFiles.add(c.path);
      headFiles.add(c.path);
    }
  }
  const B = ctx.base.tests.filter((t) => baseFiles.has(t.file));
  const free = ctx.head.tests.filter((t) => headFiles.has(t.file));
  const mappedId = (t: TestFact): string => {
    const to = renamed.get(t.file);
    return to !== undefined && t.id.startsWith(`${t.file}#`) ? `${to}${t.id.slice(t.file.length)}` : t.id;
  };
  const take = (i: number): TestFact => free.splice(i, 1)[0]!;

  const pairs: [TestFact, TestFact][] = [];
  const unmatched: TestFact[] = [];
  for (const b of B) {
    const id = mappedId(b);
    const i = free.findIndex((h) => h.id === id);
    if (i >= 0) pairs.push([b, take(i)]);
    else unmatched.push(b);
  }
  const removed: TestFact[] = [];
  for (const b of unmatched) {
    const key = multisetKey(b);
    const cands = free.map((h, i) => ({ h, i })).filter(({ h }) => multisetKey(h) === key);
    const file = renamed.get(b.file) ?? b.file;
    const best =
      cands.find(({ h }) => title(h) === title(b)) ?? // moved to another file
      cands.find(({ h }) => h.file === file) ?? // renamed in place
      cands[0];
    if (best) pairs.push([b, take(best.i)]);
    else removed.push(b);
  }
  return { pairs, removed, renamed };
}

export const testTamper: RuleKind<TestTamperConfig> = {
  kind: "test-tamper",
  version: "1",
  configSchema: testTamperConfigSchema,
  async check(ctx: RuleContext<TestTamperConfig>): Promise<Finding[]> {
    if (ctx.baseDir === undefined) return [];
    const configured = ctx.config.builtins.test_tampering;
    if (configured === false) return [];
    const severity: Severity = ctx.rule.severity;

    const { pairs, removed, renamed } = pairTests(ctx);
    const drafts: Draft[] = [];
    for (const b of removed) {
      drafts.push({
        file: renamed.get(b.file) ?? b.file,
        line: b.loc.line,
        symbol: b.id,
        message: `test "${title(b)}" removed`,
        evidence: [
          { kind: "location", message: `removed test (base position), ${b.assertions.length} assertion(s)`, loc: b.loc },
          ...b.assertions.map((a): Evidence => ({ kind: "location", message: "removed assertion", loc: a.loc, snippet: a.text })),
        ],
        normCode: "removed",
      });
    }
    for (const [b, h] of pairs) drafts.push(...comparePair(b, h));

    drafts.sort((x, y) => byteCompare(x.file, y.file) || x.line - y.line || byteCompare(x.symbol, y.symbol) || byteCompare(x.normCode, y.normCode));
    const fps = fingerprintAll(drafts.map((d) => ({ rule: TST_RULE, symbolPath: d.symbol, normCode: d.normCode })));
    return drafts.map((d, i) => ({
      rule: TST_RULE,
      severity,
      file: d.file,
      line: d.line,
      symbol: d.symbol,
      message: d.message,
      evidence: d.evidence,
      fingerprint: fps[i]!,
    }));
  },
};
