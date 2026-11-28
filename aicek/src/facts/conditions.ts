/**
 * Condition normaliser (rules.md, "How DUP-001 normalises a condition").
 *
 * Two halves:
 * - pure CondNode algebra: canonical form (negation normal form, flattened and sorted and/or,
 *   const folding), negation, truth-table equivalence with a 12-atom cap;
 * - AST → CondNode: typed atoms via the type checker, const alias unfolding, atom canonicalisation.
 */
import { Node, SyntaxKind, ts, type Expression, type Identifier, type VariableDeclaration } from "ts-morph";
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

function sideEffect(e: Node): string | null {
  let found: string | null = null;
  e.forEachDescendant((d, trav) => {
    if (isFunctionNode(d)) return trav.skip();
    if (Node.isBinaryExpression(d) && SIDE_EFFECT_OPS.has(d.getOperatorToken().getKind())) found = "assignment in condition";
    else if (
      (Node.isPrefixUnaryExpression(d) || Node.isPostfixUnaryExpression(d)) &&
      (d.getOperatorToken() === SyntaxKind.PlusPlusToken || d.getOperatorToken() === SyntaxKind.MinusMinusToken)
    )
      found = "increment in condition";
    else if (Node.isDeleteExpression(d)) found = "delete in condition";
    else if (Node.isAwaitExpression(d) || Node.isYieldExpression(d)) found = "await/yield in condition";
    if (found) trav.stop();
    return undefined;
  });
  return found;
}

/** The function-like that owns a declaration, or undefined at module level. */
function owningFunction(n: Node): Node | undefined {
  return n.getFirstAncestor((a) => isFunctionNode(a));
}

/** A `const x = <expr>` with a plain identifier name (single assignment by construction). */
function constAlias(id: Identifier): VariableDeclaration | undefined {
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
  return decl;
}

/** Name of a project-declared named type (interface, class, alias, enum), or null. */
function namedType(e: Node): string | null {
  let t = e.getType();
  if (t.isNullable()) t = t.getNonNullableType();
  if (t.isUnion() || t.isIntersection()) return null;
  const sym = t.getAliasSymbol() ?? t.getSymbol();
  if (!sym) return null;
  const ok = sym.getDeclarations().some(
    (d) =>
      !d.getSourceFile().isDeclarationFile() &&
      (Node.isInterfaceDeclaration(d) ||
        Node.isClassDeclaration(d) ||
        Node.isTypeAliasDeclaration(d) ||
        Node.isEnumDeclaration(d) ||
        Node.isModuleDeclaration(d)),
  );
  return ok ? sym.getName() : null;
}

const localsCache = new WeakMap<ts.Node, ts.Node[]>();

/** Positional index of a local declaration name inside its function (params first, then source order). */
function localIndex(fn: Node, declName: Node): number {
  let names = localsCache.get(fn.compilerNode);
  if (!names) {
    const list: ts.Node[] = [];
    fn.forEachDescendant((d, trav) => {
      if (d !== fn && isFunctionNode(d)) return trav.skip();
      if ((Node.isParameterDeclaration(d) || Node.isVariableDeclaration(d) || Node.isBindingElement(d)) && Node.isIdentifier(d.getNameNode()))
        list.push(d.getNameNode().compilerNode);
      return undefined;
    });
    names = list;
    localsCache.set(fn.compilerNode, names);
  }
  return names.indexOf(declName.compilerNode);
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

class Normalizer {
  readonly fieldReads = new Set<string>();
  readonly receivers = new Set<string>();
  destructured = false;
  private readonly unfolding = new Set<ts.Node>();

  /** Runs `f` on the initializer of a const alias, guarding against cycles. */
  private viaAlias<T>(decl: VariableDeclaration, f: (init: Node) => T): T | undefined {
    const key = decl.compilerNode;
    if (this.unfolding.has(key) || this.unfolding.size > 32) return undefined;
    this.unfolding.add(key);
    try {
      return f(decl.getInitializerOrThrow());
    } finally {
      this.unfolding.delete(key);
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
      const alias = constAlias(e);
      if (alias) {
        const r = this.viaAlias(alias, (init) => this.cond(init));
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
      case SyntaxKind.ThisKeyword:
        return plain(namedType(e) ?? "this");
    }
    if (Node.isIdentifier(e)) return this.identifier(e);
    if (Node.isPropertyAccessExpression(e)) return plain(this.property(e.getExpression(), e.getName()));
    if (Node.isElementAccessExpression(e)) {
      const arg = e.getArgumentExpression();
      const ua = arg ? unwrap(arg) : undefined;
      if (ua && (Node.isStringLiteral(ua) || Node.isNoSubstitutionTemplateLiteral(ua)))
        return plain(this.property(e.getExpression(), ua.getLiteralText()));
      return plain(`${this.render(e.getExpression()).text}[${arg ? this.render(arg).text : ""}]`);
    }
    if (Node.isCallExpression(e)) {
      const args = e.getArguments().map((a) => this.render(a).text);
      return plain(`${this.render(e.getExpression()).text}(${args.join(", ")})`);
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

  private identifier(id: Identifier): Rendered {
    if (id.getText() === "undefined") return { text: "undefined", literal: true };
    const alias = constAlias(id);
    if (alias) {
      const r = this.viaAlias(alias, (init) => this.render(init));
      if (r) return r;
    }
    let sym = id.getSymbol();
    const decl = sym?.getDeclarations()[0];
    if (decl && Node.isBindingElement(decl)) {
      const pattern = decl.getParent();
      if (Node.isObjectBindingPattern(pattern) && !decl.getDotDotDotToken()) {
        const prop = decl.getPropertyNameNode()?.getText() ?? decl.getName();
        const holder = pattern.getParent();
        // `const { ready } = o` unfolds to `o.ready`.
        if (Node.isVariableDeclaration(holder) && holder.getInitializer() && holder.getVariableStatement()?.getDeclarationKind() === "const")
          return { text: this.property(holder.getInitializerOrThrow(), prop), literal: false };
        const t = namedType(pattern);
        this.destructured = true;
        if (t) {
          this.fieldReads.add(`${t}.${prop}`);
          return { text: `${t}.${prop}`, literal: false };
        }
        return { text: `$.${prop}`, literal: false };
      }
    }
    if (decl && (Node.isParameterDeclaration(decl) || Node.isVariableDeclaration(decl) || Node.isBindingElement(decl))) {
      const fn = owningFunction(decl);
      if (fn) {
        const t = namedType(id);
        if (t) return { text: t, literal: false };
        return { text: `$${localIndex(fn, decl.getNameNode())}`, literal: false };
      }
    }
    if (sym?.isAlias()) sym = sym.getAliasedSymbol() ?? sym;
    return { text: sym?.getName() ?? id.getText(), literal: false };
  }

  /** `recv.name` as a typed path (`Order.ready`), or the subject-erased path (`$.ready`). */
  private property(recv: Node, name: string): string {
    const r = unwrap(recv);
    const t = namedType(r);
    if (t) {
      this.fieldReads.add(`${t}.${name}`);
      this.receivers.add(compactText(r));
      return `${t}.${name}`;
    }
    const base = this.render(r).text;
    if (/^\$\d+$/.test(base)) {
      this.receivers.add(compactText(r));
      return `$.${name}`;
    }
    return `${base}.${name}`;
  }

  subject(): string | null {
    if (this.destructured || this.receivers.size !== 1) return null;
    return [...this.receivers][0]!;
  }
}

/** Normalises one boolean expression. Never throws; failures land in `unsupported`. */
export function normalizeCondition(expr: Expression | Node): CondAnalysis {
  const n = new Normalizer();
  const effect = sideEffect(expr);
  let normalized: CondNode | null = null;
  let unsupported: string | undefined;
  if (effect) {
    unsupported = effect;
  } else {
    try {
      normalized = canonicalize(n.cond(expr));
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
