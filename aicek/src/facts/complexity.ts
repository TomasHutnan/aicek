/**
 * McCabe cyclomatic complexity (types.ts FunctionFact.complexity):
 * 1 + if, ?:, case, loops (for, for-in, for-of, while, do), catch, &&, ||, ?? (and their `=` forms).
 * `default:` is not a branch. Nested functions for which `isSeparate` is true are skipped
 * (they get their own number); anonymous callbacks count towards the enclosing function.
 */
import { Node, SyntaxKind } from "ts-morph";
import { isFunctionNode } from "./ast.js";

const BRANCH_OPS = new Set<SyntaxKind>([
  SyntaxKind.AmpersandAmpersandToken,
  SyntaxKind.BarBarToken,
  SyntaxKind.QuestionQuestionToken,
  SyntaxKind.AmpersandAmpersandEqualsToken,
  SyntaxKind.BarBarEqualsToken,
  SyntaxKind.QuestionQuestionEqualsToken,
]);

export function isBranch(n: Node): boolean {
  switch (n.getKind()) {
    case SyntaxKind.IfStatement:
    case SyntaxKind.ConditionalExpression:
    case SyntaxKind.CaseClause:
    case SyntaxKind.ForStatement:
    case SyntaxKind.ForInStatement:
    case SyntaxKind.ForOfStatement:
    case SyntaxKind.WhileStatement:
    case SyntaxKind.DoStatement:
    case SyntaxKind.CatchClause:
      return true;
    case SyntaxKind.BinaryExpression:
      return BRANCH_OPS.has((n as import("ts-morph").BinaryExpression).getOperatorToken().getKind());
    default:
      return false;
  }
}

export function complexity(fn: Node, isSeparate: (n: Node) => boolean = () => false): number {
  let count = 1;
  fn.forEachDescendant((d, trav) => {
    if (isFunctionNode(d) && isSeparate(d)) {
      trav.skip();
      return undefined;
    }
    if (isBranch(d)) count++;
    return undefined;
  });
  return count;
}
