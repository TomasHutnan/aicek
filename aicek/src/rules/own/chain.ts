/**
 * Re-tests of one decision (rules.md, "chains"): in `if (a) … else if (!a) …` or `a ? x : !a ? y : z`
 * the later test repeats the earlier one, so a condition equivalent to an earlier test of the same chain
 * (or to its negation) is the same site, not a second copy. Separate `if` statements are separate sites.
 * Only the else spine is a chain: `a ? (c ? 1 : 2) : (c ? 3 : 4)` has two separate tests of `c`.
 */
import { Node } from "ts-morph";
import { locateCondition } from "../../facts/site.js";
import type { ConditionFact } from "../../types.js";
import { sourceFileOf } from "./fix.js";

/**
 * Chain key per condition id: conditions sharing a key sit in one if / else-if chain or one ternary chain.
 * A condition outside any chain, or one that can't be located again, gets its own key.
 */
export function chainKeys(dir: string | undefined, conds: readonly ConditionFact[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const c of conds) {
    let key = c.id;
    const sf = dir === undefined ? undefined : sourceFileOf(dir, c.loc.file);
    const loc = sf ? locateCondition(sf, c.loc.line, c.loc.column) : undefined;
    if (sf && loc) {
      let head: Node | undefined;
      const parent = loc.node.getParent();
      if (Node.isIfStatement(parent) && parent.getExpression() === loc.node) {
        let cur = parent;
        for (let up = cur.getParent(); Node.isIfStatement(up) && up.getElseStatement() === cur; up = cur.getParent()) cur = up;
        head = cur;
      } else if (Node.isConditionalExpression(parent) && parent.getCondition() === loc.node) {
        let cur = parent;
        for (let up = cur.getParent(); Node.isConditionalExpression(up) && up.getWhenFalse() === cur; up = cur.getParent()) cur = up;
        head = cur;
      }
      if (head) key = `${c.loc.file}#chain@${head.getStart()}`;
    }
    out.set(c.id, key);
  }
  return out;
}

/** Groups items by chain key, keeping source order: the first of a group is the leader, the rest are its re-tests. */
export function groupByChain<T>(items: readonly T[], cond: (t: T) => ConditionFact, keys: ReadonlyMap<string, string>): T[][] {
  const groups = new Map<string, T[]>();
  for (const it of items) {
    const k = keys.get(cond(it).id) ?? cond(it).id;
    const g = groups.get(k);
    if (g) g.push(it);
    else groups.set(k, [it]);
  }
  return [...groups.values()];
}
