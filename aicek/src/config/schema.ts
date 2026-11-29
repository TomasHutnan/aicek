/**
 * Zod 4 schema for aicek.yml v1 (knowledge-base/config-format.md).
 * Every object is strict: an unknown key is a config error, never silently ignored.
 */
import { z } from "zod";

export const SEVERITIES = ["blocker", "high", "medium", "low", "info"] as const;
export const severitySchema = z.enum(SEVERITIES);

export const POLICY_CHECK_CODES = ["CHG-002", "DUP-001", "DUP-002", "CHG-003"] as const;
export const policyCheckCodeSchema = z.enum(POLICY_CHECK_CODES);

/** Default severity per policy check (config-format.md#policiesname). */
export const POLICY_CHECK_DEFAULTS: Readonly<Record<(typeof POLICY_CHECK_CODES)[number], (typeof SEVERITIES)[number]>> = {
  "CHG-002": "blocker",
  "DUP-001": "high",
  "DUP-002": "blocker",
  "CHG-003": "blocker",
};

const NAME = /^[A-Za-z_][A-Za-z0-9_-]*$/;
const nameSchema = z.string().regex(NAME, "must be an identifier (letters, digits, _ or -)");

/** `file#symbol`; both parts may contain `*` globs. */
const REF = /^[^#\s]+#[^#\s]+$/;
export const refSchema = z.string().regex(REF, "must be `file#symbol`");

const globList = z.array(z.string().min(1));

const experimentSchema = z.strictObject({
  requirement: z.string().min(1).refine((s) => s.includes("$subject"), "must reference $subject"),
  tests: z.string().min(1),
  regression: z.string().min(1).optional(),
});

const policySchema = z.strictObject({
  file: z.string().min(1),
  symbol: nameSchema.optional(),
  used_by: z.union([
    z.record(nameSchema, refSchema).refine((r) => Object.keys(r).length > 0, "must not be empty"),
    z.array(refSchema).min(1),
  ]),
  fields: z.array(z.string().min(1)).min(1).optional(),
  severity: z.union([severitySchema, z.partialRecord(policyCheckCodeSchema, severitySchema)]).optional(),
  hint: z.string().min(1).optional(),
  experiment: experimentSchema.optional(),
});

const conventionSchema = z.strictObject({
  uses: z.enum(["ast-grep", "dependency-cruiser"]),
  rule: z.string().min(1),
  severity: severitySchema,
});

const metricsSchema = z
  .strictObject({
    coverage: z
      .strictObject({
        command: z.string().min(1).optional(),
        lcov: z.string().min(1).default("coverage/lcov.info"),
      })
      .optional(),
    crap: z
      .strictObject({
        max: z.number().positive().default(30),
        severity: severitySchema.default("medium"),
      })
      .prefault({}),
    score: z
      .strictObject({
        formula: z.literal("crap_dup_sites").default("crap_dup_sites"),
        max_increase: z.number().nonnegative().nullable().default(null),
        w_entropy: z.number().nonnegative().default(0),
      })
      .prefault({}),
  })
  .prefault({});

const builtinSeverity = z.union([severitySchema, z.literal(false)]);

const builtinsSchema = z
  .strictObject({
    test_tampering: builtinSeverity.default("blocker"),
    gate_integrity: builtinSeverity.default("blocker"),
    empty_tests: builtinSeverity.default("medium"),
    diff_coverage: builtinSeverity.default("low"),
    protected: globList.default([]),
  })
  .prefault({});

const gateSchema = z
  .strictObject({
    fail_on: z.enum(["blocker", "high"]).default("blocker"),
    only_new: z.boolean().default(true),
  })
  .prefault({});

const outputSchema = z
  .strictObject({
    formats: z.array(z.enum(["text", "json", "sarif", "md", "html"])).min(1).default(["text", "json", "sarif"]),
    dir: z.string().min(1).default(".aicek/"),
    terminal: z
      .strictObject({
        color: z.enum(["auto", "always", "never"]).default("auto"),
        evidence: z.boolean().default(true),
        fix: z.boolean().default(true),
        not_checked: z.boolean().default(true),
      })
      .prefault({}),
    markdown: z
      .strictObject({
        max_findings: z.number().int().nonnegative().default(50),
        max_evidence_blocks: z.number().int().nonnegative().default(10),
        owner_table: z.boolean().default(true),
        not_checked: z.boolean().default(true),
      })
      .prefault({}),
    sarif: z.strictObject({ min_severity: severitySchema.default("info") }).prefault({}),
    witness: z.boolean().default(true),
  })
  .prefault({});

const ciSchema = z
  .strictObject({
    pr_comment: z.enum(["always", "on-failure", "never"]).default("always"),
    sarif_upload: z.boolean().default(true),
    annotations: z.boolean().default(false),
  })
  .prefault({});

/** Advisory dismissals for `aicek reconfig`; verify never reads them (config-format.md#reconfig). */
const reconfigSchema = z.strictObject({
  dismissed: z
    .array(
      z.strictObject({
        id: z.string().regex(/^[a-z][a-z-]*:\S+$/, "must be a proposal id such as `policy:<name>` or `near-miss:<hex>`"),
        reason: z.string().trim().min(1, "reason must not be empty"),
      }),
    )
    .default([])
    .superRefine((items, ctx) => {
      const seen = new Set<string>();
      items.forEach((d, i) => {
        if (seen.has(d.id)) ctx.addIssue({ code: "custom", path: [i, "id"], message: `duplicate dismissal ${d.id}` });
        seen.add(d.id);
      });
    }),
});

export const configSchema = z.strictObject({
  version: z.literal(1),
  requires: z.string().regex(/^aicek \d+\.\d+\.\d+$/, "must be `aicek X.Y.Z`"),
  language: z.literal("typescript"),
  source: globList.min(1),
  tests: globList.min(1),
  exclude: globList.default([]),
  policies: z.record(nameSchema, policySchema).default({}),
  conventions: z.record(nameSchema, conventionSchema).default({}),
  metrics: metricsSchema,
  builtins: builtinsSchema,
  gate: gateSchema,
  output: outputSchema,
  ci: ciSchema,
  reconfig: reconfigSchema.optional(),
});

/** The validated config with all defaults applied. */
export type AicekConfig = z.output<typeof configSchema>;
export type PolicyConfig = z.output<typeof policySchema>;
export type ConventionConfig = z.output<typeof conventionSchema>;
export type PolicyCheckCode = (typeof POLICY_CHECK_CODES)[number];

/** One `used_by` entry. `label` is null for a glob ref in list form: it becomes the matched symbol name. */
export interface UsedByEntry {
  label: string | null;
  file: string;
  symbol: string;
  ref: string;
}

/** `used_by` in config order. Map form keeps its labels; list form labels by symbol name (glob symbols: null). */
export function usedByEntries(policy: PolicyConfig): UsedByEntry[] {
  const split = (ref: string): { file: string; symbol: string } => {
    const i = ref.indexOf("#");
    return { file: ref.slice(0, i), symbol: ref.slice(i + 1) };
  };
  if (Array.isArray(policy.used_by)) {
    return policy.used_by.map((ref) => {
      const { file, symbol } = split(ref);
      return { label: symbol.includes("*") ? null : symbol, file, symbol, ref };
    });
  }
  return Object.entries(policy.used_by).map(([label, ref]) => ({ label, ...split(ref), ref }));
}

/** The policy's function name (`symbol`, defaulting to the policy key). */
export function policySymbol(name: string, policy: PolicyConfig): string {
  return policy.symbol ?? name;
}

/** Resolved severity of one check for one policy. */
export function policySeverity(policy: PolicyConfig, code: PolicyCheckCode): (typeof SEVERITIES)[number] {
  const s = policy.severity;
  if (s === undefined) return POLICY_CHECK_DEFAULTS[code];
  if (typeof s === "string") return s;
  return s[code] ?? POLICY_CHECK_DEFAULTS[code];
}
