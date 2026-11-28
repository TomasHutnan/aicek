/**
 * Drafting a policy's `experiment` block from the prose of the next requirement (reconfig.md#drafting-an-experiment).
 * The model returns {requirement, testFile}; nothing it says is trusted: the requirement must parse and type-check at
 * the policy site, the test file must be a safe new `.req.ts`, and the tests must fail on the unmodified snapshot and
 * pass for the delegating entry points once the requirement is injected (probe.md step 0). Only then is it proposed.
 */
import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, posix } from "node:path";
import picomatch from "picomatch";
import { stringify } from "yaml";
import { z } from "zod";
import { canonicalRepoPath } from "../config/protected.js";
import { loadConfig } from "../config/load.js";
import { ConfigError } from "../errors.js";
import { Injector, type PreparedSite, type ProbeSite } from "../probe/inject.js";
import { runRequirementTests, Workspace, type TestRun } from "../probe/run.js";
import { policySitesIn, type PolicySites } from "../rules/own/policy.js";
import { policySymbol } from "../config/schema.js";
import { ts } from "ts-morph";
import { byteCompare } from "../util/sort.js";
import type { DraftContext, DraftResult, LlmClient } from "./draft.js";
import { applyProposals } from "./render.js";
import { capEvidence } from "./mine.js";
import type { Proposal } from "./types.js";

const experimentDraftSchema = z.strictObject({
  requirement: z.string(),
  testFile: z.strictObject({ path: z.string(), content: z.string() }),
  explanation: z.string(),
});
type ExperimentDraft = z.output<typeof experimentDraftSchema>;

export const EXPERIMENT_JSON_SCHEMA = z.toJSONSchema(experimentDraftSchema) as Record<string, unknown>;

export const EXPERIMENT_SYSTEM_PROMPT = `You write the change experiment of one aicek policy: the NEXT requirement of the project, as a boolean expression plus requirement tests. Answer with JSON only.
- requirement: ONE TypeScript boolean expression over the policy's subject. The literal text $subject stands for the subject expression the policy body reads its fields from. It must be true exactly when the new requirement is met, e.g. "$subject.shippingLabel != null". Use only fields that exist in the given types; no function calls with side effects, no statements, no semicolons.
- testFile.path: a NEW repo-relative path ending in .req.ts (e.g. tests/requirements/<topic>.req.ts). It must NOT match the project's normal test globs and must not already exist.
- testFile.content: a vitest file with EXACTLY ONE top-level describe per used_by label (the describe title is the label, exactly as given), covering every label. Each describe has at least one test that a handler satisfies only once the requirement is enforced (an input that violates the requirement must be rejected) and one that shows a compliant input is still accepted. The tests must FAIL on the current code, because the requirement is not implemented yet, and must PASS once the requirement is added to the policy. Import the handlers with relative paths computed from the test file's own directory, and reuse the fixture helper if one is given. Do not use skip, only or todo.
- explanation: one short sentence on what the tests check.
Use only functions, files and fields from the context you are given.`;

const MAX_SOURCE = 4000;
const EXAMPLE = `import { describe, expect, it } from "vitest";
import { portalDispatch } from "../../src/portal.js";
import { apiDispatch } from "../../src/api.js";
import { makeOrder } from "../fixtures.js";

const handlers = { portal: portalDispatch, api: apiDispatch };

for (const [label, handler] of Object.entries(handlers)) {
  describe(label, () => {                       // one top-level describe per used_by label
    it("accepts a ready order with a label", () => {
      expect(handler(makeOrder()).status).toBe("dispatched");
    });
    it("rejects a ready order without a label", () => {
      expect(handler(makeOrder({ shippingLabel: null })).status).toBe("rejected");
    });
  });
}`;

const cap = (s: string): string => (s.length > MAX_SOURCE ? `${s.slice(0, MAX_SOURCE)}\n// ... truncated` : s);
const SKIP_DIRS = new Set(["node_modules", ".git", ".aicek", "dist", "coverage"]);
const FACTORY = /export\s+(?:function|const)\s+(?:make|create|build|new)[A-Z]\w*/;

function readText(dir: string, rel: string): string | null {
  try {
    const p = join(dir, rel);
    return lstatSync(p).isFile() ? readFileSync(p, "utf8") : null;
  } catch {
    return null;
  }
}

/** Files in the snapshot that export a test-data factory (`makeOrder`, `createUser`, ...), sorted, at most `limit`. */
function findFixtures(dir: string, limit = 2): { file: string; text: string }[] {
  const out: string[] = [];
  const walk = (rel: string, depth: number): void => {
    if (depth > 6) return;
    let names: string[];
    try {
      names = readdirSync(join(dir, rel)).sort(byteCompare);
    } catch {
      return;
    }
    for (const n of names) {
      if (SKIP_DIRS.has(n)) continue;
      const r = rel === "" ? n : `${rel}/${n}`;
      const st = lstatSync(join(dir, r));
      if (st.isSymbolicLink()) continue;
      if (st.isDirectory()) walk(r, depth + 1);
      else if (/\.(ts|mts)$/.test(n) && !/\.d\.ts$/.test(n) && /(test|spec|fixture|factor|helper|builder|mock)/i.test(r) && FACTORY.test(readText(dir, r) ?? "")) out.push(r);
    }
  };
  walk("", 0);
  return out.slice(0, limit).map((file) => ({ file, text: cap(readText(dir, file) ?? "") }));
}

function declarationLine(dir: string, file: string, line: number): string {
  return (readText(dir, file)?.split("\n")[line - 1] ?? "").trim();
}

/** Relative imports of a file, resolved to repo files that exist (types the policy talks about). */
function importedSources(dir: string, file: string, text: string): { file: string; text: string }[] {
  const out: { file: string; text: string }[] = [];
  for (const m of text.matchAll(/from\s+["'](\.[^"']+)["']/g)) {
    const base = posix.normalize(posix.join(dirname(file), m[1]!)).replace(/\.js$/, "");
    for (const cand of [`${base}.ts`, `${base}/index.ts`]) {
      const t = readText(dir, cand);
      if (t !== null) {
        out.push({ file: cand, text: cap(t) });
        break;
      }
    }
  }
  return out.slice(0, 2);
}

function userPrompt(policy: string, prose: string, ps: PolicySites, subject: string, ctx: DraftContext): string {
  const dir = ctx.dir;
  const policyText = readText(dir, ps.config.file) ?? "";
  const lines = [
    `Next requirement: ${prose}`,
    `Policy: ${policy} (${ps.policyId}), subject expression: ${subject}`,
    `Fields the decision reads: ${ps.fields.join(", ") || "(none)"}`,
    `Normal test globs (the test file must NOT match): ${ctx.loaded.config.tests.join(", ")}`,
    "used_by labels (one top-level describe each) and handlers:",
    ...ps.handlers.map((h) => `- ${h.label}: ${h.ref} | ${declarationLine(dir, h.fn.file, h.fn.loc.line)} | ${h.delegation ? "calls the policy" : "does not call the policy"}`),
    `--- ${ps.config.file} ---`,
    cap(policyText),
    ...importedSources(dir, ps.config.file, policyText).flatMap((s) => [`--- ${s.file} (types) ---`, s.text]),
  ];
  const fx = findFixtures(dir);
  if (fx.length === 0) lines.push("No test fixture helper exists; build inputs inline.");
  for (const f of fx) lines.push(`--- ${f.file} (existing test fixture helper) ---`, f.text);
  lines.push("--- example shape of a requirement test file (other repo) ---", EXAMPLE);
  return lines.join("\n");
}

/** `requirement` as one TypeScript expression, nothing else. */
export function parsesAsExpression(requirement: string): string | null {
  if (requirement.trim() === "") return "requirement is empty";
  const sf = ts.createSourceFile("req.ts", `(${requirement});`, ts.ScriptTarget.ES2022, false, ts.ScriptKind.TS);
  const diags = (sf as unknown as { parseDiagnostics?: unknown[] }).parseDiagnostics ?? [];
  if (diags.length > 0) return "requirement is not a TypeScript expression";
  const st = sf.statements;
  if (st.length !== 1 || !ts.isExpressionStatement(st[0]!) || !ts.isParenthesizedExpression(st[0]!.expression)) return "requirement must be a single expression";
  return null;
}

/** Why the test path is not acceptable, or null. Pure: repo-relative, canonical, `.req.ts`, outside the test and source globs. */
export function testPathProblem(path: string, ctx: Pick<DraftContext, "loaded" | "dir">): string | null {
  if (path.includes("\0") || path.includes("\\")) return `test path ${JSON.stringify(path)} has forbidden characters`;
  let canon: string;
  try {
    canon = canonicalRepoPath(path, "test file");
  } catch (e) {
    return `test path ${JSON.stringify(path)} is not inside the repo (${e instanceof ConfigError ? e.message.split(":").slice(-1)[0]!.trim() : "invalid"})`;
  }
  if (canon !== path) return `test path ${JSON.stringify(path)} is not canonical (${canon})`;
  if (!path.endsWith(".req.ts")) return `test path ${path} must end in .req.ts`;
  if (picomatch.scan(path).isGlob) return `test path ${path} must not contain glob characters`;
  const { config } = ctx.loaded;
  if (picomatch(config.tests, { dot: true })(path)) return `test path ${path} matches the normal test globs (${config.tests.join(", ")}); the requirement tests must fail on purpose`;
  if (picomatch(config.source, { dot: true })(path) && !(config.exclude.length > 0 && picomatch(config.exclude, { dot: true })(path))) {
    return `test path ${path} matches the source globs; put requirement tests outside source`;
  }
  try {
    lstatSync(join(ctx.dir, path));
    return `test path ${path} already exists`;
  } catch {
    return null;
  }
}

export interface ExperimentContext extends DraftContext {
  snapshot: Parameters<typeof Workspace.open>[0];
  cacheRoot?: string;
  timeoutMs?: number;
}

export async function draftExperiment(policy: string, prose: string, ctx: ExperimentContext, client: LlmClient): Promise<DraftResult> {
  const reject = (reason: string): DraftResult => ({ ok: false, reason });
  const pc = ctx.loaded.config.policies[policy];
  if (!pc) return reject(`policy ${policy} does not exist in the config`);
  if (pc.experiment) return reject(`policy ${policy} already has an experiment`);
  const ps = policySitesIn(ctx.loaded.config, ctx.facts, policy);
  if (ps.handlers.length === 0) return reject(`policy ${policy} has no resolvable used_by handlers`);
  if (!ps.body || !ps.canonicalSite) return reject(`policy ${policy} has no single-return body to inject a requirement into`);
  const policySite = ps.canonicalSite;
  const subject = policySite.cond.subject;
  if (subject === null) return reject(`policy ${policy}: the policy condition has no subject`);

  const text = await client.complete({ system: EXPERIMENT_SYSTEM_PROMPT, user: userPrompt(policy, prose, ps, subject, ctx), schemaName: "aicek_experiment", schema: EXPERIMENT_JSON_SCHEMA });
  let draft: ExperimentDraft;
  try {
    const parsed = experimentDraftSchema.safeParse(JSON.parse(text));
    if (!parsed.success) return reject(`answer does not match the experiment schema: ${parsed.error.issues[0]?.message ?? "invalid"}`);
    draft = parsed.data;
  } catch {
    return reject("answer was not JSON");
  }
  return validateExperiment(policy, prose, draft, ps, ctx, client.model);
}

async function validateExperiment(policy: string, prose: string, d: ExperimentDraft, ps: PolicySites, ctx: ExperimentContext, model: string): Promise<DraftResult> {
  const reject = (reason: string): DraftResult => ({ ok: false, reason });
  const requirement = d.requirement.trim();

  // 1. The requirement: an expression with $subject that type-checks bound at the policy site.
  if (!requirement.includes("$subject")) return reject("requirement does not reference $subject");
  const syntax = parsesAsExpression(requirement);
  if (syntax) return reject(syntax);
  const cond = ps.canonicalSite!.cond;
  const site: ProbeSite = { file: cond.loc.file, line: cond.loc.line, column: cond.loc.column, conditionId: cond.id };
  const injector = new Injector(ctx.snapshot.dir);
  const a = injector.analyse(site, requirement, policySymbol(policy, ps.config));
  if (!a.ok) return reject(`requirement can't be injected at the policy site: ${a.reason}`);
  const prepared: PreparedSite = { site: a.site, key: a.key, direction: a.direction, subject: a.subject, original: a.original, injected: a.injected, inFunction: a.inFunction };
  const rendered = injector.render([prepared]);
  if (!rendered.ok) return reject(`requirement does not type-check at the policy site: ${rendered.reason}`);

  // 2. The test path.
  const path = d.testFile.path;
  const bad = testPathProblem(path, ctx);
  if (bad) return reject(bad);
  const content = d.testFile.content.endsWith("\n") ? d.testFile.content : `${d.testFile.content}\n`;

  // 3 + 4. Run the tests in throwaway copies: unmodified snapshot, then with the requirement injected.
  const columns = ps.handlers.map((h) => h.label);
  const opts = { tests: path, columns, ...(ctx.timeoutMs !== undefined ? { timeoutMs: ctx.timeoutMs } : {}) };
  const ws = await Workspace.open(ctx.snapshot, ctx.cacheRoot);
  let sanity: TestRun;
  let injected: TestRun;
  try {
    sanity = await runRequirementTests(ws, "draft-sanity", new Map([[path, content]]), opts);
    const loadProblem = loadFailure(sanity, columns);
    if (loadProblem) return reject(loadProblem);
    const already = columns.filter((c) => sanity.status === "ran" && sanity.results[c] === "PASS");
    if (already.length > 0) return reject(`tests already pass on the unmodified code for ${already.join(", ")}; they don't test the requirement`);
    injected = await runRequirementTests(ws, "draft-injected", new Map([...rendered.files, [path, content]]), opts);
  } finally {
    await ws.close();
  }
  if (injected.status !== "ran") return reject(`tests could not run after injecting the requirement: ${injected.status === "error" ? injected.reason : "failed to load"}`);
  const delegating = ps.handlers.filter((h) => h.delegation !== null).map((h) => h.label);
  if (delegating.length === 0) return reject("no used_by handler delegates to the policy, so nothing can pass once the requirement is injected");
  const stillFailing = delegating.filter((c) => injected.results[c] !== "PASS");
  if (stillFailing.length > 0) return reject(`tests still fail for ${stillFailing.join(", ")} after injecting the requirement at the policy; they test something else than the requirement`);

  const entry = { requirement, tests: path };
  const proposal: Proposal = {
    id: `experiment:${policy}`, kind: "experiment", source: "drafted", name: policy, confidence: 1,
    support: delegating.length, opportunities: columns.length,
    evidence: capEvidence(ps.handlers.map((h) => ({ loc: `${h.fn.file}:${h.fn.loc.line}`, note: `${h.label}: ${h.ref} (${delegating.includes(h.label) ? "passes" : "fails"} with the requirement at the policy)` }))),
    summary: `drafted: experiment for ${policy}: ${requirement} (tests: ${path}; fail on current code for ${columns.join(", ")}; pass for ${delegating.join(", ")} once the policy enforces it)`,
    entry, yaml: stringify({ [policy]: { experiment: entry } }), ruleFiles: [], testFile: { path, content },
    draft: { prose, model, hits: null, explanation: d.explanation, notCovered: null },
  };
  try {
    loadConfig(ctx.loaded.path, { content: applyProposals(ctx.configText, [proposal], { comments: false }) });
  } catch (e) {
    return reject(`config with the draft is invalid: ${e instanceof Error ? e.message.split("\n")[0] : String(e)}`);
  }
  return { ok: true, proposal };
}

/** The tests must load, cover every label with at least one test, and have no other top-level describe. */
function loadFailure(r: TestRun, columns: readonly string[]): string | null {
  if (r.status === "load-error") return `test file failed to load: ${r.reason}`;
  if (r.status === "error") return `tests could not run: ${r.reason}`;
  const missing = columns.filter((c) => r.testsPerColumn[c] === 0);
  if (missing.length > 0) return `no tests for ${missing.join(", ")}: need exactly one top-level describe per used_by label`;
  if (r.otherTitles.length > 0) return `top-level describe(s) that are no used_by label: ${r.otherTitles.map((t) => JSON.stringify(t)).join(", ")}`;
  return null;
}
