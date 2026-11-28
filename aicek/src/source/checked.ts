/**
 * The checked set (architecture.md "What verify does" step 5): the files rules must look at.
 *
 *   changed files (head path; base path for deletions)
 * ∪ their direct reverse importers (files whose ImportFact.resolved is a changed path)
 * ∪ every policy file and every used_by handler file in the config, always,
 *
 * so a delegation broken several hops away from the diff is still seen. Config paths without glob
 * characters are included as written, even when the file is missing (the rule reports the missing
 * handler); glob paths (`src/payments/**\/*.ts#*Refund`, file part only) are expanded with picomatch
 * against the head snapshot's files. Sorted byte-wise, duplicates removed.
 */
import picomatch from "picomatch";
import { usedByEntries, type AicekConfig } from "../config/schema.js";
import { sortBytes } from "../util/sort.js";
import type { ChangedFile, ImportFact } from "../types.js";

export interface CheckedSetInput {
  diff: ChangedFile[];
  /** Import facts of head. */
  imports: ImportFact[];
  /** Import facts of base, so importers of a deleted or renamed path are found too. Optional. */
  baseImports?: ImportFact[];
  config: AicekConfig;
  /** Files in the head snapshot; globs in the config expand against these. */
  files: string[];
}

/** Files named by the config's policies (`file` and every `used_by` file part), expanded against `files`. */
export function configTargetFiles(config: AicekConfig, files: readonly string[]): string[] {
  const patterns: string[] = [];
  for (const policy of Object.values(config.policies)) {
    patterns.push(policy.file);
    for (const u of usedByEntries(policy)) patterns.push(u.file);
  }
  const out = new Set<string>();
  for (const p of patterns) {
    if (!picomatch.scan(p).isGlob) {
      out.add(p);
      continue;
    }
    const match = picomatch(p, { dot: true });
    for (const f of files) if (match(f)) out.add(f);
  }
  return sortBytes([...out]);
}

export function checkedSet(input: CheckedSetInput): string[] {
  const out = new Set<string>();
  const touched = new Set<string>();
  for (const c of input.diff) {
    out.add(c.path);
    touched.add(c.path);
    if (c.oldPath) touched.add(c.oldPath);
  }
  const headFiles = new Set(input.files);
  for (const imp of input.imports) {
    if (imp.resolved !== null && touched.has(imp.resolved)) out.add(imp.file);
  }
  for (const imp of input.baseImports ?? []) {
    // A base importer of a now-missing path matters only if the importer still exists at head.
    if (imp.resolved !== null && touched.has(imp.resolved) && headFiles.has(imp.file)) out.add(imp.file);
  }
  for (const f of configTargetFiles(input.config, input.files)) out.add(f);
  return sortBytes([...out]);
}
