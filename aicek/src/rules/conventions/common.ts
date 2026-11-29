/** Shared pieces of the convention adapters (ast-grep, dependency-cruiser). */
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { basename, join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import picomatch from "picomatch";
import { z } from "zod";
import { severitySchema } from "../../config/schema.js";
import { canonicalRepoPath } from "../../config/protected.js";
import { ConfigError, NotCheckedError, ToolError } from "../../errors.js";
import { run } from "../../util/exec.js";
import type { AicekConfig } from "../../config/schema.js";
import type { FunctionFact } from "../../types.js";
import { reportDetail } from "../../util/progress.js";

/** Config of a convention instance, as planned by the engine (name + the config entry). */
export const conventionRuleConfigSchema = z.object({
  name: z.string().min(1),
  uses: z.string(),
  rule: z.string().min(1),
  severity: severitySchema,
});
export type ConventionRuleConfig = z.output<typeof conventionRuleConfigSchema>;

/** Install directory of aicek itself (where node_modules/.bin holds the pinned analysers). */
export const AICEK_ROOT = fileURLToPath(new URL("../../../", import.meta.url));

/** Version of an installed package of aicek, read from its package.json; undefined when absent. */
export function installedVersion(pkg: string): string | undefined {
  try {
    const text = readFileSync(join(AICEK_ROOT, "node_modules", pkg, "package.json"), "utf8");
    const v = (JSON.parse(text) as { version?: unknown }).version;
    return typeof v === "string" ? v : undefined;
  } catch {
    return undefined;
  }
}

/** `{ pkg: version }` for the registry's `deps`, empty when the package can't be read. */
export function depsOf(pkg: string): Record<string, string> {
  const v = installedVersion(pkg);
  return v === undefined ? {} : { [pkg]: v };
}

/** Absolute path of the rule file inside a snapshot, or a message why it can't be used. */
export function ruleFilePath(dir: string, rule: string): { path: string } | { problem: string } {
  let rel: string;
  try {
    rel = canonicalRepoPath(rule, "convention rule");
  } catch (e) {
    if (e instanceof ConfigError) return { problem: e.message };
    throw e;
  }
  const path = join(dir, rel);
  if (!existsSync(path)) return { problem: `rule file ${rel} not found in the snapshot` };
  // A dependency-cruiser config is executed JS: it must be a regular file whose real path stays inside the snapshot.
  let real: string;
  try {
    const root = realpathSync(dir);
    real = realpathSync(path);
    if (real !== root && !real.startsWith(root + sep)) return { problem: `rule file ${rel} resolves outside the snapshot (symlink); not run` };
    if (!statSync(real).isFile()) return { problem: `rule file ${rel} is not a regular file` };
  } catch {
    return { problem: `rule file ${rel} cannot be resolved in the snapshot` };
  }
  return { path: real };
}

/** Files a convention applies to: (source − exclude) ∪ tests, the same set facts are extracted from. */
export function scopeMatcher(config: AicekConfig): (file: string) => boolean {
  const source = picomatch(config.source, { dot: true });
  const tests = picomatch(config.tests, { dot: true });
  const exclude = config.exclude.length > 0 ? picomatch(config.exclude, { dot: true }) : () => false;
  return (f) => (source(f) && !exclude(f)) || tests(f);
}

/** Directories to hand to the analysers: the literal prefix of each source/tests glob that exists, deduplicated. */
export function scanRoots(config: AicekConfig, dir: string): string[] {
  const roots = new Set<string>();
  for (const g of [...config.source, ...config.tests]) {
    const parts = g.split("/");
    const lit: string[] = [];
    for (const p of parts.slice(0, -1)) {
      if (/[*?[\]{}()!]/.test(p)) break;
      lit.push(p);
    }
    const root = lit.length > 0 ? lit.join("/") : ".";
    if (existsSync(join(dir, root))) roots.add(root);
  }
  // A root covered by another root is redundant.
  const sorted = [...roots].sort();
  return sorted.filter((r) => !sorted.some((o) => o !== r && (o === "." || r.startsWith(`${o}/`))));
}

/** Whitespace-insensitive form of matched code, for fingerprints. */
export function normText(s: string): string {
  return s.replace(/\s+/g, " ").trim();
}

/** The innermost function of `file` whose span covers `line` ("file#name"), or the module symbol. */
export function enclosingSymbol(functions: readonly FunctionFact[], file: string, line: number): string {
  let best: FunctionFact | null = null;
  for (const f of functions) {
    if (f.file !== file || f.span.startLine > line || f.span.endLine < line) continue;
    if (best === null || f.span.endLine - f.span.startLine <= best.span.endLine - best.span.startLine) best = f;
  }
  return best?.id ?? `${file}#<module>`;
}

/** First stderr lines worth showing, without the launcher's own warnings. */
export function stderrSummary(stderr: string): string {
  const lines = stderr.split("\n").map((l) => l.trim()).filter((l) => l !== "" && !l.startsWith("[warn]") && !l.startsWith("Enable postinstall"));
  return lines.slice(0, 2).join(" ");
}


/** Runs a child; a timeout becomes NotCheckedError, any other ToolError (can't start) propagates (exit 2). */
export async function runAnalyser(name: string, ...args: Parameters<typeof run>): Promise<Awaited<ReturnType<typeof run>>> {
  try {
    reportDetail({ detail: `${basename(String(args[0]))} running` });
    return await run(...args);
  } catch (e) {
    if (e instanceof ToolError && e.timedOut) throw new NotCheckedError(`${name}: ${e.message}`);
    throw e;
  }
}
