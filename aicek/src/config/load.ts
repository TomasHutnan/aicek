import { readFileSync } from "node:fs";
import { LineCounter, parseDocument, isNode, isMap, isScalar, visit } from "yaml";
import type { z } from "zod";
import { ConfigError } from "../errors.js";
import { TOOL_VERSION } from "../version.js";
import { configHash } from "./hash.js";
import { configSchema, type AicekConfig } from "./schema.js";

export interface LoadedConfig {
  path: string;          // repo-relative path as given
  config: AicekConfig;   // validated, defaults applied
  raw: unknown;          // the document as written (JSON form)
  hash: string;          // configHash(raw)
}

export interface LoadOptions {
  /** File content, e.g. from `git show head:aicek.yml`. When absent, the file is read from disk. */
  content?: string;
  /** Override the running tool version (tests). */
  toolVersion?: string;
}

/** Parse, validate and hash aicek.yml. Every problem is a ConfigError with file:line where known. */
export function loadConfig(path: string, opts: LoadOptions = {}): LoadedConfig {
  let text: string;
  if (opts.content !== undefined) {
    text = opts.content;
  } else {
    try {
      text = readFileSync(path, "utf8");
    } catch {
      throw new ConfigError("config file not found", path);
    }
  }

  const lc = new LineCounter();
  const doc = parseDocument(text, { lineCounter: lc, uniqueKeys: true, prettyErrors: false });
  const yamlError = doc.errors[0];
  if (yamlError) {
    const line = yamlError.linePos?.[0]?.line ?? lc.linePos(yamlError.pos[0]).line;
    throw new ConfigError(`invalid YAML: ${yamlError.message.split("\n")[0]}`, path, line);
  }

  let raw: unknown;
  try {
    raw = doc.toJS({ maxAliasCount: 0 });
  } catch (e) {
    // Aliases are not allowed (maxAliasCount: 0); point at the first one, else the document start.
    let line: number | undefined;
    visit(doc, {
      Alias(_key, node) {
        if (node.range) line = lc.linePos(node.range[0]).line;
        return visit.BREAK;
      },
    });
    const why = line !== undefined ? "YAML aliases are not allowed" : `invalid YAML: ${(e as Error).message.split("\n")[0]}`;
    throw new ConfigError(why, path, line ?? 1);
  }
  rejectRenamedKeys(doc, lc, raw, path);
  const parsed = configSchema.safeParse(raw);
  if (!parsed.success) {
    const issue = firstIssue(parsed.error);
    const line = lineOf(doc, lc, issue.path);
    const where = issue.path.length ? `${issue.path.join(".")}: ` : "";
    throw new ConfigError(`${where}${issue.message}`, path, line);
  }

  const config = parsed.data;
  const wanted = config.requires.slice("aicek ".length);
  const running = opts.toolVersion ?? TOOL_VERSION;
  if (wanted !== running) {
    throw new ConfigError(`requires aicek ${wanted}, but this is aicek ${running}`, path, lineOf(doc, lc, ["requires"]));
  }

  return { path, config, raw, hash: configHash(raw) };
}

/** `policies.<name>.experiment` was renamed to `probe`; no silent alias, so the old key is a clear error. */
function rejectRenamedKeys(doc: ReturnType<typeof parseDocument>, lc: LineCounter, raw: unknown, path: string): void {
  const policies = (raw as { policies?: unknown } | null)?.policies;
  if (typeof policies !== "object" || policies === null || Array.isArray(policies)) return;
  for (const name of Object.keys(policies).sort()) {
    const p = (policies as Record<string, unknown>)[name];
    if (typeof p !== "object" || p === null || !("experiment" in p)) continue;
    const map = doc.getIn(["policies", name], true);
    let line: number | undefined;
    if (isMap(map)) {
      const pair = map.items.find((i) => isScalar(i.key) && i.key.value === "experiment");
      const r = isNode(pair?.key) ? pair.key.range : undefined;
      if (r) line = lc.linePos(r[0]).line;
    }
    throw new ConfigError(`policies.${name}.experiment was renamed to policies.${name}.probe`, path, line ?? lineOf(doc, lc, ["policies", name]));
  }
}

function firstIssue(err: z.ZodError): { path: (string | number)[]; message: string } {
  // Deterministic choice: the issue with the byte-smallest path string.
  const issues = err.issues.map((i) => ({ path: i.path.map((p) => (typeof p === "symbol" ? String(p) : p)), message: i.message }));
  issues.sort((a, b) => Buffer.compare(Buffer.from(a.path.join(".")), Buffer.from(b.path.join("."))));
  const i = issues[0];
  if (!i) return { path: [], message: "invalid config" };
  // For "unrecognized keys" the key lives in the message; keep zod's wording.
  return i;
}

function lineOf(doc: ReturnType<typeof parseDocument>, lc: LineCounter, path: (string | number)[]): number | undefined {
  // Walk up until a node with a range exists (a missing key points at its parent).
  for (let n = path.length; n >= 0; n--) {
    const node = n === 0 ? doc.contents : doc.getIn(path.slice(0, n), true);
    if (isNode(node) && node.range) return lc.linePos(node.range[0]).line;
  }
  return undefined;
}
