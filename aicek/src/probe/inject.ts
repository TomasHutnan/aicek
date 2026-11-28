/**
 * CHG-003 injection (probe.md#algorithm steps 1–4): find the condition node of a decision site,
 * bind `$subject`, work out the direction, rewrite the node with ts-morph and check the edited file
 * compiles in memory.
 *
 * The ts-morph Project reads the snapshot from disk but is never saved: every edit lives in memory
 * and is undone before the next site, so the cached snapshot is never written. The caller writes
 * the edited text into an isolated copy (run.ts).
 */
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { Node, Project, SyntaxKind, ts, type SourceFile } from "ts-morph";
import { conditionSite, normalizeCondition, otherSite } from "../facts/conditions.js";
import { compactText } from "../facts/text.js";
import type { CondContext } from "../types.js";
import { byteCompare } from "../util/sort.js";

/** A decision site as the static step (DUP-001 / CHG-002 `policySites()`) lists it. */
export interface ProbeSite {
  file: string;                 // repo-relative
  line: number;                 // 1-based, of the condition node
  column: number;               // 1-based
  conditionId: string;          // ConditionFact.id (`file:line:column`)
  inHandler?: string;           // used_by label of the handler the site sits in, when known
}

export type Direction = "allow" | "reject";

/** A site that can be injected. */
export interface PreparedSite {
  site: ProbeSite;
  key: string;                  // "src/api.ts:5", the ProbeSiteRow.site
  direction: Direction;
  subject: string;
  original: string;             // the condition as written
  injected: string;             // the exact rewritten condition
  inFunction: string | null;    // name path of the enclosing function ("canDispatch", "outer.inner")
}

/** A site that can't be injected, and why (goes to Report.notChecked). */
export interface RejectedSite {
  site: ProbeSite;
  key: string;
  reason: string;
}

export type SiteAnalysis = ({ ok: true } & PreparedSite) | ({ ok: false } & RejectedSite);

/** "src/api.ts:5" */
export function siteKey(site: Pick<ProbeSite, "file" | "line">): string {
  return `${site.file}:${site.line}`;
}

/** Sorted site order: file (byte-wise), then line, then column. */
export function compareSites(a: ProbeSite, b: ProbeSite): number {
  return byteCompare(a.file, b.file) || a.line - b.line || a.column - b.column;
}

// ---------------------------------------------------------------------------
// Pure text helpers
// ---------------------------------------------------------------------------

/** The requirement with `$subject` replaced by the parenthesised subject, so `a ?? b` stays one expression. */
export function bindRequirement(requirement: string, subject: string): string {
  return requirement.replaceAll("$subject", `(${subject})`);
}

/** allow: `C → (C) && (R)`; reject: `C → (C) || !(R)`. */
export function injectedText(condition: string, direction: Direction, boundRequirement: string): string {
  return direction === "reject" ? `(${condition}) || !(${boundRequirement})` : `(${condition}) && (${boundRequirement})`;
}

// ---------------------------------------------------------------------------
// Direction
// ---------------------------------------------------------------------------

const REJECT_CALLS = new Set(["reject"]);
const ALLOW_CALLBACKS = new Set(["filter", "some", "every"]);

function lastStatement(stmt: Node): Node {
  if (Node.isBlock(stmt)) {
    const stmts = stmt.getStatements();
    return stmts.length > 0 ? lastStatement(stmts[stmts.length - 1]!) : stmt;
  }
  return stmt;
}

function calleeName(call: Node): string | null {
  if (!Node.isCallExpression(call)) return null;
  const e = call.getExpression();
  if (Node.isIdentifier(e)) return e.getText();
  if (Node.isPropertyAccessExpression(e)) return e.getName();
  return null;
}

/** True when a call chain contains `.status(4xx)` (`res.status(400).json(…)`). */
function hasStatus4xx(expr: Node | undefined): boolean {
  let cur: Node | undefined = expr;
  while (cur) {
    if (Node.isAwaitExpression(cur) || Node.isParenthesizedExpression(cur)) {
      cur = cur.getExpression();
      continue;
    }
    if (Node.isCallExpression(cur)) {
      const callee = cur.getExpression();
      if (Node.isPropertyAccessExpression(callee) && callee.getName() === "status") {
        const arg = cur.getArguments()[0];
        if (arg && Node.isNumericLiteral(arg)) {
          const v = Number(arg.getLiteralValue());
          if (v >= 400 && v < 500) return true;
        }
      }
      cur = callee;
      continue;
    }
    if (Node.isPropertyAccessExpression(cur)) {
      cur = cur.getExpression();
      continue;
    }
    return false;
  }
  return false;
}

/** A statement that ends the "no" path: `return reject(…)`, `return false`, `continue`, `throw`, `res.status(4xx)`. */
export function isRejectTerminator(stmt: Node): boolean {
  const s = lastStatement(stmt);
  if (Node.isContinueStatement(s) || Node.isThrowStatement(s)) return true;
  if (Node.isReturnStatement(s)) {
    const e = s.getExpression();
    if (!e) return false;
    if (e.getKind() === SyntaxKind.FalseKeyword) return true;
    const inner = Node.isAwaitExpression(e) ? e.getExpression() : e;
    const name = calleeName(inner);
    if (name !== null && REJECT_CALLS.has(name)) return true;
    return hasStatus4xx(e);
  }
  if (Node.isExpressionStatement(s)) return hasStatus4xx(s.getExpression());
  return false;
}

/** The statement right after `stmt` in its block, if any. */
function nextStatement(stmt: Node): Node | undefined {
  const parent = stmt.getParent();
  if (!parent || !(Node.isBlock(parent) || Node.isSourceFile(parent) || Node.isCaseClause(parent) || Node.isDefaultClause(parent))) return undefined;
  const stmts = parent.getStatements();
  const i = stmts.findIndex((s) => s === stmt);
  return i >= 0 ? stmts[i + 1] : undefined;
}

function enclosingFunction(node: Node): Node | undefined {
  for (let p = node.getParent(); p; p = p.getParent()) if (isFunctionLike(p)) return p;
  return undefined;
}

function isFunctionLike(n: Node): boolean {
  return (
    Node.isFunctionDeclaration(n) || Node.isFunctionExpression(n) || Node.isArrowFunction(n) || Node.isMethodDeclaration(n) ||
    Node.isConstructorDeclaration(n) || Node.isGetAccessorDeclaration(n) || Node.isSetAccessorDeclaration(n)
  );
}

function functionName(fn: Node): string | null {
  if (Node.isFunctionDeclaration(fn) || Node.isMethodDeclaration(fn)) return fn.getName() ?? null;
  if (Node.isArrowFunction(fn) || Node.isFunctionExpression(fn)) {
    const p = fn.getParent();
    if (Node.isVariableDeclaration(p) && Node.isIdentifier(p.getNameNode())) return p.getName();
    if (Node.isPropertyAssignment(p) || Node.isPropertyDeclaration(p)) return p.getName();
    if (Node.isFunctionExpression(fn)) return fn.getName() ?? null;
  }
  return null;
}

/** Name path of the enclosing named functions, outermost first ("outer.inner"); null at top level. */
export function functionPath(node: Node): string | null {
  const names: string[] = [];
  for (let fn = enclosingFunction(node); fn; fn = enclosingFunction(fn)) {
    const n = functionName(fn);
    if (n !== null) names.unshift(n);
  }
  return names.length > 0 ? names.join(".") : null;
}

export interface DirectionResult {
  direction: Direction | null;
  why: string;                  // short explanation, for notChecked when direction is null
}

/**
 * The direction of a condition node (probe.md step 2).
 * `policyFunction` is the policy's symbol; a `return <cond>` counts as allow only inside it.
 */
export function detectDirection(cond: Node, context: CondContext, policyFunction: string | null): DirectionResult {
  const parent = cond.getParent();
  if (context === "if" && parent && Node.isIfStatement(parent)) {
    const then = parent.getThenStatement();
    if (isRejectTerminator(then)) return { direction: "reject", why: "true branch rejects" };
    const els = parent.getElseStatement();
    const after = els ?? nextStatement(parent);
    if (after && isRejectTerminator(after)) return { direction: "allow", why: "true branch carries on, the other path rejects" };
    return { direction: null, why: "unknown direction" };
  }
  if (context === "ternary" && parent && Node.isConditionalExpression(parent)) {
    const isRejectExpr = (e: Node): boolean => {
      if (e.getKind() === SyntaxKind.FalseKeyword) return true;
      const name = calleeName(Node.isAwaitExpression(e) ? e.getExpression() : e);
      return (name !== null && REJECT_CALLS.has(name)) || hasStatus4xx(e);
    };
    if (isRejectExpr(parent.getWhenTrue())) return { direction: "reject", why: "true branch rejects" };
    if (isRejectExpr(parent.getWhenFalse())) return { direction: "allow", why: "false branch rejects" };
    return { direction: null, why: "unknown direction" };
  }
  if (context === "callback") {
    const fn = Node.isArrowFunction(parent) ? parent : enclosingFunction(cond);
    const call = fn?.getParent();
    const name = call ? calleeName(call) : null;
    if (name !== null && ALLOW_CALLBACKS.has(name)) return { direction: "allow", why: `${name} callback` };
    return { direction: null, why: "unknown direction" };
  }
  if (context === "return") {
    const fn = Node.isArrowFunction(parent) ? parent : enclosingFunction(cond);
    if (fn && policyFunction !== null && functionName(fn) === policyFunction) return { direction: "allow", why: "return inside the policy" };
    return { direction: null, why: "unknown direction" };
  }
  return { direction: null, why: "unknown direction" };
}

// ---------------------------------------------------------------------------
// Subject
// ---------------------------------------------------------------------------

/** True when the condition reads a binding of a destructured parameter (`({ ready, hold }: Order) => …`). */
function readsDestructuredParam(cond: Node): boolean {
  const ids = [cond, ...cond.getDescendants()].filter(Node.isIdentifier);
  return ids.some((id) =>
    (id.getSymbol()?.getDeclarations() ?? []).some((d) => {
      if (!Node.isBindingElement(d)) return false;
      const holder = d.getParentWhile((p) => Node.isBindingElement(p) || Node.isObjectBindingPattern(p) || Node.isArrayBindingPattern(p));
      return holder !== undefined && Node.isParameterDeclaration(holder.getParent());
    }),
  );
}

/** The subject as written in the source (`a ?? b`), given the normaliser's compact form (`a??b`). */
function subjectText(cond: Node, compact: string): string {
  for (const n of [cond, ...cond.getDescendants()]) {
    if (n.getText() === compact) return compact;
    if (Node.isExpression(n) && compactText(n) === compact) return n.getText();
  }
  return compact;
}

// ---------------------------------------------------------------------------
// Injector
// ---------------------------------------------------------------------------

interface Located {
  node: Node;
  context: CondContext;
}

function diagKey(d: ts.Diagnostic): string {
  return `${d.code}:${ts.flattenDiagnosticMessageText(d.messageText, "\n")}`;
}

/**
 * One ts-morph Project over a snapshot directory (read from disk, never saved).
 * `analyse` and `render` leave every source file as it was on disk.
 */
export class Injector {
  readonly project: Project;
  private readonly baseline = new Map<string, Map<string, number>>();

  constructor(private readonly dir: string) {
    const tsConfigFilePath = resolve(dir, "tsconfig.json");
    const common = { skipAddingFilesFromTsConfig: true };
    let project: Project | undefined;
    if (existsSync(tsConfigFilePath)) {
      try {
        project = new Project({ ...common, tsConfigFilePath, compilerOptions: { noEmit: true } });
      } catch {
        project = undefined;
      }
    }
    this.project =
      project ??
      new Project({
        ...common,
        compilerOptions: {
          target: ts.ScriptTarget.ES2022,
          module: ts.ModuleKind.NodeNext,
          moduleResolution: ts.ModuleResolutionKind.NodeNext,
          strict: true,
          skipLibCheck: true,
          noEmit: true,
        },
      });
  }

  private sourceFile(file: string): SourceFile | undefined {
    const abs = resolve(this.dir, file);
    return this.project.getSourceFile(abs) ?? (existsSync(abs) ? this.project.addSourceFileAtPath(abs) : undefined);
  }

  /** The condition node that starts at the site's position, found the way the fact extractor finds sites. */
  private locate(sf: SourceFile, site: ProbeSite): Located | undefined {
    let pos: number;
    try {
      pos = sf.compilerNode.getPositionOfLineAndCharacter(site.line - 1, site.column - 1);
    } catch {
      return undefined;
    }
    const captured = new Set<ts.Node>();
    let found: Located | undefined;
    sf.forEachDescendant((node, traversal) => {
      if (found) return traversal.stop();
      const s = conditionSite(node) ?? otherSite(node, captured);
      if (!s) return undefined;
      captured.add(s.expr.compilerNode);
      if (s.expr.getStart() === pos) found = { node: s.expr, context: s.context };
      return undefined;
    });
    return found;
  }

  /** Steps 1–3 for one site, without keeping the edit. */
  analyse(site: ProbeSite, requirement: string, policyFunction: string | null): SiteAnalysis {
    const key = siteKey(site);
    const fail = (reason: string): SiteAnalysis => ({ ok: false, site, key, reason });
    const sf = this.sourceFile(site.file);
    if (!sf) return fail("file not found");
    const loc = this.locate(sf, site);
    if (!loc) return fail("unsupported site shape: no single condition at this position");
    const cond = loc.node;

    const a = normalizeCondition(cond);
    if (a.subject === null) {
      return fail(readsDestructuredParam(cond) ? "no subject: destructured parameter" : "no subject: the condition reads no single receiver");
    }
    const subject = subjectText(cond, a.subject);
    const inFunction = functionPath(cond);
    const dir = detectDirection(cond, loc.context, policyFunction);
    if (dir.direction === null) return fail(dir.why);

    const original = cond.getText();
    const injected = injectedText(original, dir.direction, bindRequirement(requirement, subject));
    return { ok: true, site, key, direction: dir.direction, subject, original, injected, inFunction };
  }

  /** Errors of a file as a multiset of `code:message` (positions shift with an edit). */
  private errors(sf: SourceFile): Map<string, number> {
    const m = new Map<string, number>();
    for (const d of sf.getPreEmitDiagnostics()) {
      if (d.getCategory() !== ts.DiagnosticCategory.Error) continue;
      const k = diagKey(d.compilerObject);
      m.set(k, (m.get(k) ?? 0) + 1);
    }
    return m;
  }

  /**
   * Step 3–4: apply the given injections together (in memory), check every edited file for new
   * type errors, return the edited texts, and restore the files. Edits in one file go from the end
   * backwards, so earlier positions stay valid.
   */
  render(prepared: readonly PreparedSite[]): { ok: true; files: Map<string, string> } | { ok: false; reason: string } {
    const byFile = new Map<string, PreparedSite[]>();
    for (const p of prepared) byFile.set(p.site.file, [...(byFile.get(p.site.file) ?? []), p]);
    const originals = new Map<string, { sf: SourceFile; text: string }>();
    try {
      const files = new Map<string, string>();
      for (const [file, ps] of [...byFile].sort((a, b) => byteCompare(a[0], b[0]))) {
        const sf = this.sourceFile(file);
        if (!sf) return { ok: false, reason: "file not found" };
        if (!this.baseline.has(file)) this.baseline.set(file, this.errors(sf));
        originals.set(file, { sf, text: sf.getFullText() });
        const located = ps.map((p) => ({ p, loc: this.locate(sf, p.site) }));
        if (located.some((l) => !l.loc || l.loc.node.getText() !== l.p.original)) return { ok: false, reason: "site moved" };
        const starts = located.map((l) => ({ ...l, start: l.loc!.node.getStart(), end: l.loc!.node.getEnd() })).sort((a, b) => b.start - a.start);
        // A site nested inside another would be overwritten by the outer edit: refuse instead of losing it.
        for (let i = 1; i < starts.length; i++) {
          if (starts[i]!.end > starts[i - 1]!.start) return { ok: false, reason: "nested sites can't be injected together" };
        }
        for (const l of starts) {
          const node = this.locate(sf, l.p.site)!.node;
          node.replaceWithText(l.p.injected);
        }
        const before = this.baseline.get(file)!;
        const after = this.errors(sf);
        for (const [k, n] of after) {
          if (n > (before.get(k) ?? 0)) return { ok: false, reason: `not injectable: ${k.split("\n")[0]}` };
        }
        files.set(file, sf.getFullText());
      }
      return { ok: true, files };
    } finally {
      for (const { sf, text } of originals.values()) sf.replaceWithText(text);
    }
  }
}
