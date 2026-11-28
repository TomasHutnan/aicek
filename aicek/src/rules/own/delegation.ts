/**
 * CHG-002 (rules.md): a `used_by` handler doesn't delegate to its policy.
 *
 * Per handler of each policy:
 * - every decision site inside the handler (an inline copy of the body or of its negation) is a finding
 *   at that condition's line (challenge.md: flag the inline condition when the parser finds it);
 * - a handler without an inline site that doesn't reach the policy within MAX_HOPS calls is a finding
 *   at the handler start (FunctionFact.loc).
 * A handler that delegates and also copies the condition is flagged at the copy (it is still an edit site).
 *
 * The probe row ("after 1 edit at …") is not computed here: the engine appends `probeEvidence(probe)`
 * via `attachProbeEvidence` once the probe has run.
 */
import { z } from "zod";
import { policySeverity } from "../../config/schema.js";
import { condText } from "../../facts/index.js";
import { occurrenceOrdinals, fingerprint } from "../../report/assemble.js";
import type { Evidence, Finding, ProbeResult, RuleContext, RuleKind } from "../../types.js";
import { fallbackFix, generateFix } from "./fix.js";
import { guardResults, type GuardIssue } from "./guard.js";
import { MAX_HOPS, policySites, type PolicyHandler, type PolicySite, type PolicySites } from "./policy.js";

export const CHG_002 = "CHG-002";

export const policyRuleConfigSchema = z.strictObject({
  /** Restrict to one policy; absent = every policy in config order. */
  policy: z.string().min(1).optional(),
});
export type PolicyRuleConfig = z.output<typeof policyRuleConfigSchema>;

/** Policies a rule instance covers, in config order. */
export function selectedPolicies(ctx: RuleContext<PolicyRuleConfig>): string[] {
  const all = Object.keys(ctx.config.policies);
  const one = ctx.rule.config?.policy;
  return one === undefined ? all : all.filter((n) => n === one);
}

/** `inline \`!o.ready || o.hold\` ≡ ¬canDispatch`, pointing at the policy body. */
export function equivalenceEvidence(p: PolicySites, s: PolicySite, word: "inline" | "copy"): Evidence {
  const body = p.body!;
  return {
    kind: "equivalence",
    message: `${word} \`${s.cond.text}\` ≡ ${s.polarity === "negated" ? "¬" : ""}${p.policy}`,
    loc: { ...body.loc },
    snippet: body.text,
  };
}

/** Normalised code for fingerprints: policy name + canonical condition (never a line). */
export function siteNormCode(p: PolicySites, s: PolicySite): string {
  return `${p.policy}:${condText(s.cond.normalized!)}`;
}

interface Draft {
  finding: Omit<Finding, "fingerprint">;
  symbolPath: string;
  normCode: string;
}

/** The owner's `hint` as a note evidence item (never the fix). */
export function hintEvidence(p: PolicySites): Evidence[] {
  return p.config.hint !== undefined ? [{ kind: "note", message: p.config.hint }] : [];
}

function handlerDrafts(p: PolicySites, h: PolicyHandler, severity: Finding["severity"], dir: string | undefined): Draft[] {
  const base = {
    rule: CHG_002,
    subject: p.policy,
    severity,
    symbol: h.fn.id,
    cost: { sites: p.editSites },
  };
  const guard = dir !== undefined ? guardDraft(p, h, severity, dir) : [];
  if (h.sites.length > 0) {
    return [...h.sites.map((s) => {
      const evidence: Evidence[] = [equivalenceEvidence(p, s, "inline")];
      if (h.delegation) evidence.push(pathEvidence(h.delegation));
      evidence.push(...hintEvidence(p));
      const gen = generateFix(dir, p, s);
      return {
        finding: {
          ...base,
          file: s.cond.loc.file,
          line: s.cond.loc.line,
          message: h.delegation
            ? `handler repeats the shared ${p.policy} inline`
            : `handler does not use the shared ${p.policy}`,
          evidence,
          fix: gen.fix,
          ...(gen.edits ? { edits: gen.edits } : {}),
        },
        symbolPath: h.fn.id,
        normCode: siteNormCode(p, s),
      };
    }), ...guard];
  }
  if (h.delegation) return guard;
  if (!p.fn) return [];
  return [
    {
      finding: {
        ...base,
        file: h.fn.file,
        line: h.fn.loc.line,
        message: `handler does not use the shared ${p.policy}`,
        evidence: [
          {
            kind: "note",
            message: `no call path to ${p.policyId} within ${MAX_HOPS} calls`,
            loc: { ...p.fn.loc },
          },
          ...hintEvidence(p),
        ],
        fix: fallbackFix(p.policy),
      },
      symbolPath: h.fn.id,
      normCode: `${p.policy}:no-delegation`,
    },
  ];
}

/** CHG-002 findings for a handler that reaches the policy but doesn't use its verdict (guard.ts). */
function guardDraft(p: PolicySites, h: PolicyHandler, severity: Finding["severity"], dir: string): Draft[] {
  const r = guardResults(p, dir).get(h.fn.id);
  if (!r || r.state !== "issue") return [];
  const issue: GuardIssue = r.issue;
  const frameName = r.frame === h.fn.id ? "handler" : `helper ${r.frame.slice(r.frame.indexOf("#") + 1)}`;
  const at = (l: { file: string; line: number }): string => `${l.file}:${l.line}`;
  const evidence: Evidence[] = [];
  let message: string;
  let fix: string;
  let norm: string;
  if (issue.kind === "ignored") {
    message = `${frameName} calls ${p.policy} but ignores the result`;
    evidence.push({ kind: "location", message: `${p.policy} is called here and its result decides nothing`, loc: { ...issue.call } });
    fix = `branch on the result before any other work: if (!${p.policy}(…)) return …;`;
    norm = `${p.policy}:guard-ignored`;
  } else if (issue.kind === "independent") {
    message = `the ${p.policy} result can't change the outcome of \`${issue.text}\``;
    evidence.push({ kind: "location", message: `${p.policy} is called here, but the surrounding condition ignores its value`, loc: { ...issue.call } });
    fix = `make the condition depend on ${p.policy}(…), e.g. if (!${p.policy}(…)) return …;`;
    norm = `${p.policy}:guard-independent:${issue.text}`;
  } else {
    const how =
      issue.kind === "before" ? `runs before the ${p.policy} check`
      : issue.kind === "onNo" ? `runs when ${p.policy} says no`
      : `runs whichever way the ${p.policy} check goes`;
    message = `${issue.offenderText} at ${at(issue.offender)} ${how}`;
    evidence.push(
      { kind: "location", message: `${issue.offenderText} receives ${issue.subject}`, loc: { ...issue.offender } },
      { kind: "location", message: `${p.policy}(${issue.subject}) is checked here`, loc: { ...issue.call } },
    );
    fix = issue.kind === "onNo"
      ? `evaluate ${issue.offenderText} only when ${p.policy}(${issue.subject}) is true`
      : issue.kind === "before"
      ? `check ${p.policy}(${issue.subject}) before ${issue.offenderText}`
      : `return early when ${p.policy}(${issue.subject}) is false, before ${issue.offenderText}`;
    norm = `${p.policy}:guard-${issue.kind}:${issue.offenderText}`;
  }
  if (h.delegation) evidence.push(pathEvidence(h.delegation));
  evidence.push(...hintEvidence(p));
  return [
    {
      finding: {
        rule: CHG_002,
        subject: p.policy,
        severity,
        symbol: h.fn.id,
        cost: { sites: p.editSites },
        file: issue.call.file,
        line: issue.call.line,
        message,
        evidence,
        fix,
      },
      symbolPath: h.fn.id,
      normCode: norm,
    },
  ];
}

export function pathEvidence(path: readonly string[]): Evidence {
  return { kind: "path", message: `delegates: ${path.join(" → ")}` };
}

/** Turn drafts (in source order) into findings with occurrence-ordinal fingerprints. */
export function withFingerprints(drafts: readonly Draft[]): Finding[] {
  const ords = occurrenceOrdinals(drafts.map((d) => ({ rule: d.finding.rule, symbolPath: d.symbolPath, normCode: d.normCode })));
  return drafts.map((d, i) => ({ ...d.finding, fingerprint: fingerprint(d.finding.rule, d.symbolPath, d.normCode, ords[i]!) }));
}

/** CHG-002 findings for one policy (pure; used by the RuleKind and directly by tests/engine). */
export function delegationFindings(p: PolicySites, dir?: string): Finding[] {
  const severity = policySeverity(p.config, CHG_002);
  return withFingerprints(p.handlers.flatMap((h) => handlerDrafts(p, h, severity, dir)));
}

/** The probe row as CHG-002 evidence: `after 1 edit at src/orders/policy.ts:3: portal PASS, api FAIL, batch FAIL`. */
export function probeEvidence(probe: ProbeResult): Evidence {
  const cells = probe.columns.map((c) => `${c} ${probe.oneEdit[c] ?? "FAIL"}`).join(", ");
  return { kind: "probe", message: `after 1 edit at ${probe.canonicalSite}: ${cells}` };
}

/**
 * Engine hook: append the probe row to every CHG-002 finding of a policy that has a probe result.
 * Returns new findings; evidence is not part of the fingerprint, so fingerprints are unchanged.
 */
export function attachProbeEvidence(findings: readonly Finding[], probes: readonly ProbeResult[]): Finding[] {
  const byPolicy = new Map(probes.map((p) => [p.policy, p] as const));
  return findings.map((f) => {
    const probe = f.rule === CHG_002 && f.subject !== undefined ? byPolicy.get(f.subject) : undefined;
    return probe ? { ...f, evidence: [...f.evidence, probeEvidence(probe)] } : f;
  });
}

export const delegationRule: RuleKind<PolicyRuleConfig> = {
  kind: "delegation",
  version: "1",
  configSchema: policyRuleConfigSchema,
  async check(ctx) {
    return selectedPolicies(ctx).flatMap((name) => delegationFindings(policySites(ctx, name), ctx.headDir));
  },
};
