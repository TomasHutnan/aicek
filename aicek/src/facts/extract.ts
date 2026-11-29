/**
 * Fact extraction (architecture.md step 4): one ts-morph Project over a snapshot directory.
 * Reads files from disk (so imported types resolve), never emits, no network or clock.
 */
import { existsSync } from "node:fs";
import { relative, resolve, sep } from "node:path";
import { Node, Project, SyntaxKind, ts, type CallExpression, type SourceFile } from "ts-morph";
import type {
  AssertionFact, CallFact, ConditionFact, Facts, FunctionFact, ImportFact, Loc, TestFact, TestModifier,
} from "../types.js";
import { byteCompare, sortBytes } from "../util/sort.js";
import { isFunctionNode } from "./ast.js";
import { complexity } from "./complexity.js";
import { conditionSite, normalizeCondition, otherSite } from "./conditions.js";
import { compactText, sha256, structuralText } from "./text.js";
import { reportDetail } from "../util/progress.js";

export type SnapshotMeta = Facts["snapshot"];

const PARSED = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;

const DEFAULT_OPTIONS: ts.CompilerOptions = {
  target: ts.ScriptTarget.ES2022,
  module: ts.ModuleKind.NodeNext,
  moduleResolution: ts.ModuleResolutionKind.NodeNext,
  strict: true,
  skipLibCheck: true,
  allowJs: true,
};

function createProject(dir: string): Project {
  const tsConfigFilePath = resolve(dir, "tsconfig.json");
  const common = { skipAddingFilesFromTsConfig: true, compilerOptions: { noEmit: true, allowJs: true } };
  if (existsSync(tsConfigFilePath)) {
    try {
      return new Project({ ...common, tsConfigFilePath });
    } catch {
      // unreadable / extends a missing package: fall back to defaults
    }
  }
  return new Project({ ...common, compilerOptions: { ...DEFAULT_OPTIONS, noEmit: true } });
}

interface FnEntry {
  node: Node;
  id: string;
  name: string;
  nameNode: Node | undefined;
  exported: boolean;
}

interface FileIndex {
  rel: string;
  fns: FnEntry[];
  byNode: Map<ts.Node, FnEntry>;
}

function memberName(n: Node): string | undefined {
  const nameNode = (n as Node & { getNameNode?: () => Node | undefined }).getNameNode?.();
  if (!nameNode) return undefined;
  if (Node.isStringLiteral(nameNode) || Node.isNoSubstitutionTemplateLiteral(nameNode) || Node.isNumericLiteral(nameNode))
    return nameNode.getLiteralText();
  return compactText(nameNode);
}

/** Name of a function node and the node to locate it by, or undefined when anonymous. */
function functionName(fn: Node): { name: string; at: Node | undefined } | undefined {
  if (Node.isFunctionDeclaration(fn)) {
    const n = fn.getNameNode();
    return n ? { name: n.getText(), at: n } : { name: "default", at: fn.getFirstChildByKind(SyntaxKind.FunctionKeyword) };
  }
  if (Node.isConstructorDeclaration(fn)) return { name: "constructor", at: fn.getFirstChildByKind(SyntaxKind.ConstructorKeyword) };
  if (Node.isMethodDeclaration(fn) || Node.isGetAccessorDeclaration(fn) || Node.isSetAccessorDeclaration(fn)) {
    const name = memberName(fn);
    return name === undefined ? undefined : { name, at: fn.getNameNode() };
  }
  if (Node.isArrowFunction(fn) || Node.isFunctionExpression(fn)) {
    const p = fn.getParent();
    if ((Node.isVariableDeclaration(p) || Node.isPropertyDeclaration(p) || Node.isPropertyAssignment(p)) && p.getInitializer() === fn) {
      if (Node.isVariableDeclaration(p) && !Node.isIdentifier(p.getNameNode())) return undefined;
      const name = memberName(p);
      return name === undefined ? undefined : { name, at: p.getNameNode() };
    }
    if (Node.isExportAssignment(p)) return { name: "default", at: fn };
  }
  return undefined;
}

function isExportedDecl(n: Node): boolean {
  if (Node.isFunctionDeclaration(n) || Node.isClassDeclaration(n)) return n.isExported() || n.isDefaultExport();
  if (Node.isVariableDeclaration(n)) return n.getVariableStatement()?.isExported() ?? false;
  if (Node.isExportAssignment(n)) return true;
  return false;
}

/** Names every function in a file; `fn.id` = `${file}#outer.inner`, duplicates get `~2`, `~3`. */
function indexFile(sf: SourceFile, rel: string): FileIndex {
  const fns: FnEntry[] = [];
  const byNode = new Map<ts.Node, FnEntry>();
  const seen = new Map<string, number>();
  const walk = (node: Node, prefix: string[], exportCtx: boolean, topLevel: boolean): void => {
    if (isFunctionNode(node)) {
      const body = (node as Node & { getBody?: () => Node | undefined }).getBody?.();
      const named = body ? functionName(node) : undefined;
      if (named) {
        const path = [...prefix, named.name].join(".");
        const k = (seen.get(path) ?? 0) + 1;
        seen.set(path, k);
        const id = `${rel}#${k === 1 ? path : `${path}~${k}`}`;
        let exported = exportCtx;
        if (topLevel) {
          const p = node.getParent();
          exported = Node.isFunctionDeclaration(node) ? isExportedDecl(node) : p ? isExportedDecl(p) : false;
        }
        const entry: FnEntry = { node, id, name: named.name, nameNode: named.at, exported };
        fns.push(entry);
        byNode.set(node.compilerNode, entry);
        node.forEachChild((c) => walk(c, [...prefix, named.name], false, false));
        return;
      }
      node.forEachChild((c) => walk(c, prefix, false, false));
      return;
    }
    if (Node.isClassDeclaration(node) || Node.isClassExpression(node)) {
      let cname = node.getName();
      const p = node.getParent();
      if (!cname && Node.isVariableDeclaration(p)) cname = memberName(p);
      const exported = topLevel && (Node.isClassDeclaration(node) ? isExportedDecl(node) : p ? isExportedDecl(p) : false);
      node.forEachChild((c) => walk(c, [...prefix, cname ?? "<class>"], exported, false));
      return;
    }
    if (Node.isVariableDeclaration(node) && Node.isIdentifier(node.getNameNode())) {
      const init = node.getInitializer();
      if (init && Node.isObjectLiteralExpression(init)) {
        const exported = topLevel && isExportedDecl(node);
        init.forEachChild((c) => walk(c, [...prefix, node.getName()], exported, false));
        return;
      }
    }
    if (Node.isExportAssignment(node)) {
      const e = node.getExpression();
      if (Node.isObjectLiteralExpression(e)) {
        e.forEachChild((c) => walk(c, [...prefix, "default"], true, false));
        return;
      }
    }
    // Statements and declaration lists keep top-level status; everything else nests.
    const keepsTop =
      topLevel &&
      (Node.isSourceFile(node) || Node.isVariableStatement(node) || Node.isVariableDeclarationList(node) ||
        Node.isVariableDeclaration(node) || Node.isExportAssignment(node));
    node.forEachChild((c) => walk(c, prefix, keepsTop ? false : exportCtx, keepsTop));
  };
  walk(sf, [], false, true);
  return { rel, fns, byNode };
}

function cmpLoc(a: Loc, b: Loc): number {
  return byteCompare(a.file, b.file) || a.line - b.line || a.column - b.column;
}

class Extractor {
  readonly project: Project;
  private readonly root: string;
  private readonly indexes = new Map<string, FileIndex | null>();

  constructor(dir: string) {
    this.root = resolve(dir);
    this.project = createProject(this.root);
  }

  /** Repo-relative `/` path, or null for files outside the snapshot or in node_modules. */
  rel(sf: SourceFile): string | null {
    const r = relative(this.root, sf.getFilePath()).split(sep).join("/");
    if (r.startsWith("../") || r === ".." || r.startsWith("/") || r.split("/").includes("node_modules")) return null;
    return r;
  }

  index(sf: SourceFile): FileIndex | null {
    const key = sf.getFilePath();
    if (!this.indexes.has(key)) {
      const rel = sf.isDeclarationFile() ? null : this.rel(sf);
      this.indexes.set(key, rel === null ? null : indexFile(sf, rel));
    }
    return this.indexes.get(key) ?? null;
  }

  loc(node: Node, file: string): Loc {
    const { line, column } = node.getSourceFile().getLineAndColumnAtPos(node.getStart());
    return { file, line, column };
  }

  endLine(node: Node): number {
    return node.getSourceFile().getLineAndColumnAtPos(node.getEnd()).line;
  }

  /** The FunctionFact.id a call goes to, when the callee resolves to a named function in the snapshot. */
  resolveCallee(call: CallExpression): string | null {
    let e: Node = call.getExpression();
    while (Node.isParenthesizedExpression(e) || Node.isNonNullExpression(e)) e = e.getExpression();
    const nameNode = Node.isIdentifier(e) ? e : Node.isPropertyAccessExpression(e) ? e.getNameNode() : undefined;
    if (!nameNode) return null;
    let sym = nameNode.getSymbol();
    if (sym?.isAlias()) sym = sym.getAliasedSymbol() ?? sym;
    for (const d of sym?.getDeclarations() ?? []) {
      let fn: Node | undefined;
      if (isFunctionNode(d)) fn = d;
      else if (Node.isVariableDeclaration(d) || Node.isPropertyAssignment(d) || Node.isPropertyDeclaration(d)) {
        const init = d.getInitializer();
        if (init && isFunctionNode(init)) fn = init;
      }
      if (!fn) continue;
      const entry = this.index(fn.getSourceFile())?.byNode.get(fn.compilerNode);
      if (entry) return entry.id;
    }
    return null;
  }

  resolveModule(spec: Node): string | null {
    const sym = spec.getSymbol();
    const decl = sym?.getDeclarations()[0];
    if (!decl || !Node.isSourceFile(decl) || decl.isDeclarationFile()) return null;
    return this.rel(decl);
  }
}

function enclosing(node: Node, idx: FileIndex): FnEntry | undefined {
  for (let a = node.getParent(); a; a = a.getParent()) {
    const e = idx.byNode.get(a.compilerNode);
    if (e) return e;
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// Functions
// ---------------------------------------------------------------------------

function paramNames(fn: Node): string[] {
  const params = (fn as Node & { getParameters?: () => import("ts-morph").ParameterDeclaration[] }).getParameters?.() ?? [];
  return params.map((p) => {
    const n = p.getNameNode();
    const base = Node.isObjectBindingPattern(n) ? "{…}" : Node.isArrayBindingPattern(n) ? "[…]" : n.getText();
    return p.isRestParameter() ? `...${base}` : base;
  });
}

const LOCAL_DECLS = new Set<SyntaxKind>([
  SyntaxKind.Parameter, SyntaxKind.VariableDeclaration, SyntaxKind.BindingElement,
  SyntaxKind.FunctionDeclaration, SyntaxKind.ClassDeclaration,
]);

/** Every identifier text inside a declaration name (binding patterns included) or a binding element's property name. */
function addNameTexts(name: ts.Node | undefined, out: Set<string>): void {
  if (!name) return;
  if (ts.isIdentifier(name)) out.add(name.text);
  ts.forEachChild(name, (c) => addNameTexts(c, out));
}

/**
 * Texts that a local declaration inside `fn` (fn itself included) can be referred to by. An identifier whose text is
 * not in this set cannot resolve to a symbol declared in `fn`, so `bodyHash` skips the type checker for it.
 * Deliberately a superset (every declaration of a LOCAL_DECLS kind below fn, whether or not the range test later
 * accepts it): a larger set only costs time. A binding element contributes both its name and its property name,
 * because `x.a` can resolve to the element `{ a: b }`.
 */
function localNameTexts(fn: ts.Node): Set<string> {
  const out = new Set<string>();
  const visit = (n: ts.Node): void => {
    if (LOCAL_DECLS.has(n.kind)) {
      const d = n as ts.NamedDeclaration;
      addNameTexts(d.name, out);
      if (n.kind === SyntaxKind.BindingElement) addNameTexts((n as ts.BindingElement).propertyName, out);
    }
    ts.forEachChild(n, visit);
  };
  visit(fn);
  return out;
}

/** sha256 over parameters + body, with local identifiers renamed by first occurrence. */
export function bodyHash(fn: Node): string {
  const checker = fn.getProject().getTypeChecker().compilerObject;
  const sf = fn.getSourceFile().compilerNode;
  const start = fn.getStart();
  const end = fn.getEnd();
  const names = new Map<ts.Symbol, string>();
  const localTexts = localNameTexts(fn.compilerNode);
  const rename = (id: ts.Identifier): string | undefined => {
    if (!localTexts.has(id.text)) return undefined;
    const sym = checker.getSymbolAtLocation(id);
    if (!sym) return undefined;
    const known = names.get(sym);
    if (known) return known;
    const local = (sym.declarations ?? []).some(
      (d) => d.getSourceFile() === sf && d.pos >= start && d.end <= end && LOCAL_DECLS.has(d.kind),
    );
    if (!local) return undefined;
    const name = `$${names.size}`;
    names.set(sym, name);
    return name;
  };
  const params = (fn as Node & { getParameters?: () => Node[] }).getParameters?.() ?? [];
  const body = (fn as Node & { getBody?: () => Node | undefined }).getBody?.();
  const text = `P(${params.map((p) => structuralText(p, rename)).join(" , ")}) B(${body ? structuralText(body, rename) : ""})`;
  return sha256(text);
}

function functionFacts(x: Extractor, idx: FileIndex): FunctionFact[] {
  const separate = (n: Node): boolean => idx.byNode.has(n.compilerNode);
  return idx.fns.map((f) => {
    const at = f.nameNode ?? f.node;
    const loc = x.loc(at, idx.rel);
    return {
      id: f.id,
      name: f.name,
      file: idx.rel,
      loc,
      span: { file: idx.rel, startLine: Math.min(loc.line, x.loc(f.node, idx.rel).line), endLine: x.endLine(f.node) },
      exported: f.exported,
      params: paramNames(f.node),
      complexity: complexity(f.node, separate),
      bodyHash: bodyHash(f.node),
    };
  });
}

// ---------------------------------------------------------------------------
// Conditions and calls
// ---------------------------------------------------------------------------

function conditionAndCallFacts(x: Extractor, sf: SourceFile, idx: FileIndex): { conditions: ConditionFact[]; calls: CallFact[] } {
  const conditions: ConditionFact[] = [];
  const calls: CallFact[] = [];
  const captured = new Set<ts.Node>();
  const addCondition = (expr: Node, context: ConditionFact["context"]): void => {
    if (captured.has(expr.compilerNode)) return;
    captured.add(expr.compilerNode);
    const loc = x.loc(expr, idx.rel);
    const a = normalizeCondition(expr, { relPath: (f) => (f.isDeclarationFile() ? null : x.rel(f)) });
    const fact: ConditionFact = {
      id: `${loc.file}:${loc.line}:${loc.column}`,
      loc,
      span: { file: idx.rel, startLine: loc.line, endLine: x.endLine(expr) },
      text: expr.getText(),
      context,
      inFunction: enclosing(expr, idx)?.id ?? null,
      subject: a.subject,
      fieldReads: a.fieldReads,
      normalized: a.normalized,
      atoms: a.atoms,
    };
    if (a.unsupported) fact.unsupported = a.unsupported;
    conditions.push(fact);
  };
  sf.forEachDescendant((node) => {
    const site = conditionSite(node) ?? otherSite(node, captured);
    if (site) addCondition(site.expr, site.context);
    if (Node.isCallExpression(node) && node.getExpression().getKind() !== SyntaxKind.ImportKeyword) {
      const target = x.resolveCallee(node);
      calls.push({
        from: enclosing(node, idx)?.id ?? `${idx.rel}#<module>`,
        callee: target ?? compactText(node.getExpression()),
        resolved: target !== null,
        loc: x.loc(node, idx.rel),
      });
    }
  });
  return { conditions, calls };
}

// ---------------------------------------------------------------------------
// Imports
// ---------------------------------------------------------------------------

function importFacts(x: Extractor, sf: SourceFile, rel: string): ImportFact[] {
  const out: ImportFact[] = [];
  for (const d of sf.getImportDeclarations()) {
    const clause = d.getImportClause();
    const names: string[] = [];
    let allTypes = clause ? clause.isTypeOnly() : false;
    if (clause) {
      if (clause.getDefaultImport()) names.push("default");
      if (clause.getNamespaceImport()) names.push("*");
      const named = d.getNamedImports();
      for (const n of named) names.push(n.getName());
      if (!allTypes && named.length > 0 && !clause.getDefaultImport() && !clause.getNamespaceImport())
        allTypes = named.every((n) => n.isTypeOnly());
    }
    out.push({
      file: rel,
      specifier: d.getModuleSpecifierValue(),
      resolved: x.resolveModule(d.getModuleSpecifier()),
      typeOnly: allTypes,
      names: sortBytes([...new Set(names)]),
    });
  }
  for (const d of sf.getExportDeclarations()) {
    const spec = d.getModuleSpecifier();
    if (!spec) continue;
    const named = d.getNamedExports();
    const names = d.isNamespaceExport() || named.length === 0 ? ["*"] : named.map((n) => n.getName());
    out.push({
      file: rel,
      specifier: d.getModuleSpecifierValue() ?? spec.getText(),
      resolved: x.resolveModule(spec),
      typeOnly: d.isTypeOnly() || (named.length > 0 && named.every((n) => n.isTypeOnly())),
      names: sortBytes([...new Set(names)]),
    });
  }
  sf.forEachDescendant((n) => {
    if (!Node.isCallExpression(n) || n.getExpression().getKind() !== SyntaxKind.ImportKeyword) return;
    const arg = n.getArguments()[0];
    if (!arg || !(Node.isStringLiteral(arg) || Node.isNoSubstitutionTemplateLiteral(arg))) return;
    out.push({ file: rel, specifier: arg.getLiteralText(), resolved: x.resolveModule(arg), typeOnly: false, names: [] });
  });
  return out;
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

interface TestCall {
  kind: "describe" | "test";
  modifier: TestModifier;
  title: string;
  fn: Node | undefined;
}

const DESCRIBE_ROOTS: Record<string, TestModifier> = { describe: null, suite: null, xdescribe: "skip", fdescribe: "only" };
const TEST_ROOTS: Record<string, TestModifier> = { it: null, test: null, xit: "skip", xtest: "skip", fit: "only" };
const CHAIN_MODIFIERS: Record<string, TestModifier> = { skip: "skip", only: "only", todo: "todo", fails: "fails", skipIf: "skip" };
const CHAIN_NEUTRAL = new Set(["concurrent", "sequential", "each", "for", "runIf", "shuffle"]);

function classifyTestCall(call: CallExpression): TestCall | undefined {
  let callee: Node = call.getExpression();
  // `it.each(table)(…)`, `it.skipIf(c)(…)`
  if (Node.isCallExpression(callee)) callee = callee.getExpression();
  const chain: string[] = [];
  while (Node.isPropertyAccessExpression(callee)) {
    chain.unshift(callee.getName());
    callee = callee.getExpression();
  }
  if (!Node.isIdentifier(callee)) return undefined;
  const root = callee.getText();
  const kind = root in DESCRIBE_ROOTS ? "describe" : root in TEST_ROOTS ? "test" : undefined;
  if (!kind) return undefined;
  let modifier: TestModifier = (kind === "describe" ? DESCRIBE_ROOTS[root] : TEST_ROOTS[root]) ?? null;
  for (const c of chain) {
    if (c in CHAIN_MODIFIERS) modifier = CHAIN_MODIFIERS[c] ?? null;
    else if (!CHAIN_NEUTRAL.has(c)) return undefined;
  }
  const args = call.getArguments();
  const first = args[0];
  if (!first) return undefined;
  const title =
    Node.isStringLiteral(first) || Node.isNoSubstitutionTemplateLiteral(first) ? first.getLiteralText() : compactText(first);
  const fn = args.slice(1).find((a) => isFunctionNode(a));
  return { kind, modifier, title, fn };
}

function assertionOf(call: CallExpression, file: string, x: Extractor): AssertionFact | undefined {
  const parent = call.getParent();
  if (Node.isPropertyAccessExpression(parent) && parent.getExpression() === call) return undefined; // not outermost
  const callee = call.getExpression();
  const names: string[] = [];
  let cur: Node = callee;
  for (;;) {
    if (Node.isPropertyAccessExpression(cur)) {
      names.unshift(cur.getName());
      cur = cur.getExpression();
    } else if (Node.isNonNullExpression(cur)) {
      cur = cur.getExpression();
    } else if (Node.isCallExpression(cur)) {
      const inner = cur.getExpression();
      const isRoot =
        (Node.isIdentifier(inner) && inner.getText() === "expect") ||
        (Node.isPropertyAccessExpression(inner) && Node.isIdentifier(inner.getExpression()) &&
          inner.getExpression().getText() === "expect" && ["soft", "poll"].includes(inner.getName()));
      if (isRoot) break;
      cur = inner;
    } else {
      break;
    }
  }
  let matcher: string | undefined;
  let negated = false;
  if (Node.isCallExpression(cur) && names.length > 0) {
    matcher = names.at(-1);
    negated = names.includes("not");
  } else if (Node.isIdentifier(cur) && cur.getText() === "assert") {
    matcher = names.at(-1) ?? "assert";
    negated = /^not|Not/.test(matcher);
  }
  if (!matcher) return undefined;
  return { loc: x.loc(call, file), text: compactText(call), matcher, negated };
}

const AVA_METHODS = new Set([
  "is", "not", "deepEqual", "notDeepEqual", "true", "false", "truthy", "falsy", "throws", "throwsAsync", "notThrows",
  "notThrowsAsync", "pass", "fail", "assert", "snapshot", "regex", "notRegex", "like", "timeout", "plan",
]);

/** An assertion-like call in any style: expect(…), assert*(…), assert.x(…), x.should…, .expect(…), t.is(…). */
function isAssertionLike(call: CallExpression): boolean {
  const callee = call.getExpression();
  if (Node.isIdentifier(callee)) {
    const n = callee.getText();
    return n === "expect" || n === "expectTypeOf" || n === "assertType" || /^assert/.test(n);
  }
  if (Node.isPropertyAccessExpression(callee)) {
    const name = callee.getName();
    if (name === "expect" || name === "should" || /^assert/.test(name)) return true;
    let root: Node = callee.getExpression();
    while (Node.isPropertyAccessExpression(root) || Node.isCallExpression(root) || Node.isNonNullExpression(root)) root = root.getExpression();
    if (Node.isIdentifier(root)) {
      const r = root.getText();
      if (r === "expect" || r === "assert" || r === "chai") return true;
      if (r === "t" && AVA_METHODS.has(name)) return true;
    }
  }
  return false;
}

/** Same-file functions by name: declarations and `const f = () => …` / `function` expressions. */
function localHelpers(sf: SourceFile): Map<string, Node> {
  const m = new Map<string, Node>();
  for (const d of sf.getDescendantsOfKind(SyntaxKind.FunctionDeclaration)) {
    const n = d.getName();
    if (n && !m.has(n)) m.set(n, d);
  }
  for (const d of sf.getDescendantsOfKind(SyntaxKind.VariableDeclaration)) {
    const init = d.getInitializer();
    if (init && isFunctionNode(init) && !m.has(d.getName())) m.set(d.getName(), init);
  }
  return m;
}

const HELPER_HOPS = 2;

/** Does `fn` itself (nested callbacks included) contain an assertion? Collects the same-file helpers it calls. */
function scanBody(fn: Node, helpers: Map<string, Node>, calls: Node[]): boolean {
  let found = false;
  fn.forEachDescendant((d, traversal) => {
    if (found) return traversal.stop();
    if (Node.isPropertyAccessExpression(d) && d.getName() === "should") found = true;
    if (!Node.isCallExpression(d)) return;
    if (isAssertionLike(d)) found = true;
    const callee = d.getExpression();
    const h = Node.isIdentifier(callee) ? helpers.get(callee.getText()) : undefined;
    if (h) calls.push(h);
  });
  return found;
}

/** Any assertion in `fn` or in same-file helpers within `hops` calls, searched breadth-first so each helper is seen at its shallowest depth. */
function bodyAsserts(fn: Node, helpers: Map<string, Node>, hops: number): boolean {
  const seen = new Set<Node>([fn]);
  let level: Node[] = [fn];
  for (let depth = 0; depth <= hops && level.length > 0; depth++) {
    const next: Node[] = [];
    for (const n of level) {
      if (scanBody(n, helpers, next)) return true;
    }
    level = next.filter((h) => !seen.has(h) && seen.add(h));
  }
  return false;
}

function testFacts(x: Extractor, sf: SourceFile, rel: string): TestFact[] {
  const out: TestFact[] = [];
  const info = new Map<ts.Node, TestCall | null>();
  const classify = (c: CallExpression): TestCall | null => {
    if (!info.has(c.compilerNode)) info.set(c.compilerNode, classifyTestCall(c) ?? null);
    return info.get(c.compilerNode) ?? null;
  };
  const helpers = localHelpers(sf);
  sf.forEachDescendant((node) => {
    if (!Node.isCallExpression(node)) return;
    const t = classify(node);
    if (!t || t.kind !== "test") return;
    const describePath: string[] = [];
    let inherited: TestModifier = null;
    for (let a = node.getParent(); a; a = a.getParent()) {
      if (!Node.isCallExpression(a)) continue;
      const d = classify(a);
      if (!d || d.kind !== "describe" || !d.fn || !node.getAncestors().includes(d.fn)) continue;
      describePath.unshift(d.title);
      inherited ??= d.modifier;
    }
    const assertions: AssertionFact[] = [];
    t.fn?.forEachDescendant((d) => {
      if (Node.isCallExpression(d)) {
        const a = assertionOf(d, rel, x);
        if (a) assertions.push(a);
      }
    });
    assertions.sort((p, q) => cmpLoc(p.loc, q.loc));
    out.push({
      file: rel,
      id: `${rel}#${[...describePath, t.title].join(" > ")}`,
      describePath,
      name: t.title,
      loc: x.loc(node, rel),
      modifier: t.modifier ?? inherited,
      assertions,
      asserts: t.fn ? bodyAsserts(t.fn, helpers, HELPER_HOPS) : null,
    });
  });
  return out;
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

/**
 * Extracts facts for `files` (repo-relative, `/`-separated) of the snapshot in `dir`.
 * Files that don't exist or aren't TS/JS are skipped and left out of `Facts.files`.
 */
export function extractFacts(dir: string, files: string[], snapshotMeta: SnapshotMeta): Facts {
  const x = new Extractor(dir);
  const wanted = sortBytes([...new Set(files.map((f) => f.split("\\").join("/")))]).filter(
    (f) => PARSED.test(f) && !f.endsWith(".d.ts") && existsSync(resolve(dir, f)),
  );
  const sources = wanted.map((f) => ({ rel: f, sf: x.project.addSourceFileAtPath(resolve(dir, f)) }));

  const facts: Facts = {
    snapshot: { ref: snapshotMeta.ref, treeHash: snapshotMeta.treeHash },
    files: wanted,
    functions: [],
    conditions: [],
    calls: [],
    imports: [],
    tests: [],
  };
  let fileNo = 0;
  for (const { rel, sf } of sources) {
    reportDetail({ detail: rel, current: ++fileNo, total: sources.length });
    const idx = x.index(sf) ?? indexFile(sf, rel);
    facts.functions.push(...functionFacts(x, idx));
    const { conditions, calls } = conditionAndCallFacts(x, sf, idx);
    facts.conditions.push(...conditions);
    facts.calls.push(...calls);
    facts.imports.push(...importFacts(x, sf, rel));
    facts.tests.push(...testFacts(x, sf, rel));
  }

  facts.functions.sort((a, b) => cmpLoc(a.loc, b.loc) || byteCompare(a.id, b.id));
  facts.conditions.sort((a, b) => cmpLoc(a.loc, b.loc) || byteCompare(a.id, b.id));
  facts.calls.sort(
    (a, b) => cmpLoc(a.loc, b.loc) || byteCompare(a.callee, b.callee) || byteCompare(a.from, b.from),
  );
  facts.imports.sort(
    (a, b) =>
      byteCompare(a.file, b.file) ||
      byteCompare(a.specifier, b.specifier) ||
      Number(a.typeOnly) - Number(b.typeOnly) ||
      byteCompare(a.names.join(","), b.names.join(",")),
  );
  facts.tests.sort((a, b) => cmpLoc(a.loc, b.loc) || byteCompare(a.id, b.id));
  return facts;
}
