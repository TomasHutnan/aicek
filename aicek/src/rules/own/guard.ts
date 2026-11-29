/**
 * CHG-002 guard check (rules.md): a handler that reaches its policy must use the verdict.
 *
 * At the frame that calls the policy (the handler, or the last helper on the delegation path):
 * 1. the call's value must decide something: the test of an `if` / ternary, the left operand of `&&` / `||`,
 *    or a returned value; directly, negated, or through a single `const` alias (each use classified the same way);
 *    otherwise "ignored";
 * 2. no call that receives the policy's subject (same text as the argument, or its receiver) may run on the
 *    straight-line path before the guard ("before"), nor after it on a path where both outcomes of the guard
 *    fall through ("regardless");
 * 3. anything else (guard nested in an if/loop/try, callbacks, several arguments, unsupported shapes) is
 *    `unknown`: the caller reports it in notChecked, never as a pass and never as a finding.
 * Positions come from the AST (`Loc`), never from text search. No LLM, clock or network.
 */
import { readFileSync } from "node:fs";
import { posix } from "node:path";
import { Node, Project, SyntaxKind, ts, type CallExpression, type SourceFile } from "ts-morph";
import { isFunctionNode } from "../../facts/ast.js";
import { ATOM_CAP, atomsOf, evaluate } from "../../facts/conditions.js";
import type { CallFact, CondNode, Loc } from "../../types.js";

/** What the guard check needs from PolicySites (structural, so policy.ts can import this module). */
export interface GuardInput {
  policy: string;
  policyId: string;
  calls: readonly CallFact[];
  handlers: readonly { fn: { id: string }; delegation: string[] | null }[];
}
type PolicySites = GuardInput;

export type GuardIssue =
  | { kind: "ignored"; call: Loc }
  | { kind: "independent"; call: Loc; text: string }
  | { kind: "before" | "regardless" | "onNo"; call: Loc; offender: Loc; offenderText: string; subject: string };

export type FrameResult =
  | { state: "ok" }
  | { state: "issue"; frame: string; issue: GuardIssue }
  | { state: "unknown"; frame: string; site: string; reason: string };

const projects = new Map<string, Project>();

function load(dir: string, file: string): SourceFile | undefined {
  let project = projects.get(dir);
  if (!project) {
    project = new Project({
      skipAddingFilesFromTsConfig: true,
      skipFileDependencyResolution: true,
      useInMemoryFileSystem: true,
      compilerOptions: { target: ts.ScriptTarget.ES2022, allowJs: true, noEmit: true },
    });
    projects.set(dir, project);
  }
  const key = posix.join("/", file);
  try {
    return project.createSourceFile(key, readFileSync(posix.join(dir.split("\\").join("/"), file), "utf8"), { overwrite: true });
  } catch {
    return undefined;
  }
}

const locOf = (n: Node, file: string): Loc => {
  const { line, column } = n.getSourceFile().getLineAndColumnAtPos(n.getStart());
  return { file, line, column };
};
const compact = (n: Node): string => {
  const t = n.getText().replace(/\s+/g, " ");
  return t.length > 48 ? `${t.slice(0, 45)}...` : t;
};

class Unknown extends Error {}
const unknown = (reason: string): never => {
  throw new Unknown(reason);
};

function isNamedFunction(fn: Node): boolean {
  if (Node.isFunctionDeclaration(fn) || Node.isMethodDeclaration(fn) || Node.isConstructorDeclaration(fn)) return true;
  if (Node.isGetAccessorDeclaration(fn) || Node.isSetAccessorDeclaration(fn)) return true;
  const p = fn.getParent();
  return (
    (Node.isVariableDeclaration(p) || Node.isPropertyAssignment(p) || Node.isPropertyDeclaration(p)) && p.getInitializer() === fn
  );
}

interface Guard {
  /** The guard node: IfStatement, ConditionalExpression, BinaryExpression, or the returned expression's statement. */
  node: Node;
  kind: "if" | "expr" | "return";
  yes: Node | undefined;
  no: Node | undefined;
  /** The whole condition / returned expression the verdict sits in, and where the verdict node starts. */
  test?: Node;
  markStart?: number;
  /** The verdict node inside `test`, and the value of that node that means "no". */
  mark?: Node;
  noValue?: boolean;
}

/** What a use of a boolean value does. `negated` is folded into the branches already. */
type Use =
  | { t: "guard"; g: Guard }
  | { t: "ignored" }
  | { t: "independent"; text: string }
  | { t: "alias"; decl: Node; negated: boolean };

const POLICY = "\u00a7P";
const lit = (n: Node): boolean | undefined => {
  if (Node.isTrueLiteral(n)) return true;
  if (Node.isFalseLiteral(n) || Node.isNullLiteral(n)) return false;
  if (Node.isNumericLiteral(n)) return n.getLiteralValue() !== 0;
  if (Node.isStringLiteral(n) || Node.isNoSubstitutionTemplateLiteral(n)) return n.getLiteralText() !== "";
  if (Node.isObjectLiteralExpression(n) || Node.isArrayLiteralExpression(n)) return true;
  if (Node.isIdentifier(n) && n.getText() === "undefined") return false;
  return undefined;
};

/** The condition as a boolean tree: the verdict node is one atom, literals are constants, other leaves independent atoms. */
function buildTree(n: Node, mark: Node): CondNode {
  if (n === mark) return { op: "atom", atom: POLICY };
  if (Node.isParenthesizedExpression(n)) return buildTree(n.getExpression(), mark);
  if (Node.isAsExpression(n) || Node.isNonNullExpression(n) || Node.isAwaitExpression(n) || Node.isTypeAssertion(n) || Node.isSatisfiesExpression(n)) {
    return buildTree(n.getExpression(), mark);
  }
  if (Node.isPrefixUnaryExpression(n) && n.getOperatorToken() === SyntaxKind.ExclamationToken) return { op: "not", arg: buildTree(n.getOperand(), mark) };
  if (Node.isBinaryExpression(n)) {
    const k = n.getOperatorToken().getKind();
    const l = n.getLeft();
    const r = n.getRight();
    if (k === SyntaxKind.AmpersandAmpersandToken) return { op: "and", args: [buildTree(l, mark), buildTree(r, mark)] };
    if (k === SyntaxKind.BarBarToken) return { op: "or", args: [buildTree(l, mark), buildTree(r, mark)] };
    if (k === SyntaxKind.CommaToken) return buildTree(r, mark);
    if (k === SyntaxKind.QuestionQuestionToken) {
      if (within(mark, r)) return unknown("verdict on the right of ??");
      return buildTree(l, mark);
    }
  }
  const v = lit(n);
  if (v !== undefined) return { op: "const", value: v };
  return { op: "atom", atom: compact(n) };
}

/** Does flipping only the verdict atom change the result? `dir`: increasing (verdict true -> true) or decreasing. */
function dependence(t: CondNode): "none" | "inc" | "dec" {
  const atoms = atomsOf(t);
  if (atoms.length > ATOM_CAP) return unknown(`more than ${ATOM_CAP} atoms in the condition`);
  const others = atoms.filter((a) => a !== POLICY);
  let inc = false;
  let dec = false;
  for (let m = 0; m < 1 << others.length; m++) {
    const env = new Map<string, boolean>(others.map((a, i) => [a, (m & (1 << i)) !== 0] as const));
    const f1 = evaluate(t, new Map(env).set(POLICY, true));
    const f0 = evaluate(t, new Map(env).set(POLICY, false));
    if (f1 && !f0) inc = true;
    if (!f1 && f0) dec = true;
  }
  if (inc && dec) return unknown("condition is not monotone in the verdict");
  return inc ? "inc" : dec ? "dec" : "none";
}

/** Verdict inside a compound condition (`&&`, `||`, `??`, comma, `!`) that is an if/ternary test, returned or stored. */
function classifyUse(start: Node, negated0: boolean): Use {
  let cur = start;
  for (;;) {
    const p = cur.getParent();
    if (!p) break;
    if (Node.isVoidExpression(p)) return { t: "ignored" };
    if (Node.isBinaryExpression(p)) {
      const k = p.getOperatorToken().getKind();
      if (k === SyntaxKind.CommaToken) {
        if (p.getLeft() === cur) return { t: "ignored" };
        cur = p;
        continue;
      }
      if (k === SyntaxKind.AmpersandAmpersandToken || k === SyntaxKind.BarBarToken || k === SyntaxKind.QuestionQuestionToken) {
        cur = p;
        continue;
      }
      break;
    }
    if (
      Node.isParenthesizedExpression(p) || Node.isAsExpression(p) || Node.isNonNullExpression(p) || Node.isAwaitExpression(p) ||
      Node.isTypeAssertion(p) || Node.isSatisfiesExpression(p) ||
      (Node.isPrefixUnaryExpression(p) && p.getOperatorToken() === SyntaxKind.ExclamationToken)
    ) {
      cur = p;
      continue;
    }
    break;
  }
  const par = cur.getParent();
  const decides =
    par !== undefined &&
    ((Node.isIfStatement(par) && par.getExpression() === cur) ||
      (Node.isConditionalExpression(par) && par.getCondition() === cur) ||
      Node.isReturnStatement(par) ||
      (isFunctionNode(par) && (par as Node & { getBody(): Node }).getBody() === cur) ||
      (Node.isVariableDeclaration(par) && par.getInitializer() === cur));
  if (!decides || !par) return legacyClassifyUse(start, negated0);
  const dep = dependence(buildTree(cur, start));
  if (dep === "none") return { t: "independent", text: compact(cur) };
  const negated = negated0 !== (dep === "dec");
  const markStart = start.getStart();
  const markInfo = { mark: start, noValue: negated0 };
  const pick = (yes: Node | undefined, no: Node | undefined): { yes: Node | undefined; no: Node | undefined } =>
    negated ? { yes: no, no: yes } : { yes, no };
  if (Node.isIfStatement(par)) return { t: "guard", g: { node: par, kind: "if", test: cur, markStart, ...markInfo, ...pick(par.getThenStatement(), par.getElseStatement()) } };
  if (Node.isConditionalExpression(par)) return { t: "guard", g: { node: par, kind: "expr", test: cur, markStart, ...markInfo, ...pick(par.getWhenTrue(), par.getWhenFalse()) } };
  if (Node.isVariableDeclaration(par)) {
    const list = par.getParent();
    if (Node.isVariableDeclarationList(list) && (list.getFlags() & ts.NodeFlags.Const) !== 0 && Node.isIdentifier(par.getNameNode())) {
      return { t: "alias", decl: par, negated };
    }
    return unknown("result stored in a non-const or destructured variable");
  }
  return { t: "guard", g: { node: Node.isReturnStatement(par) ? par : cur, kind: "return", yes: undefined, no: undefined, test: cur, markStart, ...markInfo } };
}

function legacyClassifyUse(start: Node, negated0: boolean): Use {
  let cur = start;
  let negated = negated0;
  for (;;) {
    const p = cur.getParent();
    if (!p) return unknown("detached expression");
    if (
      Node.isParenthesizedExpression(p) || Node.isAsExpression(p) || Node.isNonNullExpression(p) ||
      Node.isAwaitExpression(p) || Node.isTypeAssertion(p) || Node.isSatisfiesExpression(p)
    ) {
      cur = p;
      continue;
    }
    if (Node.isPrefixUnaryExpression(p) && p.getOperatorToken() === SyntaxKind.ExclamationToken) {
      negated = !negated;
      cur = p;
      continue;
    }
    break;
  }
  const p = cur.getParent()!;
  const pick = (yes: Node | undefined, no: Node | undefined): { yes: Node | undefined; no: Node | undefined } =>
    negated ? { yes: no, no: yes } : { yes, no };
  if (Node.isIfStatement(p) && p.getExpression() === cur) {
    return { t: "guard", g: { node: p, kind: "if", ...pick(p.getThenStatement(), p.getElseStatement()) } };
  }
  if (Node.isConditionalExpression(p) && p.getCondition() === cur) {
    return { t: "guard", g: { node: p, kind: "expr", ...pick(p.getWhenTrue(), p.getWhenFalse()) } };
  }
  if (Node.isBinaryExpression(p) && p.getLeft() === cur) {
    const op = p.getOperatorToken().getKind();
    if (lit(p.getRight()) !== undefined) return { t: "ignored" };
    if (op === SyntaxKind.AmpersandAmpersandToken) return { t: "guard", g: { node: p, kind: "expr", ...pick(p.getRight(), undefined) } };
    if (op === SyntaxKind.BarBarToken) return { t: "guard", g: { node: p, kind: "expr", ...pick(undefined, p.getRight()) } };
    return unknown("result used in an unsupported expression");
  }
  if (Node.isReturnStatement(p)) return { t: "guard", g: { node: p, kind: "return", yes: undefined, no: undefined } };
  if (isFunctionNode(p) && (p as Node & { getBody(): Node }).getBody() === cur) {
    return { t: "guard", g: { node: cur, kind: "return", yes: undefined, no: undefined } };
  }
  if (Node.isExpressionStatement(p) || Node.isVoidExpression(p)) return { t: "ignored" };
  if (Node.isVariableDeclaration(p) && p.getInitializer() === cur) {
    const list = p.getParent();
    if (Node.isVariableDeclarationList(list) && (list.getFlags() & ts.NodeFlags.Const) !== 0 && Node.isIdentifier(p.getNameNode())) {
      return { t: "alias", decl: p, negated };
    }
    return unknown("result stored in a non-const or destructured variable");
  }
  return unknown("result passed on or used in an unsupported shape");
}

const within = (n: Node, outer: Node | undefined): boolean =>
  outer !== undefined && n.getPos() >= outer.getPos() && n.getEnd() <= outer.getEnd();

/** Statement that is a direct child of the frame body and contains `g`, or unknown when the guard sits deeper. */
function topStatement(g: Node, body: Node): Node | undefined {
  if (!Node.isBlock(body)) return undefined;
  let cur: Node = g;
  for (;;) {
    const p = cur.getParent();
    if (!p) return unknown("guard outside the function body");
    if (p === body) return cur;
    if (isFunctionNode(p)) return unknown("guard in a callback");
    if (Node.isIfStatement(p) || Node.isTryStatement(p) || Node.isSwitchStatement(p) || Node.isCaseClause(p) || Node.isDefaultClause(p) ||
        Node.isCatchClause(p) || Node.isLabeledStatement(p) || Node.isForStatement(p) || Node.isForInStatement(p) ||
        Node.isForOfStatement(p) || Node.isWhileStatement(p) || Node.isDoStatement(p)) {
      return unknown(`guard inside ${kindWord(p)}`);
    }
    if (Node.isBlock(p)) return unknown("guard inside a nested block");
    if (Node.isCallExpression(p) || Node.isNewExpression(p)) return unknown("guard inside a call argument");
    cur = p;
  }
}

const isLoop = (n: Node): boolean =>
  Node.isForStatement(n) || Node.isForInStatement(n) || Node.isForOfStatement(n) || Node.isWhileStatement(n) || Node.isDoStatement(n);

/** Is the identifier bound by a declaration inside `scope` (a loop variable or a local of the loop body)? */
function declaredWithin(id: Node, scope: Node): boolean {
  const decls = id.getSymbol()?.getDeclarations() ?? [];
  // `var` is function-scoped, so a `for (var o of …)` subject outlives the iteration.
  const blockScoped = (d: Node): boolean => {
    const v = Node.isVariableDeclaration(d) ? d : d.getFirstAncestorByKind(SyntaxKind.VariableDeclaration);
    const list = v?.getParent();
    return !Node.isVariableDeclarationList(list) || (list.getFlags() & ts.NodeFlags.BlockScoped) !== 0;
  };
  return decls.length > 0 && decls.every((d) => within(d, scope) && blockScoped(d));
}

function kindWord(n: Node): string {
  if (Node.isIfStatement(n)) return "an if branch";
  if (Node.isTryStatement(n) || Node.isCatchClause(n)) return "a try block";
  if (Node.isSwitchStatement(n) || Node.isCaseClause(n) || Node.isDefaultClause(n)) return "a switch";
  if (Node.isLabeledStatement(n)) return "a labelled statement";
  return "a loop";
}

/** Does the statement (or its tail) always leave the block? "unknown" for return/throw hidden in try/switch/loops. */
function terminates(n: Node | undefined): "yes" | "no" | "unknown" {
  if (!n) return "no";
  if ((Node.isBreakStatement(n) || Node.isContinueStatement(n)) && n.getLabel()) return "unknown"; // target not tracked
  if (Node.isReturnStatement(n) || Node.isThrowStatement(n) || Node.isBreakStatement(n) || Node.isContinueStatement(n)) return "yes";
  if (Node.isBlock(n)) {
    let unk = false;
    for (const s of n.getStatements()) {
      const t = terminates(s);
      if (t === "yes") return "yes";
      if (t === "unknown") unk = true;
    }
    return unk ? "unknown" : "no";
  }
  if (Node.isIfStatement(n)) {
    const th = terminates(n.getThenStatement());
    const el = n.getElseStatement();
    if (!el) return th === "unknown" ? "unknown" : "no";
    const e = terminates(el);
    if (th === "yes" && e === "yes") return "yes";
    return th === "unknown" || e === "unknown" ? "unknown" : "no";
  }
  if (Node.isTryStatement(n) || Node.isSwitchStatement(n) || Node.isForStatement(n) || Node.isForInStatement(n) ||
      Node.isForOfStatement(n) || Node.isWhileStatement(n) || Node.isDoStatement(n) || Node.isLabeledStatement(n)) {
    // break / continue inside count too: they target the inner switch or loop, or a label, not necessarily the frame.
    const exits = [SyntaxKind.ReturnStatement, SyntaxKind.ThrowStatement, SyntaxKind.BreakStatement, SyntaxKind.ContinueStatement];
    return exits.some((k) => n.getDescendantsOfKind(k).length > 0) ? "unknown" : "no";
  }
  return "no";
}

/** Runs unconditionally whenever the statement `top` runs (no branch, loop, short-circuit or callback in between). */
function straightLine(s: Node, top: Node): boolean {
  let cur: Node = s;
  while (cur !== top) {
    const p = cur.getParent();
    if (!p) return false;
    if (isFunctionNode(p)) return false;
    if (Node.isIfStatement(p) && p.getExpression() !== cur) return false;
    if (Node.isConditionalExpression(p) && p.getCondition() !== cur) return false;
    if (Node.isBinaryExpression(p)) {
      const k = p.getOperatorToken().getKind();
      if ((k === SyntaxKind.AmpersandAmpersandToken || k === SyntaxKind.BarBarToken || k === SyntaxKind.QuestionQuestionToken) && p.getLeft() !== cur) return false;
    }
    if (Node.isTryStatement(p) || Node.isSwitchStatement(p) || Node.isCaseClause(p) || Node.isDefaultClause(p) ||
        Node.isForStatement(p) || Node.isForInStatement(p) || Node.isForOfStatement(p) || Node.isWhileStatement(p) ||
        Node.isDoStatement(p) || Node.isCatchClause(p)) return false;
    cur = p;
  }
  return true;
}

interface Offender { node: Node; text: string }

/** Calls inside `body` (not inside nested functions) that receive `subject` as an argument or receiver. */
function subjectCalls(body: Node, subject: string, isPolicyCall: (c: CallExpression) => boolean): Offender[] {
  const out: Offender[] = [];
  const visit = (n: Node): void => {
    n.forEachChild((c) => {
      if (isFunctionNode(c)) return;
      if (Node.isCallExpression(c) || Node.isNewExpression(c)) {
        const args = c.getArguments();
        const callee = c.getExpression();
        const recv = Node.isPropertyAccessExpression(callee) ? callee.getExpression().getText() : undefined;
        const hit = args.some((a) => a.getText() === subject) || recv === subject;
        if (hit && !(Node.isCallExpression(c) && isPolicyCall(c))) out.push({ node: c, text: compact(c) });
      }
      visit(c);
    });
  };
  visit(body);
  return out.sort((a, b) => a.node.getStart() - b.node.getStart());
}

/** Can `s`, a call inside the guard's test after the verdict, be evaluated while the verdict says "no"? Unclear shapes throw Unknown. */
function runsOnNo(s: Node, test: Node, mark: Node, noValue: boolean): boolean {
  const gates: CondNode[] = [];
  let cur: Node = s;
  while (cur !== test) {
    const p = cur.getParent();
    if (!p) return unknown("call outside the guard test");
    if (Node.isBinaryExpression(p) && p.getRight() === cur) {
      const k = p.getOperatorToken().getKind();
      if (k === SyntaxKind.AmpersandAmpersandToken) gates.push(buildTree(p.getLeft(), mark));
      else if (k === SyntaxKind.BarBarToken) gates.push({ op: "not", arg: buildTree(p.getLeft(), mark) });
      else if (k !== SyntaxKind.CommaToken) return unknown("call after ?? or an unsupported operator in the guard test");
    } else if (
      !(Node.isBinaryExpression(p) || Node.isParenthesizedExpression(p) || Node.isAsExpression(p) || Node.isNonNullExpression(p) ||
        Node.isAwaitExpression(p) || Node.isPrefixUnaryExpression(p) || Node.isPropertyAccessExpression(p))
    ) {
      return unknown("call inside an unsupported part of the guard test");
    }
    cur = p;
  }
  if (gates.length === 0) return true;
  const all: CondNode = { op: "and", args: gates };
  const atoms = atomsOf(all);
  if (atoms.length > ATOM_CAP) return unknown(`more than ${ATOM_CAP} atoms in the condition`);
  const others = atoms.filter((a) => a !== POLICY);
  for (let m = 0; m < 1 << others.length; m++) {
    const env = new Map<string, boolean>(others.map((a, i) => [a, (m & (1 << i)) !== 0] as const)).set(POLICY, noValue);
    if (evaluate(all, env)) return true;
  }
  return false;
}

function checkGuard(
  g: Guard,
  body: Node,
  subject: string,
  file: string,
  callLoc: Loc,
  isPolicyCall: (c: CallExpression) => boolean,
): GuardIssue | undefined {
  const top = topStatement(g.node, body);
  const issue = (kind: "before" | "regardless" | "onNo", o: Offender): GuardIssue => ({
    kind,
    call: callLoc,
    offender: locOf(o.node, file),
    offenderText: o.text,
    subject,
  });
  const calls = subjectCalls(body, subject, isPolicyCall);
  // Continuation reachability: both guard outcomes fall through?
  let bothFall = false;
  if (g.kind === "if") {
    const ty = terminates(g.yes);
    const tn = terminates(g.no);
    if (ty === "unknown" || tn === "unknown") bothFall = false;
    else bothFall = ty === "no" && tn === "no";
  } else if (g.kind === "expr") {
    bothFall = top !== undefined && !Node.isReturnStatement(top) && !Node.isThrowStatement(top);
  }
  let unclear = false;
  if (g.kind === "if" && (terminates(g.yes) === "unknown" || terminates(g.no) === "unknown")) unclear = true;
  for (const o of calls) {
    if (g.test && g.markStart !== undefined && within(o.node, g.test) && o.node.getStart() < g.markStart) return issue("before", o);
    if (g.test && g.mark && within(o.node, g.test) && o.node.getStart() >= (g.markStart ?? 0)) {
      if (runsOnNo(o.node, g.test, g.mark, g.noValue ?? false)) return issue("onNo", o);
      continue;
    }
    if (within(o.node, g.yes) || within(o.node, g.no) || within(o.node, g.node)) continue;
    const oTop = statementOf(o.node, body);
    if (!oTop) continue;
    if (o.node.getStart() < g.node.getStart()) {
      if (oTop === top || straightLine(o.node, oTop)) return issue("before", o);
    } else if (oTop !== top && straightLine(o.node, oTop)) {
      if (bothFall) return issue("regardless", o);
      if (unclear) unknown("a return or throw inside a try, switch or loop after the guard");
    }
  }
  return undefined;
}

function statementOf(n: Node, body: Node): Node | undefined {
  let cur: Node = n;
  while (cur.getParent() && cur.getParent() !== body) cur = cur.getParent()!;
  return cur.getParent() === body ? cur : undefined;
}

/** Analyse one policy call. Throws Unknown for shapes it can't judge. */
function evalCall(
  c: CallExpression,
  file: string,
  isPolicyCall: (c: CallExpression) => boolean,
): { ok: true } | { ok: false; issue: GuardIssue } {
  const fn = c.getFirstAncestor((a) => isFunctionNode(a));
  if (!fn) return unknown("policy called at module level");
  if (!isNamedFunction(fn)) return unknown("policy called inside a callback");
  const fnBody = (fn as Node & { getBody(): Node | undefined }).getBody();
  if (!fnBody) return unknown("function without a body");
  const args = c.getArguments();
  const a0 = args[0];
  if (args.length !== 1 || !a0) return unknown("policy call without exactly one argument");
  let root: Node = a0;
  while (Node.isPropertyAccessExpression(root) || Node.isNonNullExpression(root)) root = root.getExpression();
  if (!Node.isIdentifier(root) && root.getKind() !== SyntaxKind.ThisKeyword) return unknown("subject is not a plain reference");
  // A guard in a loop body (`if (!canDispatch(o)) continue;`) is a guard of the loop iteration: the body block is the frame
  // and `continue` leaves it like `return`, but only when the subject lives in the iteration (else work after the loop is unseen).
  let body: Node = fnBody;
  const loop = c.getFirstAncestor((a) => isFunctionNode(a) || isLoop(a));
  if (loop && isLoop(loop)) {
    const st = (loop as Node & { getStatement(): Node }).getStatement();
    if (Node.isBlock(st) && within(c, st)) {
      if (root.getKind() === SyntaxKind.ThisKeyword || !declaredWithin(root, loop)) return unknown("guard in a loop whose subject is declared outside it");
      body = st;
    }
  }
  const subject = a0.getText();
  const callLoc = locOf(c, file);

  const use = classifyUse(c, false);
  if (use.t === "ignored") return { ok: false, issue: { kind: "ignored", call: callLoc } };
  if (use.t === "independent") return { ok: false, issue: { kind: "independent", call: callLoc, text: use.text } };
  if (use.t === "guard") {
    const issue = checkGuard(use.g, body, subject, file, callLoc, isPolicyCall);
    return issue ? { ok: false, issue } : { ok: true };
  }
  // const alias: classify every use in the declaring block.
  const nameNode = (use.decl as Node & { getNameNode(): Node }).getNameNode();
  const name = nameNode.getText();
  const scope = use.decl.getFirstAncestor((a) => Node.isBlock(a) || Node.isSourceFile(a)) ?? body;
  const clash = scope.getDescendants().some(
    (d) => d !== use.decl && ((Node.isVariableDeclaration(d) || Node.isParameterDeclaration(d)) && d.getName() === name),
  );
  if (clash) return unknown(`alias ${name} is redeclared in the function`);
  const refs = scope.getDescendantsOfKind(SyntaxKind.Identifier).filter((i) => {
    if (i === nameNode || i.getText() !== name) return false;
    const p = i.getParent();
    if (Node.isPropertyAccessExpression(p) && p.getNameNode() === i) return false;
    if (Node.isPropertyAssignment(p) && p.getNameNode() === i) return false;
    return true;
  });
  let guard: Guard | undefined;
  let hardUnknown: string | undefined;
  let indep: string | undefined;
  for (const r of refs) {
    if (r.getFirstAncestor((a) => isFunctionNode(a)) !== c.getFirstAncestor((a) => isFunctionNode(a))) {
      hardUnknown ??= `alias ${name} is used in a callback`;
      continue;
    }
    try {
      const u = classifyUse(r, use.negated);
      if (u.t === "guard") {
        guard = u.g;
        break;
      }
      if (u.t === "independent") indep ??= u.text;
      if (u.t === "alias") hardUnknown ??= `alias ${name} is aliased again`;
    } catch (e) {
      if (!(e instanceof Unknown)) throw e;
      hardUnknown ??= e.message;
    }
  }
  if (guard) {
    const issue = checkGuard(guard, body, subject, file, callLoc, isPolicyCall);
    return issue ? { ok: false, issue } : { ok: true };
  }
  if (hardUnknown) return unknown(hardUnknown);
  if (indep !== undefined) return { ok: false, issue: { kind: "independent", call: callLoc, text: indep } };
  return { ok: false, issue: { kind: "ignored", call: callLoc } };
}

/** The verdict for one frame function (the one that calls the policy). */
function checkFrame(p: PolicySites, frameId: string, dir: string): FrameResult {
  const file = frameId.slice(0, frameId.indexOf("#"));
  const site = (c: CallFact): string => `${c.loc.file}:${c.loc.line}`;
  const direct = p.calls.filter((c) => c.resolved && c.callee === p.policyId && c.from === frameId);
  if (direct.length === 0) return { state: "unknown", frame: frameId, site: file, reason: "policy is called from a nested function" };
  const sf = load(dir, file);
  if (!sf) return { state: "unknown", frame: frameId, site: file, reason: "source file not readable" };
  const policyPos = new Set(p.calls.filter((c) => c.resolved && c.callee === p.policyId && c.loc.file === file).map((c) => `${c.loc.line}:${c.loc.column}`));
  const isPolicyCall = (n: CallExpression): boolean => {
    const { line, column } = n.getSourceFile().getLineAndColumnAtPos(n.getStart());
    return policyPos.has(`${line}:${column}`);
  };
  let firstIssue: { frame: string; issue: GuardIssue } | undefined;
  let firstUnknown: FrameResult | undefined;
  for (const fact of direct) {
    const pos = sf.compilerNode.getPositionOfLineAndCharacter(fact.loc.line - 1, fact.loc.column - 1);
    let n: Node | undefined = sf.getDescendantAtPos(pos);
    while (n && !(Node.isCallExpression(n) && n.getStart() === pos && isPolicyCall(n))) n = n.getParent();
    if (!n || !Node.isCallExpression(n)) {
      firstUnknown ??= { state: "unknown", frame: frameId, site: site(fact), reason: "policy call not found in the syntax tree" };
      continue;
    }
    try {
      const r = evalCall(n, file, isPolicyCall);
      if (r.ok) return { state: "ok" };
      firstIssue ??= { frame: frameId, issue: r.issue };
    } catch (e) {
      if (!(e instanceof Unknown)) throw e;
      firstUnknown ??= { state: "unknown", frame: frameId, site: site(fact), reason: e.message };
    }
  }
  if (firstUnknown) return firstUnknown;
  return { state: "issue", ...firstIssue! };
}

const memo = new WeakMap<PolicySites, Map<string, Map<string, FrameResult>>>();

/** Guard verdict per handler (by FunctionFact id); handlers that don't delegate are absent. */
export function guardResults(p: PolicySites, dir: string): Map<string, FrameResult & { path: string[] }> {
  let byDir = memo.get(p);
  if (!byDir) memo.set(p, (byDir = new Map()));
  let frames = byDir.get(dir);
  if (!frames) byDir.set(dir, (frames = new Map()));
  const out = new Map<string, FrameResult & { path: string[] }>();
  for (const h of p.handlers) {
    if (!h.delegation || h.delegation.length < 2) continue;
    const frame = h.delegation[h.delegation.length - 2]!;
    let r = frames.get(frame);
    if (!r) frames.set(frame, (r = checkFrame(p, frame, dir)));
    out.set(h.fn.id, { ...r, path: h.delegation });
  }
  return out;
}

/** notChecked entries for guards the check could not analyse. */
export function guardNotChecked(p: PolicySites, dir: string): { site: string; reason: string }[] {
  const seen = new Map<string, { site: string; reason: string }>();
  for (const r of guardResults(p, dir).values()) {
    if (r.state !== "unknown") continue;
    const e = { site: r.site, reason: `CHG-002 ${p.policy}: guard in ${r.frame.slice(r.frame.indexOf("#") + 1)} not analysed (${r.reason})` };
    seen.set(`${e.site}\u0000${e.reason}`, e);
  }
  return [...seen.values()];
}
