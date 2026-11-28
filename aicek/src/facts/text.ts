/**
 * Formatting-insensitive renderings of AST nodes.
 * - `compactText`: tokens joined without layout (assertion text, unresolved callee text).
 * - `structuralText`: a kind-tagged tree dump with optional identifier renaming (bodyHash input).
 * Both ignore whitespace, comments, quote style, semicolons and trailing commas.
 */
import { createHash } from "node:crypto";
import { ts, type Node } from "ts-morph";

const SK = ts.SyntaxKind;

function isJsDoc(kind: ts.SyntaxKind): boolean {
  return kind >= SK.FirstJSDocNode && kind <= SK.LastJSDocNode;
}

function isLeaf(n: ts.Node, sf: ts.SourceFile): boolean {
  return n.getChildCount(sf) === 0;
}

/** Literal tokens rendered independent of quote style and numeric spelling. */
function literalToken(n: ts.Node, sf: ts.SourceFile): string | null {
  switch (n.kind) {
    case SK.StringLiteral:
    case SK.NoSubstitutionTemplateLiteral:
      return JSON.stringify((n as ts.StringLiteral).text);
    case SK.NumericLiteral: {
      const v = Number((n as ts.NumericLiteral).text);
      return Number.isFinite(v) ? String(v) : n.getText(sf);
    }
    default:
      return null;
  }
}

const WORDY = /[A-Za-z0-9_$]/;

/** Tokens of `node` joined with a space only where two word tokens would otherwise merge. */
export function compactText(node: Node): string {
  const sf = node.getSourceFile().compilerNode;
  const tokens: string[] = [];
  const visit = (n: ts.Node): void => {
    if (isJsDoc(n.kind)) return;
    if (isLeaf(n, sf)) {
      if (n.kind === SK.EndOfFileToken) return;
      tokens.push(literalToken(n, sf) ?? n.getText(sf));
      return;
    }
    for (const c of n.getChildren(sf)) visit(c);
  };
  visit(node.compilerNode);
  let out = "";
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]!;
    const next = tokens[i + 1];
    if (t === ";") continue;
    if (t === "," && (next === ")" || next === "]" || next === "}" || next === undefined)) continue;
    const prev = out.at(-1);
    if (prev !== undefined && WORDY.test(prev) && WORDY.test(t[0] ?? "")) out += " ";
    out += t;
  }
  return out;
}

/** Punctuation that the tree structure already encodes. */
const DROPPED = new Set<ts.SyntaxKind>([
  SK.OpenParenToken, SK.CloseParenToken, SK.OpenBraceToken, SK.CloseBraceToken,
  SK.OpenBracketToken, SK.CloseBracketToken, SK.CommaToken, SK.SemicolonToken, SK.EndOfFileToken,
]);

/**
 * Kind-tagged dump of `node`. Redundant parentheses are unwrapped, so a reformat that adds or
 * removes them, changes quotes, semicolons or trailing commas gives the same text.
 * `rename` may replace an identifier's text (positional local renaming).
 */
export function structuralText(node: Node, rename?: (id: ts.Identifier) => string | undefined): string {
  const sf = node.getSourceFile().compilerNode;
  const parts: string[] = [];
  const visit = (n: ts.Node): void => {
    if (isJsDoc(n.kind)) return;
    if (n.kind === SK.ParenthesizedExpression) {
      visit((n as ts.ParenthesizedExpression).expression);
      return;
    }
    if (isLeaf(n, sf)) {
      if (DROPPED.has(n.kind)) return;
      if (n.kind === SK.Identifier || n.kind === SK.PrivateIdentifier) {
        parts.push((rename && n.kind === SK.Identifier ? rename(n as ts.Identifier) : undefined) ?? n.getText(sf));
        return;
      }
      parts.push(literalToken(n, sf) ?? n.getText(sf));
      return;
    }
    if (n.kind === SK.SyntaxList) {
      parts.push("[");
      for (const c of n.getChildren(sf)) visit(c);
      parts.push("]");
      return;
    }
    parts.push(`${SK[n.kind]}(`);
    for (const c of n.getChildren(sf)) visit(c);
    parts.push(")");
  };
  visit(node.compilerNode);
  return parts.join(" ");
}

export function sha256(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}
