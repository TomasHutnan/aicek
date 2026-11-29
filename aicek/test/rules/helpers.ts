/** Small on-disk repos for the policy rules: write files, extract facts, build a RuleContext. */
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { configSchema, type AicekConfig } from "../../src/config/schema.js";
import { extractFacts } from "../../src/facts/index.js";
import { emptyFacts, type Facts, type RuleContext } from "../../src/types.js";
import type { PolicyRuleConfig } from "../../src/rules/own/delegation.js";
import { listFiles } from "../facts/helpers.js";

const temps: string[] = [];

export function tempDir(prefix = "aicek-rules-"): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  temps.push(d);
  return d;
}

export function cleanupTemps(): void {
  for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true });
}

export const TSCONFIG = JSON.stringify({
  compilerOptions: { target: "ES2022", module: "NodeNext", moduleResolution: "NodeNext", strict: true, skipLibCheck: true },
});

export const ORDER_TYPES = `export interface Order { id: string; ready: boolean; hold: boolean }
export interface Result { status: "dispatched" | "rejected"; orderId: string }
`;
export const DISPATCH = `import type { Order, Result } from "./types.js";
export function dispatch(o: Order): Result { return { status: "dispatched", orderId: o.id }; }
export function reject(o: Order): Result { return { status: "rejected", orderId: o.id }; }
`;
export const POLICY = `import type { Order } from "./types.js";

export function canDispatch(o: Order): boolean { return o.ready && !o.hold; }
`;

/** Writes `files` into a fresh dir (plus tsconfig) and extracts facts over every file. */
export function factsFor(files: Record<string, string>): { dir: string; facts: Facts } {
  const dir = tempDir();
  writeFiles(dir, { "tsconfig.json": TSCONFIG, ...files });
  return { dir, facts: extractFacts(dir, listFiles(dir), { ref: "test", treeHash: "t" }) };
}

export function writeFiles(dir: string, files: Record<string, string>): void {
  for (const [p, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, p)), { recursive: true });
    writeFileSync(join(dir, p), content);
  }
}

export function copyInto(src: string, dest: string): void {
  cpSync(src, dest, { recursive: true });
}

export function makeConfig(policies: Record<string, unknown>, extra: Record<string, unknown> = {}): AicekConfig {
  return configSchema.parse({
    version: 1,
    requires: "aicek 0.2.2",
    language: "typescript",
    source: ["src/**/*.ts"],
    tests: ["src/**/*.spec.ts", "tests/**/*.spec.ts"],
    policies,
    ...extra,
  });
}

export function ctxFor(config: AicekConfig, head: Facts, dir: string, policy?: string): RuleContext<PolicyRuleConfig> {
  return {
    rule: { id: "x", severity: "blocker", config: policy === undefined ? {} : { policy } },
    config,
    base: emptyFacts(),
    head,
    headDir: dir,
    diff: [],
    checked: [],
  };
}
