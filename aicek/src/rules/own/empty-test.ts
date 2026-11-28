/**
 * TST-006: a test added or changed in the diff makes no assertion (rules.md#tst-006-and-tst-005-details).
 * `TestFact.asserts` already follows same-file helpers (<= 2 hops), so this rule only decides which tests
 * count as added or changed:
 * - added: a head test in a changed test file with no base counterpart;
 * - changed: paired with a base test that asserted, while the head does not (a helper lost its assertion);
 *   when the directly written assertions dropped, that is TST-001's finding and is not repeated.
 * `.skip` / `.todo` tests and tests without a function body are never reported. Diff mode only.
 */
import { z } from "zod";
import { fingerprintAll } from "../../report/assemble.js";
import type { Finding, RuleContext, RuleKind, TestFact } from "../../types.js";
import { byteCompare } from "../../util/sort.js";
import { pairTests } from "./test-tamper.js";

export const EMPTY_TEST_RULE = "TST-006";

export const emptyTestConfigSchema = z.strictObject({});
export type EmptyTestConfig = z.output<typeof emptyTestConfigSchema>;

const title = (t: TestFact): string => [...t.describePath, t.name].join(" > ");

export const emptyTest: RuleKind<EmptyTestConfig> = {
  kind: "empty-test",
  version: "1",
  configSchema: emptyTestConfigSchema,
  async check(ctx: RuleContext<EmptyTestConfig>): Promise<Finding[]> {
    if (ctx.baseDir === undefined || ctx.config.builtins.empty_tests === false) return [];
    const { pairs } = pairTests(ctx);
    const pairedHead = new Map(pairs.map(([b, h]) => [h, b]));
    const headFiles = new Set(ctx.diff.filter((c) => c.status !== "deleted").map((c) => c.path));

    const hits: TestFact[] = [];
    for (const h of ctx.head.tests) {
      if (!headFiles.has(h.file) || h.asserts !== false || h.modifier === "skip" || h.modifier === "todo") continue;
      const b = pairedHead.get(h);
      if (b === undefined) hits.push(h);
      else if (b.asserts === true && b.assertions.length <= h.assertions.length) hits.push(h);
    }
    hits.sort((x, y) => byteCompare(x.file, y.file) || x.loc.line - y.loc.line || byteCompare(x.id, y.id));
    const fps = fingerprintAll(hits.map((h) => ({ rule: EMPTY_TEST_RULE, symbolPath: h.id, normCode: "no-assertion" })));
    return hits.map((h, i) => ({
      rule: EMPTY_TEST_RULE,
      severity: ctx.rule.severity,
      file: h.file,
      line: h.loc.line,
      symbol: h.id,
      message: `test "${title(h)}" makes no assertion`,
      evidence: [{ kind: "location", message: "test without expect / assert / should / t.* (local helpers up to 2 calls deep included)", loc: h.loc }],
      fingerprint: fps[i]!,
    }));
  },
};
