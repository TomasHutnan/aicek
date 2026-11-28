/**
 * Semantics-preserving rewrites of a TypeScript file for `aicek perturb` (cli.md, determinism.md#two-hashes).
 * Each takes the source text and returns new text; none changes behaviour.
 */
import { Node, Project, SyntaxKind } from "ts-morph";

function parse(text: string, name: string) {
  const project = new Project({ useInMemoryFileSystem: true, skipAddingFilesFromTsConfig: true, compilerOptions: { allowJs: true, noLib: true } });
  return project.createSourceFile(name, text, { overwrite: true });
}

/** Re-indent with 4 spaces and move every opening brace of functions and blocks onto its own line (lines shift). */
export function reformat(text: string, name: string): string {
  const sf = parse(text, name);
  sf.formatText({
    indentSize: 4,
    tabSize: 4,
    convertTabsToSpaces: true,
    placeOpenBraceOnNewLineForFunctions: true,
    placeOpenBraceOnNewLineForControlBlocks: true,
  });
  return sf.getFullText();
}

/** Reverse the order of the top-level function declarations (they are hoisted, so behaviour is unchanged). */
export function reorderFunctions(text: string, name: string): string {
  const sf = parse(text, name);
  const stmts = sf.getStatements();
  const fns = stmts.filter((s) => Node.isFunctionDeclaration(s));
  if (fns.length < 2 || fns.some((f) => !f.hasBody())) return text;   // overloads: leave alone
  const full = (s: Node): string => text.slice(s.getFullStart(), s.getEnd());
  const reversed = fns.map(full).reverse();
  let i = 0;
  let out = text.slice(0, stmts[0]?.getFullStart() ?? 0);
  for (const s of stmts) out += Node.isFunctionDeclaration(s) ? (reversed[i++] ?? "") : full(s);
  return out + text.slice(stmts[stmts.length - 1]?.getEnd() ?? text.length);
}

const RENAME_SUFFIX = "_r";

/**
 * Rename every parameter and local variable (plain identifiers inside a function) to a fresh name
 * `<name>_r`, `<name>_r2`, ... that no identifier in the file uses, so nothing is captured or shadowed.
 * Constructor parameter properties (public/private/protected/readonly) are left alone: they are class members.
 */
export function renameLocals(text: string, name: string): string {
  const sf = parse(text, name);
  const isFn = (n: Node): boolean => Node.isFunctionLikeDeclaration(n) || Node.isArrowFunction(n) || Node.isFunctionExpression(n);
  const used = new Set(sf.getDescendantsOfKind(SyntaxKind.Identifier).map((i) => i.getText()));
  const renamed = new Set<string>();
  const fresh = (old: string): string => {
    let candidate = `${old}${RENAME_SUFFIX}`;
    for (let i = 2; used.has(candidate); i++) candidate = `${old}${RENAME_SUFFIX}${i}`;
    used.add(candidate);
    renamed.add(candidate);
    return candidate;
  };
  for (let guard = 0; guard < 1000; guard++) {
    const target = sf
      .getDescendants()
      .map((n) => {
        if (Node.isParameterDeclaration(n)) return n.getModifiers().length === 0 ? n.getNameNode() : undefined;
        return Node.isVariableDeclaration(n) && n.getFirstAncestor(isFn) !== undefined ? n.getNameNode() : undefined;
      })
      .find((id) => id !== undefined && Node.isIdentifier(id) && id.getText() !== "this" && !renamed.has(id.getText()));
    if (!target || !Node.isIdentifier(target)) break;
    target.rename(fresh(target.getText()), { usePrefixAndSuffixText: true });
  }
  return sf.getFullText();
}
