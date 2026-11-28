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
import type { CallFact, Loc } from "../../types.js";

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
  | { kind: "before" | "regardless"; call: Loc; offender: Loc; offenderText: string; subject: string };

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
}

/** What a use of a boolean value does. `negated` is folded into the branches already. */
type Use = { t: "guard"; g: Guard } | { t: "ignored" } | { t: "alias"; decl: Node; negated: boolean };

function classifyUse(start: Node, negated0: boolean): Use {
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
    return n.getDescendantsOfKind(SyntaxKind.ReturnStatement).length + n.getDescendantsOfKind(SyntaxKind.ThrowStatement).length > 0 ? "unknown" : "no";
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

function checkGuard(
  g: Guard,
  body: Node,
  subject: string,
  file: string,
  callLoc: Loc,
  isPolicyCall: (c: CallExpression) => boolean,
): GuardIssue | undefined {
  const top = topStatement(g.node, body);
  const issue = (kind: "before" | "regardless", o: Offender): GuardIssue => ({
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
  const body = (fn as Node & { getBody(): Node | undefined }).getBody();
  if (!body) return unknown("function without a body");
  const args = c.getArguments();
  const a0 = args[0];
  if (args.length !== 1 || !a0) return unknown("policy call without exactly one argument");
  let root: Node = a0;
  while (Node.isPropertyAccessExpression(root) || Node.isNonNullExpression(root)) root = root.getExpression();
  if (!Node.isIdentifier(root) && root.getKind() !== SyntaxKind.ThisKeyword) return unknown("subject is not a plain reference");
  const subject = a0.getText();
  const callLoc = locOf(c, file);

  const use = classifyUse(c, false);
  if (use.t === "ignored") return { ok: false, issue: { kind: "ignored", call: callLoc } };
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
