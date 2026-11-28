/**
 * Convention adapter `uses: dependency-cruiser` (config-format.md#conventionsname).
 *
 * Runs the pinned `depcruise --config <file> --output-type json <roots>` in the snapshot directory; every
 * violation of the config's `forbidden` rules becomes a Finding: rule = the convention key, severity from the
 * aicek config, message = dependency-cruiser rule name (+ its comment), evidence "from → to".
 *
 * The line is the AST line of the import/export declaration in `from` whose specifier resolves to `to`
 * (found through the facts' imports and a TypeScript parse of the file); 1 when it can't be mapped
 * (cycles, dynamic imports). The fingerprint is (key, `from#<module>`, `<rule>: from → to`, ordinal), no line.
 *
 * A failed run, a missing/invalid config or unparseable output is reported as notChecked (NotCheckedError).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ts } from "ts-morph";
import { NotCheckedError } from "../../errors.js";
import { fingerprintAll } from "../../report/assemble.js";
import type { Finding, Facts, RuleContext, RuleKind } from "../../types.js";
import { run } from "../../util/exec.js";
import { AICEK_ROOT, conventionRuleConfigSchema, ruleFilePath, scanRoots, scopeMatcher, stderrSummary, type ConventionRuleConfig } from "./common.js";

export const DEPCRUISE_BIN = "depcruise";
const TIMEOUT_MS = 180_000;

interface DcViolation {
  type: string;
  from: string;
  to: string;
  rule: { severity: string; name: string };
  comment?: string;
  cycle?: { name: string }[];
}

/** Violations, with each rule's comment taken from the rule set the run reports (violations don't carry it). */
function parseViolations(stdout: string): DcViolation[] {
  let doc: unknown;
  try {
    doc = JSON.parse(stdout);
  } catch {
    throw new NotCheckedError("dependency-cruiser output was not JSON");
  }
  const vs = (doc as { summary?: { violations?: unknown } }).summary?.violations;
  if (!Array.isArray(vs)) throw new NotCheckedError("dependency-cruiser output had no summary.violations");
  const used = (doc as { summary?: { ruleSetUsed?: { forbidden?: { name?: string; comment?: string }[] } } }).summary?.ruleSetUsed?.forbidden ?? [];
  const comments = new Map(used.filter((r) => typeof r.name === "string" && typeof r.comment === "string").map((r) => [r.name!, r.comment!]));
  const out: DcViolation[] = [];
  for (const v of vs as Partial<DcViolation>[]) {
    if (typeof v.from !== "string" || typeof v.to !== "string" || typeof v.rule?.name !== "string") {
      throw new NotCheckedError("dependency-cruiser output had an unexpected violation shape");
    }
    if (v.rule.severity === "ignore") continue;
    const comment = v.comment ?? comments.get(v.rule.name);
    out.push({ ...(v as DcViolation), ...(comment !== undefined ? { comment } : {}) });
  }
  return out;
}

/** 1-based line of the import/export declaration in `file` that has module specifier `specifier`; null when none. */
function importLine(dir: string, file: string, specifier: string): number | null {
  let text: string;
  try {
    text = readFileSync(join(dir, file), "utf8");
  } catch {
    return null;
  }
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  for (const st of sf.statements) {
    if ((ts.isImportDeclaration(st) || ts.isExportDeclaration(st)) && st.moduleSpecifier && ts.isStringLiteral(st.moduleSpecifier) && st.moduleSpecifier.text === specifier) {
      return sf.getLineAndCharacterOfPosition(st.getStart(sf)).line + 1;
    }
  }
  return null;
}

function lineOf(dir: string, facts: Facts, v: DcViolation): number {
  // First specifier in file order that resolves to the target (facts list one entry per declaration).
  const imp = facts.imports.find((i) => i.file === v.from && i.resolved === v.to);
  return (imp ? importLine(dir, v.from, imp.specifier) : null) ?? 1;
}

export const depCruise: RuleKind<ConventionRuleConfig> = {
  kind: "dependency-cruiser",
  version: "1",
  configSchema: conventionRuleConfigSchema,
  async check(ctx: RuleContext<ConventionRuleConfig>): Promise<Finding[]> {
    const { name, rule, severity } = ctx.rule.config;
    const rf = ruleFilePath(ctx.headDir, rule);
    if ("problem" in rf) throw new NotCheckedError(`${name}: ${rf.problem}`);
    const roots = scanRoots(ctx.config, ctx.headDir);
    if (roots.length === 0) return [];
    const r = await run(DEPCRUISE_BIN, ["--config", rf.path, "--output-type", "json", "--no-cache", ...roots], {
      cwd: ctx.headDir,
      binRoots: [AICEK_ROOT],
      timeoutMs: TIMEOUT_MS,
    }).catch((e: unknown) => {
      throw new NotCheckedError(`${name}: dependency-cruiser could not run: ${(e as Error).message}`);
    });
    // The exit code counts error-level violations, so a non-zero code with a JSON report is a normal run.
    let violations: DcViolation[];
    try {
      violations = parseViolations(r.stdout);
    } catch (e) {
      if (!(e instanceof NotCheckedError)) throw e;
      throw new NotCheckedError(`${name}: ${e.message}: ${stderrSummary(r.stderr) || `exit ${r.exitCode}`}`);
    }

    const inScope = scopeMatcher(ctx.config);
    const items = violations
      .filter((v) => inScope(v.from))
      .map((v) => ({ v, line: lineOf(ctx.headDir, ctx.head, v) }))
      .sort((a, b) => (a.v.from < b.v.from ? -1 : a.v.from > b.v.from ? 1 : a.line - b.line || (a.v.to < b.v.to ? -1 : a.v.to > b.v.to ? 1 : a.v.rule.name < b.v.rule.name ? -1 : a.v.rule.name > b.v.rule.name ? 1 : 0)));
    const route = (v: DcViolation): string => (v.cycle && v.cycle.length > 0 ? [v.from, ...v.cycle.map((c) => c.name)].join(" → ") : `${v.from} → ${v.to}`);
    const prints = fingerprintAll(items.map(({ v }) => ({ rule: name, symbolPath: `${v.from}#<module>`, normCode: `${v.rule.name}: ${route(v)}` })));
    return items.map(({ v, line }, i): Finding => ({
      rule: name,
      severity,
      file: v.from,
      line,
      message: v.comment ? `${v.rule.name}: ${v.comment}` : v.rule.name,
      evidence: [{ kind: "path", message: route(v), loc: { file: v.from, line, column: 1 } }],
      fingerprint: prints[i]!,
    }));
  },
};
