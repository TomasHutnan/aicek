/**
 * Convention adapter `uses: ast-grep` (config-format.md#conventionsname).
 *
 * Runs the pinned `ast-grep scan --rule <file> --json=stream` in the snapshot directory and maps each match to
 * a Finding: rule = the convention key, severity from the aicek config (the rule file's own severity is
 * ignored), line/column from the match range (1-based), message from the rule, evidence = the matched text,
 * fix from the rule's `fix` (ast-grep expands single metavariables; `$$$` stays literal).
 *
 * The fingerprint is (key, enclosing function or `<module>`, whitespace-normalised matched text, ordinal);
 * never a line, so moving code doesn't make an old finding new.
 *
 * Limits are declared, not guessed: a missing/invalid rule file, a failed run or unparseable output makes
 * the engine report one `notChecked` entry (NotCheckedError) instead of a verdict-changing error.
 */
import { run } from "../../util/exec.js";
import { NotCheckedError } from "../../errors.js";
import { fingerprintAll } from "../../report/assemble.js";
import type { Finding, FixEdit, RuleContext, RuleKind } from "../../types.js";
import {
  AICEK_ROOT, conventionRuleConfigSchema, enclosingSymbol, normText, ruleFilePath, scanRoots, scopeMatcher, stderrSummary,
  type ConventionRuleConfig,
} from "./common.js";

/** The binary name; `sg` is deprecated and prints a banner. */
export const AST_GREP_BIN = "ast-grep";
const TIMEOUT_MS = 120_000;

interface Pos { line: number; column: number }
interface AgMatch {
  text: string;
  file: string;
  range: { start: Pos; end: Pos };
  lines?: string;
  message?: string;
  replacement?: string;
}

function parseMatches(stdout: string): AgMatch[] {
  const out: AgMatch[] = [];
  for (const line of stdout.split("\n")) {
    if (line.trim() === "") continue;
    let v: unknown;
    try {
      v = JSON.parse(line);
    } catch {
      throw new NotCheckedError("ast-grep output was not JSON");
    }
    const m = v as Partial<AgMatch>;
    const r = m.range;
    if (typeof m.text !== "string" || typeof m.file !== "string" || !r || typeof r.start?.line !== "number" || typeof r.end?.line !== "number") {
      throw new NotCheckedError("ast-grep output had an unexpected shape");
    }
    out.push(m as AgMatch);
  }
  return out;
}

function fixOf(m: AgMatch, file: string): { fix: string; edits: FixEdit[] } | null {
  if (typeof m.replacement !== "string") return null;
  const { start, end } = m.range;
  const edit: FixEdit = { file, line: start.line + 1, column: start.column + 1, endLine: end.line + 1, endColumn: end.column + 1, replacement: m.replacement };
  // The fixed source line when the match sits on one line, else just the replacement text.
  let fix = m.replacement;
  if (start.line === end.line && typeof m.lines === "string") {
    const before = m.lines.slice(0, start.column);
    const after = m.lines.slice(end.column);
    fix = `${before}${m.replacement}${after}`.trim();
  }
  return { fix, edits: [edit] };
}

export const astGrep: RuleKind<ConventionRuleConfig> = {
  kind: "ast-grep",
  version: "1",
  configSchema: conventionRuleConfigSchema,
  async check(ctx: RuleContext<ConventionRuleConfig>): Promise<Finding[]> {
    const { name, rule, severity } = ctx.rule.config;
    const rf = ruleFilePath(ctx.headDir, rule);
    if ("problem" in rf) throw new NotCheckedError(`${name}: ${rf.problem}`);
    const roots = scanRoots(ctx.config, ctx.headDir);
    if (roots.length === 0) return [];
    const r = await run(AST_GREP_BIN, ["scan", "--rule", rf.path, "--json=stream", ...roots], {
      cwd: ctx.headDir,
      binRoots: [AICEK_ROOT],
      timeoutMs: TIMEOUT_MS,
    }).catch((e: unknown) => {
      throw new NotCheckedError(`${name}: ast-grep could not run: ${(e as Error).message}`);
    });
    // Exit 0 = ok, 1 = matches of error-level rules. Anything else is a failed run (bad rule file, crash, timeout).
    if (r.exitCode > 1) throw new NotCheckedError(`${name}: ast-grep failed (exit ${r.exitCode}): ${stderrSummary(r.stderr) || "no message"}`);
    let matches: AgMatch[];
    try {
      matches = parseMatches(r.stdout);
    } catch (e) {
      if (e instanceof NotCheckedError) throw new NotCheckedError(`${name}: ${e.message}`);
      throw e;
    }

    const inScope = scopeMatcher(ctx.config);
    const items = matches
      .map((m) => ({ m, file: m.file.replace(/^\.\//, "").replaceAll("\\", "/") }))
      .filter((x) => inScope(x.file))
      .sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : a.m.range.start.line - b.m.range.start.line || a.m.range.start.column - b.m.range.start.column));
    const prints = fingerprintAll(items.map((x) => ({
      rule: name,
      symbolPath: enclosingSymbol(ctx.head.functions, x.file, x.m.range.start.line + 1),
      normCode: normText(x.m.text),
    })));
    return items.map((x, i): Finding => {
      const fix = fixOf(x.m, x.file);
      const line = x.m.range.start.line + 1;
      return {
        rule: name,
        severity,
        file: x.file,
        line,
        symbol: enclosingSymbol(ctx.head.functions, x.file, line),
        message: x.m.message && x.m.message !== "" ? x.m.message : `matches ${rule}`,
        evidence: [{ kind: "location", message: "matched", loc: { file: x.file, line, column: x.m.range.start.column + 1 }, snippet: x.m.text }],
        ...(fix ? { fix: fix.fix, edits: fix.edits } : {}),
        fingerprint: prints[i]!,
      };
    });
  },
};
