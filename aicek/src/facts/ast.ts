import { Node, SyntaxKind } from "ts-morph";

/** Any function-like node with a body (ts-morph's isFunctionLikeDeclaration misses FunctionExpression). */
export function isFunctionNode(n: Node | undefined): boolean {
  switch (n?.getKind()) {
    case SyntaxKind.ArrowFunction:
    case SyntaxKind.FunctionExpression:
    case SyntaxKind.FunctionDeclaration:
    case SyntaxKind.MethodDeclaration:
    case SyntaxKind.Constructor:
    case SyntaxKind.GetAccessor:
    case SyntaxKind.SetAccessor:
      return true;
    default:
      return false;
  }
}
