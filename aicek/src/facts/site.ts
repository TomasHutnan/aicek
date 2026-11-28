/**
 * Pure ts-morph helpers shared by the probe (CHG-003 injection) and the fix generator (rules/own/fix.ts):
 * find the condition node of a decision site and bind its subject the way the probe does.
 */
import { Node, type SourceFile, type ts } from "ts-morph";
import { conditionSite, otherSite } from "./conditions.js";
import { compactText } from "./text.js";
import type { CondContext } from "../types.js";

export interface Located {
  node: Node;
  context: CondContext;
}

/** The condition node that starts at (line, column) (1-based), found the way the fact extractor finds sites. */
export function locateCondition(sf: SourceFile, line: number, column: number): Located | undefined {
  let pos: number;
  try {
    pos = sf.compilerNode.getPositionOfLineAndCharacter(line - 1, column - 1);
  } catch {
    return undefined;
  }
  const captured = new Set<ts.Node>();
  let found: Located | undefined;
  sf.forEachDescendant((node, traversal) => {
    if (found) return traversal.stop();
    const s = conditionSite(node) ?? otherSite(node, captured);
    if (!s) return undefined;
    captured.add(s.expr.compilerNode);
    if (s.expr.getStart() === pos) found = { node: s.expr, context: s.context };
    return undefined;
  });
  return found;
}

/** True when the condition reads a binding of a destructured parameter (`({ ready, hold }: Order) => …`). */
export function readsDestructuredParam(cond: Node): boolean {
  const ids = [cond, ...cond.getDescendants()].filter(Node.isIdentifier);
  return ids.some((id) =>
    (id.getSymbol()?.getDeclarations() ?? []).some((d) => {
      if (!Node.isBindingElement(d)) return false;
      const holder = d.getParentWhile((p) => Node.isBindingElement(p) || Node.isObjectBindingPattern(p) || Node.isArrayBindingPattern(p));
      return holder !== undefined && Node.isParameterDeclaration(holder.getParent());
    }),
  );
}

/** The subject as written in the source (`a ?? b`), given the normaliser's compact form (`a??b`). */
export function subjectText(cond: Node, compact: string): string {
  for (const n of [cond, ...cond.getDescendants()]) {
    if (n.getText() === compact) return compact;
    if (Node.isExpression(n) && compactText(n) === compact) return n.getText();
  }
  return compact;
}
