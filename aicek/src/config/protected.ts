/**
 * GATE-001's derived protected set (config-format.md#builtins): aicek.yml, every file it references
 * (requirement tests, convention rule files) and `builtins.protected`. In diff mode the set is the
 * union of base and head, so a PR can't unprotect a file by dropping its reference.
 *
 * Works on the document as written (JSON form, before validation), so a base config that no longer
 * validates still protects what it references. Policy and handler files are not protected.
 */
import { posix } from "node:path";
import picomatch from "picomatch";
import { ConfigError } from "../errors.js";
import { byteCompare, sortBytes } from "../util/sort.js";

export const CONFIG_PATH = "aicek.yml";

/** Why a pattern is protected; shown as evidence. */
export interface ProtectedPattern {
  pattern: string;    // repo-relative path or glob
  source: string;     // "config", "policies.canDispatch.experiment.tests", "builtins.protected"
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * Canonical repo-relative form of a path or glob: `//` and `/./` collapsed, `..` resolved,
 * leading `./` and trailing `/` stripped, so `./rules//x.yml` and `rules/x.yml` protect the same file.
 * A path that is absolute or escapes the repo is a ConfigError (`where` names the config key).
 */
export function canonicalRepoPath(p: string, where: string, configPath = CONFIG_PATH): string {
  const s = p.trim();
  if (s.startsWith("/")) throw new ConfigError(`${where}: path must be repo-relative, got ${JSON.stringify(p)}`, configPath);
  const n = posix.normalize(s).replace(/\/+$/, "");
  if (n === ".." || n.startsWith("../")) throw new ConfigError(`${where}: path escapes the repo: ${JSON.stringify(p)}`, configPath);
  if (n === "." || n === "") throw new ConfigError(`${where}: path must name a file or glob, got ${JSON.stringify(p)}`, configPath);
  return n;
}

/** The patterns one config document protects, in a fixed order (config, then by source key). */
export function protectedPatterns(raw: unknown, configPath = CONFIG_PATH): ProtectedPattern[] {
  const cfg = canonicalRepoPath(configPath, "config path", configPath);
  const out: ProtectedPattern[] = [{ pattern: cfg, source: "config" }];
  if (!isObject(raw)) return out;
  const add = (value: unknown, source: string): void => {
    if (typeof value === "string" && value.trim() !== "") out.push({ pattern: canonicalRepoPath(value, source, cfg), source });
  };
  const policies = raw["policies"];
  if (isObject(policies)) {
    for (const name of sortBytes(Object.keys(policies))) {
      const p = policies[name];
      if (isObject(p) && isObject(p["experiment"])) add(p["experiment"]["tests"], `policies.${name}.experiment.tests`);
    }
  }
  const conventions = raw["conventions"];
  if (isObject(conventions)) {
    for (const name of sortBytes(Object.keys(conventions))) {
      const c = conventions[name];
      if (isObject(c)) add(c["rule"], `conventions.${name}.rule`);
    }
  }
  const builtins = raw["builtins"];
  if (isObject(builtins) && Array.isArray(builtins["protected"])) {
    for (const g of builtins["protected"]) add(g, "builtins.protected");
  }
  return out;
}

/** Union of the patterns of several documents (base, head), deduplicated by (pattern, source). */
export function unionPatterns(...lists: readonly ProtectedPattern[][]): ProtectedPattern[] {
  const seen = new Set<string>();
  const out: ProtectedPattern[] = [];
  for (const list of lists) {
    for (const p of list) {
      const k = `${p.pattern}\u0000${p.source}`;
      if (!seen.has(k)) {
        seen.add(k);
        out.push(p);
      }
    }
  }
  return out;
}

/** A matcher that tells which patterns protect a path (in pattern order; empty = not protected). */
export function protectionMatcher(patterns: readonly ProtectedPattern[]): (path: string) => ProtectedPattern[] {
  const compiled = patterns.map((p) => ({ p, test: picomatch(p.pattern, { dot: true }) }));
  return (path) => compiled.filter((c) => c.p.pattern === path || c.test(path)).map((c) => c.p);
}

/** Globs expanded over the given file lists: the sorted set of protected files that exist in any of them. */
export function protectedFiles(patterns: readonly ProtectedPattern[], ...fileLists: readonly (readonly string[])[]): string[] {
  const match = protectionMatcher(patterns);
  const files = new Set<string>();
  for (const list of fileLists) for (const f of list) if (match(f).length > 0) files.add(f);
  // Literal references are protected even when the file doesn't exist yet (a PR may add it).
  for (const p of patterns) if (!picomatch.scan(p.pattern).isGlob) files.add(p.pattern);
  return [...files].sort(byteCompare);
}
