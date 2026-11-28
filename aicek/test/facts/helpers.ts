import { readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { extractFacts } from "../../src/facts/extract.js";
import type { ConditionFact, Facts } from "../../src/types.js";

export const FIXTURES = fileURLToPath(new URL("../fixtures/facts/", import.meta.url));

export function fixtureDir(name: string): string {
  return join(FIXTURES, name);
}

/** Every file of a fixture repo, repo-relative with `/`. */
export function listFiles(dir: string): string[] {
  const walk = (d: string): string[] =>
    readdirSync(d).flatMap((f) => {
      const p = join(d, f);
      return statSync(p).isDirectory() ? walk(p) : [relative(dir, p).split("\\").join("/")];
    });
  return walk(dir);
}

const cache = new Map<string, Facts>();

export function factsOf(name: string): Facts {
  let f = cache.get(name);
  if (!f) {
    const dir = fixtureDir(name);
    f = extractFacts(dir, listFiles(dir), { ref: name, treeHash: "t" });
    cache.set(name, f);
  }
  return f;
}

/** Conditions inside one function, in source order. */
export function condsIn(facts: Facts, fnId: string): ConditionFact[] {
  return facts.conditions.filter((c) => c.inFunction === fnId);
}

export function condIn(facts: Facts, fnId: string, index = 0): ConditionFact {
  const c = condsIn(facts, fnId)[index];
  if (!c) throw new Error(`no condition #${index} in ${fnId}`);
  return c;
}
