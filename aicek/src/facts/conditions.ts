/**
 * Condition normaliser (rules.md, "How DUP-001 normalises a condition").
 *
 * Two halves:
 * - pure CondNode algebra: canonical form (negation normal form, flattened and sorted and/or,
 *   const folding), negation, truth-table equivalence with a 12-atom cap;
 * - AST → CondNode: typed atoms via the type checker, const alias unfolding, atom canonicalisation.
 */
import { Node, SyntaxKind, ts, type Expression, type Identifier, type SourceFile, type VariableDeclaration } from "ts-morph";
import type { CondContext, CondNode } from "../types.js";
import { byteCompare, sortBytes } from "../util/sort.js";
import { isFunctionNode } from "./ast.js";
import { compactText } from "./text.js";

/** Truth tables are exact up to this many distinct atoms (4,096 rows). */
export const ATOM_CAP = 12;

// ---------------------------------------------------------------------------
// Algebra
// ---------------------------------------------------------------------------

function atomNeedsParens(atom: string): boolean {
  return /\s/.test(atom);
}

/** Readable, canonical text of a node; also the sort key for and/or arguments. */
export function condText(n: CondNode): string {
  switch (n.op) {
    case "const":
      return String(n.value);
    case "atom":
      return n.atom;
    case "not": {
      const inner = condText(n.arg);
      const bare = n.arg.op === "atom" ? !atomNeedsParens(n.arg.atom) : n.arg.op === "const";
      return bare ? `!${inner}` : `!(${inner})`;
    }
    case "and":
      return n.args.map((a) => (a.op === "or" ? `(${condText(a)})` : condText(a))).join(" && ");
    case "or":
      return n.args.map((a) => (a.op === "and" ? `(${condText(a)})` : condText(a))).join(" || ");
  }
}

/** Module qualifiers in atoms: `src/orders/types.ts#`, `lib/x.mjs#`. */
const QUALIFIER = /[\w.@$/-]*\.[cm]?[jt]sx?#/g;

/** `src/orders/types.ts#Order` → `Order`. */
export function unqualify(name: string): string {
  return name.replace(QUALIFIER, "");
}

/** condText without module qualifiers, for messages (`!Order.ready || Order.hold`). Not unique; never compare it. */
export function displayText(n: CondNode): string {
  return unqualify(condText(n));
}

function build(op: "and" | "or", raw: CondNode[]): CondNode {
  const identity = op === "and";
  const flat: CondNode[] = [];
  for (const a of raw) {
    if (a.op === op) flat.push(...a.args);
    else flat.push(a);
  }
  const byText = new Map<string, CondNode>();
  for (const a of flat) {
    if (a.op === "const") {
      if (a.value !== identity) return { op: "const", value: !identity };
      continue;
    }
    const key = condText(a);
    if (!byText.has(key)) byText.set(key, a);
  }
  const keys = [...byText.keys()].sort(byteCompare);
  if (keys.length === 0) return { op: "const", value: identity };
  if (keys.length === 1) return byText.get(keys[0]!)!;
  return { op, args: keys.map((k) => byText.get(k)!) };
}

function canon(n: CondNode, neg: boolean): CondNode {
  switch (n.op) {
    case "const":
      return { op: "const", value: neg ? !n.value : n.value };
    case "atom":
      return neg ? { op: "not", arg: { op: "atom", atom: n.atom } } : { op: "atom", atom: n.atom };
    case "not":
      return canon(n.arg, !neg);
    case "and":
    case "or": {
      const op = (n.op === "and") !== neg ? "and" : "or";
      return build(op, n.args.map((a) => canon(a, neg)));
    }
  }
}

/** Canonical form: negation normal form, flattened, folded, deduplicated, args sorted by text. */
export function canonicalize(n: CondNode): CondNode {
  return canon(n, false);
}

/** Canonical form of ¬n. */
export function negate(n: CondNode): CondNode {
  return canon(n, true);
}

/** Distinct atoms of a node, sorted byte-wise. */
export function atomsOf(n: CondNode): string[] {
  const out = new Set<string>();
  const walk = (x: CondNode): void => {
    if (x.op === "atom") out.add(x.atom);
    else if (x.op === "not") walk(x.arg);
    else if (x.op === "and" || x.op === "or") x.args.forEach(walk);
  };
  walk(n);
  return sortBytes([...out]);
}

export function evaluate(n: CondNode, env: ReadonlyMap<string, boolean>): boolean {
  switch (n.op) {
    case "const":
      return n.value;
    case "atom":
      return env.get(n.atom) ?? false;
    case "not":
      return !evaluate(n.arg, env);
    case "and":
      return n.args.every((a) => evaluate(a, env));
    case "or":
      return n.args.some((a) => evaluate(a, env));
  }
}

/**
 * Exact equivalence by truth table over the union of atoms.
 * Atoms are treated as independent variables, so the answer never claims a false equivalence
 * (it may miss one that depends on atom meaning, e.g. two exclusive `=== "X"` atoms).
 */
export function equivalent(a: CondNode, b: CondNode): boolean | "too-many-atoms" {
  const atoms = sortBytes([...new Set([...atomsOf(a), ...atomsOf(b)])]);
  if (atoms.length > ATOM_CAP) return "too-many-atoms";
  const env = new Map<string, boolean>();
  for (let row = 0; row < 1 << atoms.length; row++) {
    atoms.forEach((atom, i) => env.set(atom, ((row >> i) & 1) === 1));
    if (evaluate(a, env) !== evaluate(b, env)) return false;
  }
  return true;
}

// ---------------------------------------------------------------------------
// AST → CondNode
// ---------------------------------------------------------------------------

export interface CondAnalysis {
  normalized: CondNode | null;
  atoms: string[];
  fieldReads: string[];
  subject: string | null;
  unsupported?: string;
}

const PREDICATE_METHODS = new Set(["filter", "some", "every", "find", "findIndex", "findLast", "findLastIndex"]);

/** `xs.filter(o => …)` and friends: a function passed as the first argument of a predicate method. */
export function isPredicateCallback(fn: Node): boolean {
  if (!Node.isArrowFunction(fn) && !Node.isFunctionExpression(fn)) return false;
  const call = fn.getParent();
  if (!Node.isCallExpression(call) || call.getArguments()[0] !== fn) return false;
  const callee = call.getExpression();
  return Node.isPropertyAccessExpression(callee) && PREDICATE_METHODS.has(callee.getName());
}

function unwrap(e: Node): Node {
  let cur = e;
  for (;;) {
    if (
      Node.isParenthesizedExpression(cur) ||
      Node.isAsExpression(cur) ||
      Node.isNonNullExpression(cur) ||
      Node.isSatisfiesExpression(cur) ||
      Node.isTypeAssertion(cur)
    ) {
      cur = cur.getExpression();
    } else {
      return cur;
    }
  }
}

const SIDE_EFFECT_OPS = new Set<SyntaxKind>([
  SyntaxKind.EqualsToken, SyntaxKind.PlusEqualsToken, SyntaxKind.MinusEqualsToken,
  SyntaxKind.AsteriskEqualsToken, SyntaxKind.SlashEqualsToken, SyntaxKind.PercentEqualsToken,
  SyntaxKind.AmpersandAmpersandEqualsToken, SyntaxKind.BarBarEqualsToken,
  SyntaxKind.QuestionQuestionEqualsToken, SyntaxKind.AmpersandEqualsToken, SyntaxKind.BarEqualsToken,
  SyntaxKind.CaretEqualsToken, SyntaxKind.LessThanLessThanEqualsToken,
  SyntaxKind.GreaterThanGreaterThanEqualsToken, SyntaxKind.GreaterThanGreaterThanGreaterThanEqualsToken,
  SyntaxKind.AsteriskAsteriskEqualsToken,
]);

function sideEffectOf(d: Node): string | null {
  if (Node.isBinaryExpression(d) && SIDE_EFFECT_OPS.has(d.getOperatorToken().getKind())) return "assignment in condition";
  if (
    (Node.isPrefixUnaryExpression(d) || Node.isPostfixUnaryExpression(d)) &&
    (d.getOperatorToken() === SyntaxKind.PlusPlusToken || d.getOperatorToken() === SyntaxKind.MinusMinusToken)
  )
    return "increment in condition";
  if (Node.isDeleteExpression(d)) return "delete in condition";
  if (Node.isAwaitExpression(d) || Node.isYieldExpression(d)) return "await/yield in condition";
  return null;
}

/** The first side effect in `e` (the root included), skipping nested function bodies. */
function sideEffect(e: Node): string | null {
  let found = sideEffectOf(e);
  if (found) return found;
  e.forEachDescendant((d, trav) => {
    if (isFunctionNode(d)) {
      trav.skip();
      return undefined;
    }
    found = sideEffectOf(d);
    if (found) trav.stop();
    return undefined;
  });
  return found;
}

/** The function-like that owns a declaration, or undefined at module level. */
function owningFunction(n: Node): Node | undefined {
  return n.getFirstAncestor((a) => isFunctionNode(a));
}

/** The outermost function-like around `n` (n itself when it is one and has none around it). */
function topFunction(n: Node): Node | undefined {
  let top: Node | undefined;
  for (let a: Node | undefined = n; a; a = a.getParent()) if (isFunctionNode(a)) top = a;
  return top;
}

/** The root of an access chain (`o`, `o.a.b`, `o[k]`, `this.x`): an identifier or `this`, if any. */
function targetRoot(t: Node): Node | undefined {
  let cur = unwrap(t);
  while (Node.isPropertyAccessExpression(cur) || Node.isElementAccessExpression(cur)) cur = unwrap(cur.getExpression());
  return Node.isIdentifier(cur) || cur.getKind() === SyntaxKind.ThisKeyword ? cur : undefined;
}

/** Roots written by an assignment-like node (destructuring targets included). */
function writtenRoots(n: Node): Node[] {
  let target: Node | undefined;
  if (Node.isBinaryExpression(n) && SIDE_EFFECT_OPS.has(n.getOperatorToken().getKind())) target = n.getLeft();
  else if (
    (Node.isPrefixUnaryExpression(n) || Node.isPostfixUnaryExpression(n)) &&
    (n.getOperatorToken() === SyntaxKind.PlusPlusToken || n.getOperatorToken() === SyntaxKind.MinusMinusToken)
  )
    target = n.getOperand();
  else if (Node.isDeleteExpression(n)) target = n.getExpression();
  else if (Node.isForOfStatement(n) || Node.isForInStatement(n)) {
    const init = n.getInitializer();
    if (!Node.isVariableDeclarationList(init)) target = init;
  }
  if (!target) return [];
  const u = unwrap(target);
  if (Node.isArrayLiteralExpression(u) || Node.isObjectLiteralExpression(u))
    return u.getDescendantsOfKind(SyntaxKind.Identifier).map((i) => targetRoot(i.getParentOrThrow()) ?? i);
  const root = targetRoot(u);
  return root ? [root] : [];
}

/** Roots a call may mutate: every argument chain and the method receiver (`f(o)`, `o.reset()`, `new X(o)`). */
function passedRoots(n: Node): Node[] {
  if (!Node.isCallExpression(n) && !Node.isNewExpression(n)) return [];
  const out: Node[] = [];
  for (const a of n.getArguments()) {
    const r = targetRoot(a);
    if (r) out.push(r);
  }
  const callee = unwrap(n.getExpression());
  if (Node.isPropertyAccessExpression(callee) || Node.isElementAccessExpression(callee)) {
    const r = targetRoot(callee.getExpression());
    if (r) out.push(r);
  }
  return out;
}

/** Primitive values can't be mutated through a call. */
function isPrimitive(n: Node): boolean {
  const t = n.getType();
  return (
    t.isString() || t.isNumber() || t.isBoolean() || t.isBooleanLiteral() || t.isStringLiteral() ||
    t.isNumberLiteral() || t.isNull() || t.isUndefined() || t.isBigInt() || t.isBigIntLiteral()
  );
}

const stableCache = new Map<string, boolean>();

/** An alias use (`use`) of the declaration `decl`: calls that run only after the use can't change what it reads. */
interface UseSite {
  use: Node;
  decl: Node;
}

/**
 * True when `call` runs strictly after `site.use` in straight-line code of the same function: it starts after
 * the use, sits in no nested function (which may be hoisted and run earlier) and the use is in no loop that
 * the declaration is outside of (a later iteration would run the call before the use).
 */
function runsAfterUse(call: Node, site: UseSite, scope: Node): boolean {
  if (call.getStart() < site.use.getEnd()) return false;
  // Neither the call nor the use may sit in a nested function: it runs when it is called, not where it is written.
  if (call.getFirstAncestor((a) => isFunctionNode(a)) !== scope || site.use.getFirstAncestor((a) => isFunctionNode(a)) !== scope)
    return false;
  for (let a: Node | undefined = site.use.getParent(); a && a !== scope; a = a.getParent()) {
    if (
      Node.isForStatement(a) || Node.isForOfStatement(a) || Node.isForInStatement(a) || Node.isWhileStatement(a) || Node.isDoStatement(a)
    ) {
      // Loop-local only when declared in the loop body: an initializer runs once, the incrementor before the next test.
      const body = a.getStatement();
      if (!(body.getPos() <= site.decl.getPos() && site.decl.getEnd() <= body.getEnd())) return false;
    }
  }
  return true;
}

/**
 * True when nothing in the scope (outside `except`) writes to the binding or through it
 * (`x = …`, `x++`, `x.f = …`, `for (x of …)`) and, for objects, nothing passes it to a call or
 * calls a method on it (`mutate(x)`, `x.reset()`), since that may mutate it.
 * `this` is a binding too: its scope is the nearest non-arrow function.
 */
function isStableRoot(decl: Node, except?: Node, site?: UseSite): boolean {
  const key = `${declId(decl)}:${except ? declId(except) : ""}:${site ? declId(site.use) : ""}`;
  const cached = stableCache.get(key);
  if (cached !== undefined) return cached;
  let matches: ((n: Node) => boolean) | undefined;
  let scope: Node | undefined;
  let primitive = false;
  if (decl.getKind() === SyntaxKind.ThisKeyword) {
    scope = decl.getFirstAncestor((a) => isFunctionNode(a) && !Node.isArrowFunction(a)) ?? decl.getSourceFile();
    matches = (n) => n.getKind() === SyntaxKind.ThisKeyword;
  } else if (Node.isParameterDeclaration(decl) || Node.isVariableDeclaration(decl) || Node.isBindingElement(decl)) {
    const nameNode = decl.getNameNode();
    const sym = Node.isIdentifier(nameNode) ? nameNode.getSymbol() : undefined;
    if (sym) {
      scope = owningFunction(decl) ?? decl.getSourceFile();
      matches = (n) => Node.isIdentifier(n) && n.getSymbol() === sym;
      primitive = isPrimitive(nameNode);
    }
  } else {
    stableCache.set(key, true); // imports, functions, classes, enums
    return true;
  }
  let stable = matches !== undefined && scope !== undefined;
  if (stable && scope && matches) {
    const m = matches;
    scope.forEachDescendant((d, trav) => {
      if (except && d === except) {
      trav.skip();
      return undefined;
    }
      if (
        writtenRoots(d).some(m) ||
        (!primitive && passedRoots(d).some(m) && !(site && scope && runsAfterUse(d, site, scope)))
      ) {
        stable = false;
        trav.stop();
      }
      return undefined;
    });
  }
  stableCache.set(key, stable);
  return stable;
}

function isStableBinding(decl: Node, except?: Node, site?: UseSite): boolean {
  return isStableRoot(decl, except, site);
}

/**
 * Every binding the expression reads (and `this`) is stable, so substituting it at a later use is
 * sound. Writes and calls inside the initializer itself happen before the value is fixed, so they don't count.
 */
function isUnfoldable(init: Node, site?: UseSite): boolean {
  const own = new Set<ts.Node>();
  init.forEachDescendant((d) => {
    if (Node.isParameterDeclaration(d) || Node.isVariableDeclaration(d) || Node.isBindingElement(d)) own.add(d.compilerNode);
  });
  const all = [init, ...init.getDescendants()];
  for (const id of all) {
    if (id.getKind() === SyntaxKind.ThisKeyword) {
      if (!isStableRoot(id, init, site)) return false;
      continue;
    }
    if (!Node.isIdentifier(id)) continue;
    const p = id.getParent();
    if ((Node.isPropertyAccessExpression(p) && p.getNameNode() === id) || (Node.isPropertyAssignment(p) && p.getNameNode() === id))
      continue;
    const decl = id.getSymbol()?.getDeclarations()[0];
    if (!decl || own.has(decl.compilerNode)) continue;
    if (!isStableBinding(decl, init, site)) return false;
  }
  return true;
}

/** A `const x = <expr>` with a plain identifier name whose initializer only reads stable bindings. */
function constAlias(id: Identifier, use: Node = id): VariableDeclaration | undefined {
  const sym = id.getSymbol();
  const decl = sym?.getDeclarations()[0];
  if (!decl || !Node.isVariableDeclaration(decl)) return undefined;
  if (!Node.isIdentifier(decl.getNameNode())) return undefined;
  const list = decl.getParent();
  if (!Node.isVariableDeclarationList(list) || list.getDeclarationKind() !== "const") return undefined;
  const init = decl.getInitializer();
  if (!init) return undefined;
  const u = unwrap(init);
  if (Node.isArrowFunction(u) || Node.isFunctionExpression(u) || Node.isClassExpression(u)) return undefined;
  if (!isStableBinding(decl) || !isUnfoldable(init, { use, decl })) return undefined;
  return decl;
}

/**
 * A project-declared named type (interface, class, alias, enum, namespace), qualified by its
 * declaring file (`src/orders/types.ts#Order`) so same-named types never share atoms; or null.
 */
function namedType(e: Node, rel: RelPath): string | null {
  let t = e.getType();
  if (t.isNullable()) t = t.getNonNullableType();
  if (t.isUnion() || t.isIntersection()) return null;
  const sym = t.getAliasSymbol() ?? t.getSymbol();
  if (!sym) return null;
  const decl = sym.getDeclarations().find(
    (d) =>
      !d.getSourceFile().isDeclarationFile() &&
      (Node.isInterfaceDeclaration(d) ||
        Node.isClassDeclaration(d) ||
        Node.isTypeAliasDeclaration(d) ||
        Node.isEnumDeclaration(d) ||
        Node.isModuleDeclaration(d)),
  );
  if (!decl) return null;
  const file = rel(decl.getSourceFile());
  return file === null ? null : `${file}#${sym.getName()}`;
}

const localsCache = new WeakMap<ts.Node, ts.Node[]>();

/**
 * Positional index of a local declaration name within its top-level function, nested functions
 * included, so distinct declarations never share an index (params first per function, source order).
 */
function localIndex(declName: Node): number {
  const fn = topFunction(declName);
  if (!fn) return -1;
  let names = localsCache.get(fn.compilerNode);
  if (!names) {
    const list: ts.Node[] = [];
    const visit = (d: Node): void => {
      if ((Node.isParameterDeclaration(d) || Node.isVariableDeclaration(d) || Node.isBindingElement(d)) && Node.isIdentifier(d.getNameNode()))
        list.push(d.getNameNode().compilerNode);
    };
    visit(fn);
    fn.forEachDescendant(visit);
    names = list;
    localsCache.set(fn.compilerNode, names);
  }
  return names.indexOf(declName.compilerNode);
}

/** Declarations whose identifier names a value-level module thing (not a receiver object). */
function isStaticDecl(d: Node): boolean {
  return (
    Node.isEnumDeclaration(d) || Node.isClassDeclaration(d) || Node.isModuleDeclaration(d) || Node.isFunctionDeclaration(d) ||
    Node.isImportSpecifier(d) || Node.isImportClause(d) || Node.isNamespaceImport(d) || Node.isSourceFile(d)
  );
}

interface Rendered {
  text: string;
  literal: boolean;
}

const CMP = new Map<SyntaxKind, string>([
  [SyntaxKind.EqualsEqualsEqualsToken, "==="],
  [SyntaxKind.EqualsEqualsToken, "=="],
  [SyntaxKind.ExclamationEqualsEqualsToken, "!=="],
  [SyntaxKind.ExclamationEqualsToken, "!="],
  [SyntaxKind.LessThanToken, "<"],
  [SyntaxKind.LessThanEqualsToken, "<="],
  [SyntaxKind.GreaterThanToken, ">"],
  [SyntaxKind.GreaterThanEqualsToken, ">="],
]);

/** Maps a source file to its repo-relative path (null for packages and declaration files). */
export type RelPath = (sf: SourceFile) => string | null;

const defaultRel: RelPath = (sf) => (sf.isDeclarationFile() || sf.isInNodeModules() ? null : sf.getBaseName());

const declIds = new WeakMap<ts.Node, number>();
let nextDeclId = 0;
function declId(n: Node): number {
  let id = declIds.get(n.compilerNode);
  if (id === undefined) {
    id = nextDeclId++;
    declIds.set(n.compilerNode, id);
  }
  return id;
}

/** Placeholder for receiver #i, substituted once all receivers of the condition are known. */
const MARK = "\u0001";
const RECEIVER_MARK = /\u0001(\d+)\u0001/g;

class Normalizer {
  readonly fieldReads = new Set<string>();
  /** Receivers in first-occurrence order: erased type name ("Order", or "$" when untyped) + identity. */
  private readonly receivers: { type: string; key: string }[] = [];
  /** Receivers of field reads (for the probe's subject): identity → text as written. */
  private readonly subjects = new Map<string, string>();
  destructured = false;
  private readonly unfolding = new Set<ts.Node>();
  /** The outermost alias use being unfolded: a chain `const b = a; … b` is judged at the use of `b`. */
  private outerUse: Node | undefined;

  constructor(private readonly rel: RelPath) {}

  /** Runs `f` on the initializer of a const alias, guarding against cycles. */
  private viaAlias<T>(decl: VariableDeclaration, f: (init: Node) => T, use: Node): T | undefined {
    const key = decl.compilerNode;
    if (this.unfolding.has(key) || this.unfolding.size > 32) return undefined;
    this.unfolding.add(key);
    const outer = this.outerUse;
    this.outerUse = outer ?? use;
    try {
      return f(decl.getInitializerOrThrow());
    } finally {
      this.outerUse = outer;
      this.unfolding.delete(key);
    }
  }

  /** Identity of a receiver expression; aliases unfold, so `ord` and `job.order` are one receiver. */
  private receiverKey(raw: Node): string {
    const e = unwrap(raw);
    if (Node.isIdentifier(e)) {
      const alias = constAlias(e, this.outerUse ?? e);
      if (alias) {
        const k = this.viaAlias(alias, (init) => this.receiverKey(init), e);
        if (k) return k;
      }
      const decl = e.getSymbol()?.getDeclarations()[0];
      return decl ? `d${declId(decl)}` : `g:${e.getText()}`;
    }
    if (Node.isPropertyAccessExpression(e))
      return `${this.receiverKey(e.getExpression())}${e.hasQuestionDotToken() ? "?." : "."}${e.getName()}`;
    if (e.getKind() === SyntaxKind.ThisKeyword) return "this";
    // A call or other computed receiver (`next().ready`) is its own receiver at every occurrence.
    return `x${declId(e)}`;
  }

  private placeholder(type: string, key: string): string {
    let i = this.receivers.findIndex((r) => r.type === type && r.key === key);
    if (i < 0) {
      i = this.receivers.length;
      this.receivers.push({ type, key });
    }
    return `${MARK}${i}${MARK}`;
  }

  /** `Order` when one receiver of that type occurs, else `Order#1`, `Order#2` by first occurrence. */
  private substitute(text: string): string {
    return text.replace(RECEIVER_MARK, (_, d: string) => {
      const r = this.receivers[Number(d)]!;
      const same = this.receivers.filter((x) => x.type === r.type);
      return same.length === 1 ? r.type : `${r.type}#${same.indexOf(r) + 1}`;
    });
  }

  finish(n: CondNode): CondNode {
    switch (n.op) {
      case "atom":
        return { op: "atom", atom: this.substitute(n.atom) };
      case "not":
        return { op: "not", arg: this.finish(n.arg) };
      case "and":
      case "or":
        return { op: n.op, args: n.args.map((a) => this.finish(a)) };
      case "const":
        return n;
    }
  }

  cond(raw: Node): CondNode {
    const e = unwrap(raw);
    if (Node.isPrefixUnaryExpression(e) && e.getOperatorToken() === SyntaxKind.ExclamationToken)
      return { op: "not", arg: this.cond(e.getOperand()) };
    if (e.getKind() === SyntaxKind.TrueKeyword) return { op: "const", value: true };
    if (e.getKind() === SyntaxKind.FalseKeyword) return { op: "const", value: false };
    if (Node.isBinaryExpression(e)) {
      const k = e.getOperatorToken().getKind();
      if (k === SyntaxKind.AmpersandAmpersandToken) return { op: "and", args: [this.cond(e.getLeft()), this.cond(e.getRight())] };
      if (k === SyntaxKind.BarBarToken) return { op: "or", args: [this.cond(e.getLeft()), this.cond(e.getRight())] };
      const op = CMP.get(k);
      if (op) return this.compare(e.getLeft(), op, e.getRight());
    }
    if (Node.isConditionalExpression(e)) {
      const c = this.cond(e.getCondition());
      return {
        op: "or",
        args: [
          { op: "and", args: [c, this.cond(e.getWhenTrue())] },
          { op: "and", args: [{ op: "not", arg: c }, this.cond(e.getWhenFalse())] },
        ],
      };
    }
    if (Node.isIdentifier(e)) {
      const alias = constAlias(e, this.outerUse ?? e);
      if (alias) {
        const r = this.viaAlias(alias, (init) => this.cond(init), e);
        if (r) return r;
      }
    }
    return { op: "atom", atom: this.render(e).text };
  }

  private compare(l: Node, op: string, r: Node): CondNode {
    switch (op) {
      case "!==":
        return { op: "not", arg: this.cmpAtom(l, "===", r) };
      case "!=":
        return { op: "not", arg: this.cmpAtom(l, "==", r) };
      case ">=":
        return { op: "not", arg: this.cmpAtom(l, "<", r) };
      case ">":
        return this.cmpAtom(r, "<", l);
      case "<=":
        return { op: "not", arg: this.cmpAtom(r, "<", l) };
      default:
        return this.cmpAtom(l, op, r);
    }
  }

  private cmpAtom(l: Node, op: string, r: Node): CondNode {
    let L = this.render(l);
    let R = this.render(r);
    if (op === "===" || op === "==") {
      const swap = L.literal !== R.literal ? L.literal : byteCompare(L.text, R.text) > 0;
      if (swap) [L, R] = [R, L];
      if (op === "==" && R.text === "undefined") R = { text: "null", literal: true };
      if (op === "==" && L.text === "undefined") L = { text: "null", literal: true };
    }
    return { op: "atom", atom: `${L.text} ${op} ${R.text}` };
  }

  private wrap(e: Node): string {
    const u = unwrap(e);
    const t = this.render(u).text;
    return Node.isBinaryExpression(u) || Node.isConditionalExpression(u) ? `(${t})` : t;
  }

  render(raw: Node): Rendered {
    const e = unwrap(raw);
    const lit = (text: string): Rendered => ({ text, literal: true });
    const plain = (text: string): Rendered => ({ text, literal: false });
    switch (e.getKind()) {
      case SyntaxKind.StringLiteral:
      case SyntaxKind.NoSubstitutionTemplateLiteral:
        return lit(JSON.stringify((e.compilerNode as ts.StringLiteral).text));
      case SyntaxKind.NumericLiteral: {
        const v = Number((e.compilerNode as ts.NumericLiteral).text);
        return lit(Number.isFinite(v) ? String(v) : e.getText());
      }
      case SyntaxKind.BigIntLiteral:
        return lit(e.getText());
      case SyntaxKind.TrueKeyword:
        return lit("true");
      case SyntaxKind.FalseKeyword:
        return lit("false");
      case SyntaxKind.NullKeyword:
        return lit("null");
      case SyntaxKind.ThisKeyword: {
        const t = namedType(e, this.rel);
        return plain(t ? this.placeholder(t, "this") : "this");
      }
    }
    if (Node.isIdentifier(e)) return this.identifier(e);
    if (Node.isPropertyAccessExpression(e))
      return plain(this.property(e.getExpression(), e.getName(), e.hasQuestionDotToken()));
    if (Node.isElementAccessExpression(e)) {
      const arg = e.getArgumentExpression();
      const ua = arg ? unwrap(arg) : undefined;
      const q = e.hasQuestionDotToken();
      if (ua && (Node.isStringLiteral(ua) || Node.isNoSubstitutionTemplateLiteral(ua)))
        return plain(this.property(e.getExpression(), ua.getLiteralText(), q));
      return plain(`${this.render(e.getExpression()).text}${q ? "?." : ""}[${arg ? this.render(arg).text : ""}]`);
    }
    if (Node.isCallExpression(e)) {
      const args = e.getArguments().map((a) => this.render(a).text);
      return plain(`${this.render(e.getExpression()).text}${e.hasQuestionDotToken() ? "?." : ""}(${args.join(", ")})`);
    }
    if (Node.isPrefixUnaryExpression(e)) {
      const opText = ts.tokenToString(e.getOperatorToken()) ?? "";
      const inner = this.render(e.getOperand());
      const numeric = Node.isNumericLiteral(unwrap(e.getOperand())) && (opText === "-" || opText === "+");
      return { text: `${opText}${this.wrap(e.getOperand())}`, literal: numeric && inner.literal };
    }
    if (Node.isTypeOfExpression(e)) return plain(`typeof ${this.wrap(e.getExpression())}`);
    if (Node.isBinaryExpression(e)) {
      const k = e.getOperatorToken().getKind();
      const op = CMP.get(k);
      if (op || k === SyntaxKind.AmpersandAmpersandToken || k === SyntaxKind.BarBarToken) {
        // A boolean sub-expression inside an atom (call argument, `??` operand): canonical text.
        return plain(`(${condText(canonicalize(this.cond(e)))})`);
      }
      return plain(`${this.wrap(e.getLeft())} ${e.getOperatorToken().getText()} ${this.wrap(e.getRight())}`);
    }
    if (Node.isConditionalExpression(e))
      return plain(`${this.wrap(e.getCondition())} ? ${this.wrap(e.getWhenTrue())} : ${this.wrap(e.getWhenFalse())}`);
    return plain(compactText(e));
  }

  /** Module-qualified name of a non-local symbol: `src/orders/policy.ts#canDispatch`, `pkg#default`. */
  private qualified(id: Identifier): string {
    const sym = id.getSymbol();
    if (!sym) return id.getText();
    const declName = (d: Node, fallback: string): string => {
      const n = (d as Node & { getName?: () => string | undefined }).getName?.();
      return typeof n === "string" && n.length > 0 && !Node.isSourceFile(d) ? n : fallback;
    };
    if (sym.isAlias()) {
      const target = sym.getAliasedSymbol();
      const td = target?.getDeclarations()[0];
      if (target && td) {
        const file = Node.isSourceFile(td) ? td : td.getSourceFile();
        const rel = this.rel(file);
        if (rel !== null) return Node.isSourceFile(td) ? `${rel}#*` : `${rel}#${declName(td, target.getName())}`;
      }
      const d = sym.getDeclarations()[0];
      const imp = d?.getFirstAncestorByKind(SyntaxKind.ImportDeclaration);
      if (d && imp) {
        const name = Node.isImportClause(d) ? "default" : Node.isNamespaceImport(d) ? "*" : Node.isImportSpecifier(d) ? d.getName() : id.getText();
        return `${imp.getModuleSpecifierValue()}#${name}`;
      }
      return id.getText();
    }
    const d = sym.getDeclarations()[0];
    if (d && !owningFunction(d)) {
      const rel = this.rel(d.getSourceFile());
      if (rel !== null) return `${rel}#${sym.getName()}`;
    }
    return sym.getName();
  }

  private identifier(id: Identifier): Rendered {
    if (id.getText() === "undefined" && !id.getSymbol()?.getDeclarations().some((d) => !d.getSourceFile().isDeclarationFile()))
      return { text: "undefined", literal: true };
    const alias = constAlias(id, this.outerUse ?? id);
    if (alias) {
      const r = this.viaAlias(alias, (init) => this.render(init), id);
      if (r) return r;
    }
    const decl = id.getSymbol()?.getDeclarations()[0];
    if (decl && Node.isBindingElement(decl)) {
      const pattern = decl.getParent();
      if (Node.isObjectBindingPattern(pattern) && !decl.getDotDotDotToken()) {
        const prop = decl.getPropertyNameNode()?.getText() ?? decl.getName();
        const holder = pattern.getParent();
        // `const { ready } = o` unfolds to `o.ready` when `o` is stable.
        if (
          Node.isVariableDeclaration(holder) &&
          holder.getInitializer() &&
          holder.getVariableStatement()?.getDeclarationKind() === "const" &&
          isStableBinding(decl) &&
          isUnfoldable(holder.getInitializerOrThrow(), { use: this.outerUse ?? id, decl: holder })
        )
          return { text: this.property(holder.getInitializerOrThrow(), prop, false), literal: false };
        // A destructured parameter (`{ ready, hold }: Order`) is one receiver without a subject.
        if (Node.isParameterDeclaration(holder) && isStableBinding(decl)) {
          const t = namedType(pattern, this.rel);
          this.destructured = true;
          if (t) this.fieldReads.add(`${unqualify(t)}.${prop}`);
          return { text: `${this.placeholder(t ?? "$", `p${declId(pattern)}`)}.${prop}`, literal: false };
        }
      }
    }
    if (decl && (Node.isParameterDeclaration(decl) || Node.isVariableDeclaration(decl) || Node.isBindingElement(decl)) && owningFunction(decl)) {
      const t = namedType(id, this.rel);
      if (t) return { text: this.placeholder(t, this.receiverKey(id)), literal: false };
      return { text: `$${localIndex(decl.getNameNode())}`, literal: false };
    }
    return { text: this.qualified(id), literal: false };
  }

  /** `recv.name` as a typed path (`Order.ready`), or the subject-erased path (`$.ready`). */
  private property(recv: Node, name: string, optional: boolean): string {
    const r = unwrap(recv);
    const dot = optional ? "?." : ".";
    const rootDecl = Node.isIdentifier(r) ? r.getSymbol()?.getDeclarations()[0] : undefined;
    const isStatic = rootDecl !== undefined && isStaticDecl(rootDecl);
    const t = isStatic ? null : namedType(r, this.rel);
    const base = t === null ? this.render(r).text : "";
    if (t !== null || /^\$\d+$/.test(base)) {
      const key = this.receiverKey(r);
      if (t !== null) this.fieldReads.add(`${unqualify(t)}.${name}`);
      if (!this.subjects.has(key)) this.subjects.set(key, compactText(r));
      return `${this.placeholder(t ?? "$", key)}${dot}${name}`;
    }
    return `${base}${dot}${name}`;
  }

  subject(): string | null {
    if (this.destructured || this.subjects.size !== 1) return null;
    return [...this.subjects.values()][0]!;
  }
}

export interface NormalizeOptions {
  /** Repo-relative path of a source file, for module-qualified names. Defaults to the base name. */
  relPath?: RelPath;
}

/** Normalises one boolean expression. Never throws; failures land in `unsupported`. */
export function normalizeCondition(expr: Expression | Node, options: NormalizeOptions = {}): CondAnalysis {
  const n = new Normalizer(options.relPath ?? defaultRel);
  const effect = sideEffect(expr);
  let normalized: CondNode | null = null;
  let unsupported: string | undefined;
  if (effect) {
    unsupported = effect;
  } else {
    try {
      normalized = canonicalize(n.finish(n.cond(expr)));
    } catch (err) {
      unsupported = `normaliser error: ${(err as Error).message}`;
    }
  }
  const out: CondAnalysis = {
    normalized,
    atoms: normalized ? atomsOf(normalized) : [],
    fieldReads: sortBytes([...n.fieldReads]),
    subject: n.subject(),
  };
  if (unsupported) out.unsupported = unsupported;
  return out;
}

// ---------------------------------------------------------------------------
// Context detection
// ---------------------------------------------------------------------------

export interface ConditionSite {
  expr: Node;
  context: CondContext;
}

/** True when an expression is a boolean decision (syntactically or by type). */
export function isBooleanish(raw: Node): boolean {
  const e = unwrap(raw);
  if (Node.isPrefixUnaryExpression(e) && e.getOperatorToken() === SyntaxKind.ExclamationToken) return true;
  if (Node.isBinaryExpression(e)) {
    const k = e.getOperatorToken().getKind();
    if (CMP.has(k) || k === SyntaxKind.AmpersandAmpersandToken || k === SyntaxKind.BarBarToken) return true;
  }
  if (e.getKind() === SyntaxKind.TrueKeyword || e.getKind() === SyntaxKind.FalseKeyword) return false;
  const t = e.getType();
  return t.isBoolean() || t.isBooleanLiteral();
}

/**
 * The condition rooted at `node`, if `node` is a decision site:
 * if / while / do / for guard, ternary test, boolean return, predicate callback body.
 */
export function conditionSite(node: Node): ConditionSite | null {
  if (Node.isIfStatement(node)) return { expr: node.getExpression(), context: "if" };
  if (Node.isWhileStatement(node) || Node.isDoStatement(node)) return { expr: node.getExpression(), context: "while" };
  if (Node.isForStatement(node)) {
    const c = node.getCondition();
    return c ? { expr: c, context: "while" } : null;
  }
  if (Node.isConditionalExpression(node)) return { expr: node.getCondition(), context: "ternary" };
  if (Node.isReturnStatement(node)) {
    const e = node.getExpression();
    if (!e) return null;
    const fn = owningFunction(node);
    if (fn && isPredicateCallback(fn)) return { expr: e, context: "callback" };
    return isBooleanish(e) ? { expr: e, context: "return" } : null;
  }
  if (Node.isArrowFunction(node)) {
    const body = node.getBody();
    if (Node.isBlock(body)) return null;
    if (isPredicateCallback(node)) return { expr: body, context: "callback" };
    return isBooleanish(body) ? { expr: body, context: "return" } : null;
  }
  return null;
}

/** A top-most `&&` / `||` outside every other site; `const` initializers are aliases, not sites. */
export function otherSite(node: Node, captured: ReadonlySet<ts.Node>): ConditionSite | null {
  if (!Node.isBinaryExpression(node)) return null;
  const k = node.getOperatorToken().getKind();
  if (k !== SyntaxKind.AmpersandAmpersandToken && k !== SyntaxKind.BarBarToken) return null;
  let top: Node = node;
  for (;;) {
    const p = top.getParent();
    if (!p) break;
    if (Node.isParenthesizedExpression(p) || Node.isAsExpression(p) || Node.isNonNullExpression(p)) {
      top = p;
      continue;
    }
    const logical =
      (Node.isPrefixUnaryExpression(p) && p.getOperatorToken() === SyntaxKind.ExclamationToken) ||
      (Node.isBinaryExpression(p) &&
        [SyntaxKind.AmpersandAmpersandToken, SyntaxKind.BarBarToken].includes(p.getOperatorToken().getKind()));
    if (logical) return null; // part of a larger condition, which is the site
    break;
  }
  if (captured.has(top.compilerNode) || captured.has(node.compilerNode)) return null;
  const p = top.getParent();
  if (Node.isVariableDeclaration(p) && p.getVariableStatement()?.getDeclarationKind() === "const") return null;
  if (!isBooleanish(top)) return null;
  return { expr: top, context: "other" };
}
