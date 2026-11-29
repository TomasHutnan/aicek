/**
 * DUP-001 (rules.md): a condition outside every `used_by` handler (and outside the policy itself) is
 * equivalent to a policy's body or to its negation (a reject-form copy). Searches all of `source`;
 * the same match inside a handler is CHG-002's evidence, not a DUP-001 finding.
 */
import { policySeverity } from "../../config/schema.js";
import type { Evidence, Finding, RuleKind } from "../../types.js";
import { chainKeys, groupByChain } from "./chain.js";
import { generateFix } from "./fix.js";
import { equivalenceEvidence, hintEvidence, policyRuleConfigSchema, selectedPolicies, siteNormCode, withFingerprints, type PolicyRuleConfig } from "./delegation.js";
import { policySites, type PolicySites } from "./policy.js";

export const DUP_001 = "DUP-001";

/** DUP-001 findings for one policy. */
export function conditionCloneFindings(p: PolicySites, dir?: string): Finding[] {
  const severity = policySeverity(p.config, DUP_001);
  const labels = p.handlers.map((h) => h.label);
  const outside = p.copies.filter((s) => s.role === "outside");
  // One decision re-tested in an if / else-if (or ternary) chain is one site: the first test leads.
  const groups = groupByChain(outside, (s) => s.cond, chainKeys(dir, outside.map((s) => s.cond)));
  const all = p.copies.filter((s) => s.role !== "outside");
  const sites = 1 + all.length + groups.length;
  const drafts = groups
    .map((g) => {
      const s = g[0]!;
      const evidence: Evidence[] = [
        equivalenceEvidence(p, s, "copy"),
        ...g.slice(1).map((r): Evidence => ({ kind: "note", message: `the same decision is re-tested at line ${r.cond.loc.line} of the same chain`, loc: { ...r.cond.loc } })),
        { kind: "note", message: `outside every used_by handler (${labels.length ? labels.join(", ") : "none resolved"})` },
        ...hintEvidence(p),
      ];
      const gen = generateFix(dir, p, s);
      return {
        finding: {
          rule: DUP_001,
          subject: p.policy,
          severity,
          file: s.cond.loc.file,
          line: s.cond.loc.line,
          ...(s.cond.inFunction !== null ? { symbol: s.cond.inFunction } : {}),
          message: `condition copies the shared ${p.policy}`,
          evidence,
          cost: { sites },
          fix: gen.fix,
          ...(gen.edits ? { edits: gen.edits } : {}),
        },
        symbolPath: s.symbolPath,
        normCode: siteNormCode(p, s),
      };
    });
  return withFingerprints(drafts);
}

export const conditionCloneRule: RuleKind<PolicyRuleConfig> = {
  kind: "condition-clone",
  version: "1",
  configSchema: policyRuleConfigSchema,
  async check(ctx) {
    return selectedPolicies(ctx).flatMap((name) => conditionCloneFindings(policySites(ctx, name), ctx.headDir));
  },
};
