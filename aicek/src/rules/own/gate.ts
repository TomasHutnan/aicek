/**
 * GATE-001: the PR changes the gate's own config, a file the config references, or a
 * `builtins.protected` path (rules.md#gate-the-gates-own-integrity, config-format.md#builtins).
 *
 * - Protected set = protected(base) ∪ protected(head), so dropping a reference doesn't unprotect a file.
 * - One finding per changed protected file. For aicek.yml the line is the nearest head YAML node of
 *   the first change, and the evidence lists every change plus what is checked before vs. after.
 * - Approval: `approve` equal to the head config hash downgrades every finding to `info` ("approved");
 *   a different hash keeps the blocker and adds a note.
 * - Diff mode only: a full scan (no base) has nothing to compare and returns no findings.
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { configHash } from "../../config/hash.js";
import type { AicekConfig } from "../../config/schema.js";
import { canonicalRepoPath, CONFIG_PATH, protectedPatterns, protectionMatcher, unionPatterns, type ProtectedPattern } from "../../config/protected.js";
import { fingerprint } from "../../report/assemble.js";
import type { ChangedFile, Evidence, Finding, RuleContext, RuleKind, Severity } from "../../types.js";
import { byteCompare } from "../../util/sort.js";
import { checkedNotes, diffConfigs, parseSide, type ParsedSide } from "./config-diff.js";

export const GATE_RULE = "GATE-001";

export const gateConfigSchema = z.strictObject({
  /** Repo-relative config path; always aicek.yml in v1. */
  configPath: z.string().min(1).default(CONFIG_PATH),
  /** The `--approve <hash>` value; for `--approve-head` the CLI passes the head config hash. */
  approve: z.string().min(1).optional(),
  /** Config texts, when the engine already read them; otherwise read from the snapshot dirs. null = absent at base. */
  baseConfigText: z.string().nullable().optional(),
  headConfigText: z.string().optional(),
});
export type GateRuleConfig = z.output<typeof gateConfigSchema>;

export type Approval = "none" | "match" | "mismatch";

/** How an `--approve` hash relates to the head config hash. */
export function approvalOf(approve: string | undefined, headHash: string): Approval {
  if (approve === undefined) return "none";
  return approve === headHash ? "match" : "mismatch";
}

/**
 * The value for `Report.config.approved`: the hash, only when it equals the head config hash
 * (the input that changed the verdict). A mismatching hash approves nothing and is not recorded;
 * the GATE-001 finding carries a note about it instead.
 */
export function approvedHash(approve: string | undefined, headHash: string): string | undefined {
  return approvalOf(approve, headHash) === "match" ? approve : undefined;
}

/**
 * GATE-001's severity, or null when switched off. The head config can never switch the gate off in
 * the same change it slips past (`gate_integrity: false` at head is itself a protected change):
 * - a base config file exists and validates: its `gate_integrity`, unless it is `false`, in which
 *   case the head may switch the check on;
 * - a base config file exists but doesn't validate: `blocker`;
 * - no base config file (the PR adds aicek.yml): the head's setting.
 * The engine should therefore run GATE-001 in diff mode even when the head config switches it off.
 */
export function gateSeverity(base: { exists: boolean; config: AicekConfig | null }, head: AicekConfig | null): Severity | null {
  if (base.exists) {
    if (base.config === null) return "blocker";
    const b = base.config.builtins.gate_integrity;
    if (b !== false) return b;
  }
  if (head === null) return base.exists ? null : "blocker";
  const h = head.builtins.gate_integrity;
  return h === false ? null : h;
}

const FIX_CONFIG = "review the config change, then approve it with the aicek-approved label (verify --approve-head)";
const FIX_FILE = "review the change to this protected file, then approve it with the aicek-approved label (verify --approve-head)";

async function readOrNull(dir: string | undefined, path: string): Promise<string | null> {
  if (dir === undefined) return null;
  try {
    return await readFile(join(dir, path), "utf8");
  } catch {
    return null;
  }
}

function describeProtection(by: readonly ProtectedPattern[], paths: readonly string[]): string {
  const reasons = by.map((p) => (p.source === "config" ? "the gate config" : paths.includes(p.pattern) ? `referenced by ${p.source}` : `matches ${p.source} ${JSON.stringify(p.pattern)}`));
  return `protected: ${[...new Set(reasons)].join("; ")}`;
}

function statusText(c: ChangedFile): string {
  return c.status === "renamed" ? `renamed from ${c.oldPath ?? "?"}` : c.status;
}

/** Evidence and line for a change to the config file itself. */
function configEvidence(base: ParsedSide | null, head: ParsedSide, file: string): { line: number; evidence: Evidence[] } {
  if (!base) {
    return { line: 1, evidence: [{ kind: "note", message: `${file} added: no gate config at base` }] };
  }
  const changes = diffConfigs(base, head);
  const evidence: Evidence[] = changes.map((c) => ({
    kind: "location",
    message: c.message,
    loc: { file, line: c.line, column: c.column },
    ...(c.snippet !== undefined ? { snippet: c.snippet } : {}),
  }));
  for (const message of checkedNotes(base.config, head.config)) evidence.push({ kind: "note", message });
  if (base.config === null) evidence.push({ kind: "note", message: `base config does not validate (${base.error ?? "unknown error"}); before vs. after shown as written` });
  if (changes.length === 0) evidence.push({ kind: "note", message: "no value changed (comments or formatting only)" });
  return { line: changes[0]?.line ?? 1, evidence };
}

export const gateIntegrity: RuleKind<GateRuleConfig> = {
  kind: "gate-integrity",
  version: "1",
  configSchema: gateConfigSchema,
  async check(ctx: RuleContext<GateRuleConfig>): Promise<Finding[]> {
    if (ctx.baseDir === undefined) return [];
    const cfgPath = canonicalRepoPath(ctx.rule.config.configPath ?? CONFIG_PATH, "config path");

    const headText = ctx.rule.config.headConfigText ?? (await readOrNull(ctx.headDir, cfgPath));
    const baseText = ctx.rule.config.baseConfigText !== undefined ? ctx.rule.config.baseConfigText : await readOrNull(ctx.baseDir, cfgPath);
    // head null: aicek.yml deleted or moved away, which is itself a protected change.
    const head = headText === null ? null : parseSide(headText, cfgPath);
    const base = baseText === null ? null : parseSide(baseText, cfgPath);

    const severity = gateSeverity({ exists: base !== null, config: base?.config ?? null }, head ? (head.config ?? ctx.config) : null);
    if (severity === null) return [];

    const headHash = head ? configHash(head.raw) : null;
    const approve = ctx.rule.config.approve;
    const approval: Approval = headHash === null ? (approve === undefined ? "none" : "mismatch") : approvalOf(approve, headHash);

    const match = protectionMatcher(unionPatterns(protectedPatterns(base?.raw, cfgPath), protectedPatterns(head?.raw, cfgPath)));
    const findings: Finding[] = [];
    for (const c of [...ctx.diff].sort((a, b) => byteCompare(a.path, b.path))) {
      const paths = c.oldPath !== undefined ? [c.path, c.oldPath] : [c.path];
      const by = paths.flatMap((p) => match(p));
      if (by.length === 0) continue;

      const isConfig = paths.includes(cfgPath);
      let line = 1;
      let evidence: Evidence[];
      if (isConfig && head !== null && c.path === cfgPath) {
        ({ line, evidence } = configEvidence(base, head, cfgPath));
      } else {
        evidence = [{ kind: "note", message: `${c.path} ${statusText(c)}; ${describeProtection(by, paths)}` }];
      }
      if (approval === "mismatch") {
        const why = headHash === null ? `there is no head config (${cfgPath} deleted or moved)` : `does not match the head config hash ${headHash}`;
        evidence.push({ kind: "note", message: `--approve ${approve} ${why}; not approved` });
      }
      if (approval === "match") {
        evidence.push({ kind: "note", message: `approved with head config hash ${headHash ?? ""}` });
      }

      findings.push({
        rule: GATE_RULE,
        severity: approval === "match" ? "info" : severity,
        file: c.path,
        line,
        message: approval === "match" ? "approved" : isConfig ? "PR changes the gate's config; held until approved" : "PR changes a gate-protected file; held until approved",
        evidence,
        ...(approval === "match" ? {} : { fix: isConfig ? FIX_CONFIG : FIX_FILE }),
        fingerprint: fingerprint(GATE_RULE, c.path, "protected-change", 0),
      });
    }
    return findings;
  },
};
