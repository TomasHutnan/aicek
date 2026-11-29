/**
 * TST-005: changed lines that no test runs (rules.md#tst-006-and-tst-005-details).
 * Needs measured coverage (`ctx.coverage`, the head LCOV) and diff mode. For each changed source file the
 * changed lines are the head-side `git diff -U0` ranges (`ChangedFile.addedLines`); a line counts when LCOV
 * has a DA record for it with 0 hits. Lines are grouped by their innermost function (top level per file),
 * one finding per group. A file with no LCOV record is COV-001's business and gets nothing here.
 */
import picomatch from "picomatch";
import { z } from "zod";
import { fingerprintAll } from "../../report/assemble.js";
import type { Evidence, Finding, FunctionFact, RuleContext, RuleKind } from "../../types.js";
import { byteCompare } from "../../util/sort.js";
import { reportDetail } from "../../util/progress.js";

export const DIFF_COVERAGE_RULE = "TST-005";

export const diffCoverageConfigSchema = z.strictObject({});
export type DiffCoverageConfig = z.output<typeof diffCoverageConfigSchema>;

/** "5–7, 10": consecutive sorted lines merged into ranges. */
export function formatLines(lines: readonly number[]): string {
  const parts: string[] = [];
  for (let i = 0; i < lines.length; ) {
    let j = i;
    while (j + 1 < lines.length && lines[j + 1] === lines[j]! + 1) j++;
    parts.push(j > i ? `${lines[i]}–${lines[j]}` : `${lines[i]}`);
    i = j + 1;
  }
  return parts.join(", ");
}

const MAX_EVIDENCE = 10;

export const diffCoverage: RuleKind<DiffCoverageConfig> = {
  kind: "diff-coverage",
  version: "1",
  configSchema: diffCoverageConfigSchema,
  async check(ctx: RuleContext<DiffCoverageConfig>): Promise<Finding[]> {
    if (ctx.baseDir === undefined || ctx.config.builtins.diff_coverage === false || !ctx.coverage) return [];
    const isSource = picomatch(ctx.config.source, { dot: true });
    const isTest = picomatch(ctx.config.tests, { dot: true });
    const isExcluded = ctx.config.exclude.length > 0 ? picomatch(ctx.config.exclude, { dot: true }) : () => false;

    const out: { file: string; line: number; symbol: string; message: string; evidence: Evidence[]; normCode: string }[] = [];
    let diffNo = 0;
    for (const c of ctx.diff) {
      reportDetail({ detail: `diff coverage of ${c.path}`, current: ++diffNo, total: ctx.diff.length });
      if (c.status === "deleted" || !c.addedLines || !isSource(c.path) || isTest(c.path) || isExcluded(c.path)) continue;
      const lcov = ctx.coverage.files.get(c.path);
      if (!lcov) continue;
      const uncovered: number[] = [];
      for (const [lo, hi] of c.addedLines) {
        for (let l = lo; l <= hi; l++) if (lcov.lines.get(l) === 0) uncovered.push(l);
      }
      if (uncovered.length === 0) continue;
      const fns = ctx.head.functions.filter((f) => f.file === c.path);
      const groups = new Map<string, { name: string; lines: number[] }>();
      for (const l of uncovered) {
        let best: FunctionFact | undefined;
        for (const f of fns) {
          if (f.span.startLine > l || f.span.endLine < l) continue;
          if (!best || f.span.endLine - f.span.startLine < best.span.endLine - best.span.startLine) best = f;
        }
        const key = best?.id ?? `${c.path}#<module>`;
        const g = groups.get(key) ?? { name: best ? best.id.slice(best.id.indexOf("#") + 1) : "the top level", lines: [] };
        g.lines.push(l);
        groups.set(key, g);
      }
      for (const [symbol, g] of groups) {
        const n = g.lines.length;
        out.push({
          file: c.path,
          line: g.lines[0]!,
          symbol,
          message: `${n} changed line${n === 1 ? "" : "s"} in ${g.name} never run by a test (line${n === 1 ? "" : "s"} ${formatLines(g.lines)})`,
          evidence: g.lines.slice(0, MAX_EVIDENCE).map((l): Evidence => ({ kind: "location", message: "changed line with 0 hits", loc: { file: c.path, line: l, column: 1 } })),
          normCode: "uncovered",
        });
      }
    }
    out.sort((x, y) => byteCompare(x.file, y.file) || x.line - y.line || byteCompare(x.symbol, y.symbol));
    const fps = fingerprintAll(out.map((d) => ({ rule: DIFF_COVERAGE_RULE, symbolPath: d.symbol, normCode: d.normCode })));
    return out.map((d, i) => ({
      rule: DIFF_COVERAGE_RULE,
      severity: ctx.rule.severity,
      file: d.file,
      line: d.line,
      symbol: d.symbol,
      message: d.message,
      evidence: d.evidence,
      fingerprint: fps[i]!,
    }));
  },
};
