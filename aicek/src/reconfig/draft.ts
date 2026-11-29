/**
 * Drafting from prose (reconfig.md#drafting-from-prose-optional-llm): the only LLM use in reconfig. The model proposes; everything it says is
 * then checked deterministically against the facts and the real tools. Invalid drafts are returned as
 * rejections and never written.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import OpenAI from "openai";
import { parse as parseYaml } from "yaml";
import { z } from "zod";
import { loadConfig, type LoadedConfig } from "../config/load.js";
import { severitySchema } from "../config/schema.js";
import { ConfigError } from "../errors.js";
import { AST_GREP_BIN, parseMatches } from "../rules/conventions/ast-grep.js";
import { AICEK_ROOT, scanRoots, scopeMatcher, stderrSummary } from "../rules/conventions/common.js";
import { DEPCRUISE_BIN } from "../rules/conventions/dependency-cruiser.js";
import type { Facts } from "../types.js";
import { run } from "../util/exec.js";
import { byteCompare } from "../util/sort.js";
import { applyProposals } from "./render.js";
import { capEvidence } from "./mine.js";
import { stringify } from "yaml";
import type { Proposal } from "./types.js";

export interface LlmRequest {
  system: string;
  user: string;
  schemaName: string;
  schema: Record<string, unknown>;
}
/** The one seam to the model; tests inject a fake. Returns the raw JSON text of the answer. */
export interface LlmClient {
  model: string;
  complete(req: LlmRequest): Promise<string>;
}

export const DEFAULT_BASE_URL = "https://api.telit-hackathon2026.com/v1";
export const DEFAULT_MODEL = "gpt-oss-120b";
export const SEED = 1;

/** PERUN client: bare model id, temperature 0, fixed seed, JSON-schema output. Key from the environment only. */
export function perunClient(env: NodeJS.ProcessEnv = process.env): LlmClient {
  const apiKey = env.LLM_API_KEY;
  if (!apiKey) throw new ConfigError("drafting needs LLM_API_KEY in the environment");
  const model = env.LLM_MODEL_FAST || DEFAULT_MODEL;
  const client = new OpenAI({ apiKey, baseURL: env.LLM_BASE_URL || DEFAULT_BASE_URL, maxRetries: 5, timeout: 300_000 });
  return {
    model,
    async complete(req) {
      const r = await client.chat.completions.create({
        model,
        temperature: 0,
        seed: SEED,
        messages: [
          { role: "system", content: req.system },
          { role: "user", content: req.user },
        ],
        response_format: { type: "json_schema", json_schema: { name: req.schemaName, strict: true, schema: req.schema } },
      });
      return r.choices[0]?.message?.content ?? "";
    },
  };
}

const draftSchema = z.strictObject({
  kind: z.enum(["policy", "convention"]),
  name: z.string(),
  policy_file: z.string().nullable(),
  policy_symbol: z.string().nullable(),
  used_by: z.array(z.strictObject({ label: z.string(), ref: z.string() })),
  uses: z.enum(["ast-grep", "dependency-cruiser"]).nullable(),
  severity: severitySchema.nullable(),
  rule_content: z.string().nullable(),
  explanation: z.string(),
  not_covered: z.string().nullable(),
});
type Draft = z.output<typeof draftSchema>;

export const DRAFT_JSON_SCHEMA = z.toJSONSchema(draftSchema) as Record<string, unknown>;

export const SYSTEM_PROMPT = `You turn one project rule written in prose into one entry of an aicek.yml quality config. Answer with JSON only.
Two kinds:
- "policy": a business decision that lives in ONE exported function (policy_file, policy_symbol) and that other functions must delegate to. used_by lists those functions as {label, ref}; ref is "<file>#<function name>" and must name a function from the list you are given. Set uses, severity and rule_content to null.
- "convention": a structural rule checked by a tool. uses is "ast-grep" (rule_content is a complete ast-grep rule YAML with id, language: typescript, severity, message, rule, files) or "dependency-cruiser" (rule_content is a complete JSON config: {"forbidden":[{"name","severity":"error","from":{"path"},"to":{"path"}}]}). severity is one of blocker, high, medium, low, info. Set policy_file and policy_symbol to null and used_by to [].
name is an identifier (letters, digits, _ or -). Use only functions and paths from the list. If the prose cannot become a check, still fill the closest entry and say what is missing in not_covered; otherwise not_covered is null.`;

export interface DraftContext {
  facts: Facts;
  loaded: LoadedConfig;
  configText: string;
  /** Snapshot directory the rule is run against. */
  dir: string;
}

export type DraftResult = { ok: true; proposal: Proposal } | { ok: false; reason: string };

const NAME = /^[A-Za-z_][A-Za-z0-9_-]*$/;
const MAX_FUNCTIONS = 400;

function userPrompt(prose: string, ctx: DraftContext): string {
  const fns = ctx.facts.functions.filter((f) => f.exported && !f.id.slice(f.file.length + 1).includes(".")).map((f) => f.id).sort(byteCompare);
  return [
    `Rule: ${prose}`,
    `Existing policies: ${Object.keys(ctx.loaded.config.policies).sort(byteCompare).join(", ") || "(none)"}`,
    `Existing conventions: ${Object.keys(ctx.loaded.config.conventions).sort(byteCompare).join(", ") || "(none)"}`,
    `Source globs: ${ctx.loaded.config.source.join(", ")}`,
    `Exported functions (${Math.min(fns.length, MAX_FUNCTIONS)} of ${fns.length}):`,
    ...fns.slice(0, MAX_FUNCTIONS),
  ].join("\n");
}

export async function draftRule(prose: string, ctx: DraftContext, client: LlmClient): Promise<DraftResult> {
  const text = await client.complete({ system: SYSTEM_PROMPT, user: userPrompt(prose, ctx), schemaName: "aicek_draft", schema: DRAFT_JSON_SCHEMA });
  let draft: Draft;
  try {
    const parsed = draftSchema.safeParse(JSON.parse(text));
    if (!parsed.success) return { ok: false, reason: `answer does not match the draft schema: ${parsed.error.issues[0]?.message ?? "invalid"}` };
    draft = parsed.data;
  } catch {
    return { ok: false, reason: "answer was not JSON" };
  }
  return validateDraft(prose, draft, ctx, client.model);
}

async function validateDraft(prose: string, d: Draft, ctx: DraftContext, model: string): Promise<DraftResult> {
  const reject = (reason: string): DraftResult => ({ ok: false, reason });
  const { config } = ctx.loaded;
  if (!NAME.test(d.name)) return reject(`name ${JSON.stringify(d.name)} is not an identifier`);
  const exists = d.kind === "policy" ? d.name in config.policies : d.name in config.conventions;
  if (exists) return reject(`${d.kind} ${d.name} already exists in the config`);
  const fnIds = new Set(ctx.facts.functions.map((f) => f.id));
  const base = { id: `${d.kind}:${d.name}`, kind: d.kind, source: "drafted" as const, name: d.name, confidence: 1 };
  const meta = (hits: number | null) => ({ draft: { prose, model, hits, explanation: d.explanation, notCovered: d.not_covered } });

  let proposal: Proposal;
  if (d.kind === "policy") {
    if (!d.policy_file || d.used_by.length === 0) return reject("policy draft needs policy_file and a non-empty used_by");
    const symbol = d.policy_symbol ?? d.name;
    const policyId = `${d.policy_file}#${symbol}`;
    if (!fnIds.has(policyId)) return reject(`policy function ${policyId} does not exist`);
    const used: Record<string, string> = {};
    for (const u of [...d.used_by].sort((a, b) => byteCompare(a.label, b.label))) {
      if (!fnIds.has(u.ref)) return reject(`used_by ${u.ref} does not exist`);
      if (u.label in used) return reject(`duplicate used_by label ${u.label}`);
      used[u.label] = u.ref;
    }
    const entry = { file: d.policy_file, ...(symbol !== d.name ? { symbol } : {}), used_by: used };
    proposal = {
      ...base, support: d.used_by.length, opportunities: d.used_by.length,
      evidence: capEvidence(Object.values(used).map((ref) => ({ loc: `${ref.slice(0, ref.indexOf("#"))}:${ctx.facts.functions.find((f) => f.id === ref)!.loc.line}`, note: ref }))),
      summary: `drafted: ${symbol} (${d.policy_file}) is the single decision for ${Object.keys(used).join(", ")}`,
      entry, yaml: stringify({ [d.name]: entry }), ruleFiles: [], ...meta(null),
    };
  } else {
    if (!d.uses || !d.rule_content || !d.severity) return reject("convention draft needs uses, severity and rule_content");
    const ext = d.uses === "ast-grep" ? "yml" : "json";
    const rulePath = `rules/${d.name}.${ext}`;
    const checked = await checkRule(d.uses, d.rule_content, ctx);
    if (!checked.ok) return reject(checked.reason);
    const entry = { uses: d.uses, rule: rulePath, severity: d.severity };
    proposal = {
      ...base, support: checked.hits, opportunities: checked.hits,
      evidence: capEvidence(checked.locs),
      summary: `drafted: ${d.uses} rule ${rulePath}, ${checked.hits} hit(s) on the repo today`,
      entry, yaml: stringify({ [d.name]: entry }), ruleFiles: [{ path: rulePath, content: d.rule_content.endsWith("\n") ? d.rule_content : `${d.rule_content}\n` }], ...meta(checked.hits),
    };
  }
  // The whole config must still load with the entry in it (zod schema, version, names).
  try {
    loadConfig(ctx.loaded.path, { content: applyProposals(ctx.configText, [proposal], { comments: false }) });
  } catch (e) {
    return reject(`config with the draft is invalid: ${e instanceof Error ? e.message.split("\n")[0] : String(e)}`);
  }
  return { ok: true, proposal };
}

type RuleCheck = { ok: true; hits: number; locs: { loc: string; note?: string }[] } | { ok: false; reason: string };

/** Runs the drafted rule on the snapshot with the pinned tool. Rule text lives in a temp dir outside the snapshot. */
async function checkRule(uses: "ast-grep" | "dependency-cruiser", content: string, ctx: DraftContext): Promise<RuleCheck> {
  const roots = scanRoots(ctx.loaded.config, ctx.dir);
  if (roots.length === 0) return { ok: false, reason: "no source directory to run the rule on" };
  const tmp = mkdtempSync(join(tmpdir(), "aicek-draft-"));
  try {
    if (uses === "ast-grep") {
      let doc: unknown;
      try {
        doc = parseYaml(content);
      } catch {
        return { ok: false, reason: "ast-grep rule is not valid YAML" };
      }
      if (typeof doc !== "object" || doc === null || !("rule" in doc) || !("id" in doc)) return { ok: false, reason: "ast-grep rule needs id and rule" };
      const file = join(tmp, "rule.yml");
      writeFileSync(file, content);
      const r = await run(AST_GREP_BIN, ["scan", "--rule", file, "--json=stream", ...roots], { cwd: ctx.dir, binRoots: [AICEK_ROOT], timeoutMs: 120_000 });
      if (r.exitCode > 1) return { ok: false, reason: `ast-grep rejected the rule: ${stderrSummary(r.stderr) || `exit ${r.exitCode}`}` };
      const inScope = scopeMatcher(ctx.loaded.config);
      const ms = parseMatches(r.stdout).map((m) => ({ file: m.file.replace(/^\.\//, ""), line: m.range.start.line + 1 })).filter((m) => inScope(m.file));
      return { ok: true, hits: ms.length, locs: ms.map((m) => ({ loc: `${m.file}:${m.line}` })) };
    }
    // dependency-cruiser: JSON config only, because a .cjs config would execute model-written code.
    let cfg: unknown;
    try {
      cfg = JSON.parse(content);
    } catch {
      return { ok: false, reason: "dependency-cruiser rule must be a JSON config" };
    }
    if (typeof cfg !== "object" || cfg === null || !Array.isArray((cfg as { forbidden?: unknown }).forbidden)) return { ok: false, reason: "dependency-cruiser rule needs a forbidden array" };
    const file = join(tmp, "rule.json");
    writeFileSync(file, content);
    const r = await run(DEPCRUISE_BIN, ["--config", file, "--output-type", "json", ...roots], { cwd: ctx.dir, binRoots: [AICEK_ROOT], timeoutMs: 180_000 });
    const bad = (): RuleCheck => ({ ok: false, reason: `dependency-cruiser rejected the rule: ${stderrSummary(r.stderr) || `exit ${r.exitCode}`}` });
    let vs: { from: string }[];
    try {
      const raw = (JSON.parse(r.stdout) as { summary?: { violations?: unknown } } | null)?.summary?.violations;
      if (!Array.isArray(raw) || !raw.every((v) => typeof (v as { from?: unknown } | null)?.from === "string")) return bad();
      vs = raw as { from: string }[];
    } catch {
      return bad();
    }
    return { ok: true, hits: vs.length, locs: vs.map((v) => ({ loc: `${v.from}:1` })) };
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}
