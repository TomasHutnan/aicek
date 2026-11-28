/**
 * DUP-001 (rules.md): a condition outside every `used_by` handler (and outside the policy itself) is
 * equivalent to a policy's body or to its negation (a reject-form copy). Searches all of `source`;
 * the same match inside a handler is CHG-002's evidence, not a DUP-001 finding.
 */
import { policySeverity } from "../../config/schema.js";
import type { Evidence, Finding, RuleKind } from "../../types.js";
import { generateFix } from "./fix.js";
import { equivalenceEvidence, hintEvidence, policyRuleConfigSchema, selectedPolicies, siteNormCode, withFingerprints, type PolicyRuleConfig } from "./delegation.js";
import { policySites, type PolicySites } from "./policy.js";

export const DUP_001 = "DUP-001";

/** DUP-001 findings for one policy. */
export function conditionCloneFindings(p: PolicySites, dir?: string): Finding[] {
  const severity = policySeverity(p.config, DUP_001);
  const labels = p.handlers.map((h) => h.label);
  const drafts = p.copies
    .filter((s) => s.role === "outside")
    .map((s) => {
      const evidence: Evidence[] = [
        equivalenceEvidence(p, s, "copy"),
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
          cost: { sites: p.editSites },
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
