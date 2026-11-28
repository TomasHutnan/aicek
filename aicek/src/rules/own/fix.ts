/**
 * Generated fixes for CHG-002 / DUP-001 (rules.md#rule-interface). Deterministic, no LLM: from the AST,
 * replace the copied condition node by a call to the policy and make sure the file imports it.
 *
 * - polarity "same":    `<cond>` → `canDispatch(<subject>)`
 * - polarity "negated": `<cond>` → `!canDispatch(<subject>)`
 * - the subject is the receiver the condition's field reads hang off (ConditionFact.subject, as the probe binds it);
 * - the import goes after the file's last import (or extends an existing import of the policy file), with the
 *   relative path, extension and quote style of the file's other imports (`.js` by default).
 *
 * No subject, a policy with other than one parameter, a name clash or an unlocatable node give the
 * message-only fallback and no edits (never a guess).
 */
import { posix } from "node:path";
import { Node, Project, ts, type ImportDeclaration, type SourceFile } from "ts-morph";
import { policySymbol } from "../../config/schema.js";
import { locateCondition, subjectText } from "../../facts/site.js";
import type { FixEdit } from "../../types.js";
import type { PolicySite, PolicySites } from "./policy.js";

export interface GeneratedFix {
  fix: string;
  edits?: FixEdit[];
}

/** Message-only fix, when no code fix can be derived. */
export function fallbackFix(policy: string): string {
  return `call ${policy}(…) instead of repeating its condition`;
}

const projects = new Map<string, Project>();

export function sourceFileOf(dir: string, file: string): SourceFile | undefined {
  let project = projects.get(dir);
  if (!project) {
    project = new Project({
      skipAddingFilesFromTsConfig: true,
      useInMemoryFileSystem: false,
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.NodeNext, moduleResolution: ts.ModuleResolutionKind.NodeNext, noEmit: true },
    });
    projects.set(dir, project);
  }
  const abs = posix.join(dir.split("\\").join("/"), file);
  const known = project.getSourceFile(abs);
  if (known) {
    known.refreshFromFileSystemSync();
    return known;
  }
  try {
    return project.addSourceFileAtPath(abs);
  } catch {
    return undefined;
  }
}

const EXT = /\.[cm]?[jt]sx?$/;
const stripExt = (p: string): string => p.replace(EXT, "");

/** Extension style of the file's relative imports: ".js" (default), ".ts" or "" (extensionless). */
export function extensionStyle(imports: readonly ImportDeclaration[]): string {
  const rel = imports.map((d) => d.getModuleSpecifierValue()).filter((s) => s.startsWith("."));
  const ext = rel.map((s) => /\.(js|ts)$/.exec(s)?.[1]);
  if (ext.includes("js")) return ".js";
  if (ext.includes("ts")) return ".ts";
  if (rel.length > 0 && ext.every((e) => e === undefined)) return "";
  return ".js";
}

/** Local name the file already imports the policy under, if any. */
function importedAs(sf: SourceFile, file: string, policyFile: string, symbol: string): string | undefined {
  const target = stripExt(policyFile);
  for (const d of sf.getImportDeclarations()) {
    const spec = d.getModuleSpecifierValue();
    if (d.isTypeOnly() || !spec.startsWith(".") || stripExt(posix.normalize(posix.join(posix.dirname(file), spec))) !== target) continue;
    const hit = d.getNamedImports().find((n) => n.getName() === symbol && !n.isTypeOnly());
    if (hit) return (hit.getAliasNode() ?? hit.getNameNode()).getText();
  }
  return undefined;
}

/**
 * True when a value named like the callee is visible at the node and is not the policy import itself:
 * a parameter, local, catch or loop variable of any enclosing scope, or a top-level declaration.
 * Then the generated call would not reach the policy.
 */
function shadowed(node: Node, symbol: string, imported: string | undefined): boolean {
  const name = imported ?? symbol;
  return node
    .getSymbolsInScope(ts.SymbolFlags.Value)
    .some((s) => s.getName() === name && !s.getDeclarations().every((d) => Node.isImportSpecifier(d) && imported !== undefined));
}

/** Top-level names the file already binds (imports and declarations). */
function boundNames(sf: SourceFile): Set<string> {
  const names = new Set<string>();
  for (const d of sf.getImportDeclarations()) {
    const def = d.getDefaultImport();
    if (def) names.add(def.getText());
    const ns = d.getNamespaceImport();
    if (ns) names.add(ns.getText());
    for (const n of d.getNamedImports()) names.add((n.getAliasNode() ?? n.getNameNode()).getText());
  }
  for (const s of sf.getStatements()) {
    if (Node.isVariableStatement(s)) for (const v of s.getDeclarations()) names.add(v.getName());
    else if (Node.isFunctionDeclaration(s) || Node.isClassDeclaration(s) || Node.isEnumDeclaration(s) || Node.isInterfaceDeclaration(s) || Node.isTypeAliasDeclaration(s)) {
      const n = s.getName();
      if (n) names.add(n);
    }
  }
  return names;
}

function pos(sf: SourceFile, offset: number): { line: number; column: number } {
  const p = sf.getLineAndColumnAtPos(offset);
  return { line: p.line, column: p.column };
}

/** The import part of the fix: the callee name and the edit that makes it available (none when imported already). */
function importPlan(sf: SourceFile, file: string, policyFile: string, symbol: string): { callee: string; edit?: FixEdit } | null {
  const decls = sf.getImportDeclarations();
  const target = stripExt(policyFile);
  const same = decls.filter((d) => {
    const spec = d.getModuleSpecifierValue();
    return spec.startsWith(".") && stripExt(posix.normalize(posix.join(posix.dirname(file), spec))) === target;
  });
  for (const d of same) {
    if (d.isTypeOnly()) continue;
    const hit = d.getNamedImports().find((n) => n.getName() === symbol && !n.isTypeOnly());
    if (hit) return { callee: (hit.getAliasNode() ?? hit.getNameNode()).getText() };
  }
  if (boundNames(sf).has(symbol)) return null;
  const extend = same.find((d) => !d.isTypeOnly() && d.getNamedImports().length > 0);
  if (extend) {
    const last = extend.getNamedImports().at(-1)!;
    const at = pos(sf, last.getEnd());
    return { callee: symbol, edit: { file, ...at, endLine: at.line, endColumn: at.column, replacement: `, ${symbol}` } };
  }
  let rel = posix.relative(posix.dirname(file), target);
  if (!rel.startsWith(".")) rel = `./${rel}`;
  const spec = rel + extensionStyle(decls);
  const first = decls[0];
  const quote = first ? first.getModuleSpecifier().getText()[0]! : '"';
  const semi = first ? first.getText().endsWith(";") : true;
  const line = `import { ${symbol} } from ${quote}${spec}${quote}${semi ? ";" : ""}`;
  const last = decls.at(-1);
  if (last) {
    const at = pos(sf, last.getEnd());
    return { callee: symbol, edit: { file, ...at, endLine: at.line, endColumn: at.column, replacement: `\n${line}` } };
  }
  if (sf.getFullText().startsWith("#!")) return null;
  return { callee: symbol, edit: { file, line: 1, column: 1, endLine: 1, endColumn: 1, replacement: `${line}\n${sf.getFullText().length > 0 ? "\n" : ""}` } };
}

/** The fixed source line(s) the condition spans, after the edit, without the first line's indentation. */
function fixedLines(sf: SourceFile, start: number, end: number, replacement: string): string {
  const text = sf.getFullText();
  const from = text.lastIndexOf("\n", start - 1) + 1;
  const nl = text.indexOf("\n", end);
  const to = nl < 0 ? text.length : nl;
  const lines = (text.slice(from, start) + replacement + text.slice(end, to)).split("\n").map((l) => l.replace(/\r$/, ""));
  const indent = /^\s*/.exec(lines[0]!)![0];
  return lines.map((l) => (l.startsWith(indent) ? l.slice(indent.length) : l.trimStart())).join("\n");
}

/** The generated fix for one decision site (CHG-002 inline copy or DUP-001 copy). `dir` = the head snapshot. */
export function generateFix(dir: string | undefined, p: PolicySites, s: PolicySite): GeneratedFix {
  const fallback: GeneratedFix = { fix: fallbackFix(p.policy) };
  const subject = s.cond.subject;
  if (dir === undefined || subject === null || !p.fn || p.fn.params.length !== 1) return fallback;
  const file = s.cond.loc.file;
  const sf = sourceFileOf(dir, file);
  if (!sf) return fallback;
  const loc = locateCondition(sf, s.cond.loc.line, s.cond.loc.column);
  if (!loc || loc.node.getText() !== s.cond.text) return fallback;
  if (shadowed(loc.node, policySymbol(p.policy, p.config), importedAs(sf, file, p.config.file, policySymbol(p.policy, p.config)))) return fallback;
  const plan = importPlan(sf, file, p.config.file, policySymbol(p.policy, p.config));
  if (!plan) return fallback;

  const node = loc.node;
  const replacement = `${s.polarity === "negated" ? "!" : ""}${plan.callee}(${subjectText(node, subject)})`;
  const start = node.getStart();
  const end = node.getEnd();
  const a = pos(sf, start);
  const b = pos(sf, end);
  const edits: FixEdit[] = [{ file, line: a.line, column: a.column, endLine: b.line, endColumn: b.column, replacement }];
  if (plan.edit) edits.unshift(plan.edit);
  edits.sort((x, y) => x.line - y.line || x.column - y.column);
  return { fix: fixedLines(sf, start, end, replacement), edits };
}
