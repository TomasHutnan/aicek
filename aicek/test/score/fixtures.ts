/** Hand-built FunctionFacts and LCOV for the demo handlers (score.md#our-extension-the-declared-risk-built-in). */
import type { FunctionFact } from "../../src/types.js";
import { parseLcov } from "../../src/score/lcov.js";

export function fn(file: string, name: string, startLine: number, endLine: number, complexity: number, bodyHash = `h-${name}`): FunctionFact {
  return {
    id: `${file}#${name}`,
    name,
    file,
    loc: { file, line: startLine, column: 17 },
    span: { file, startLine, endLine },
    exported: true,
    params: ["o"],
    complexity,
    bodyHash,
  };
}

/** The demo's base functions (unchanged by either patch). */
export const baseFns: FunctionFact[] = [
  fn("src/orders/policy.ts", "canDispatch", 3, 3, 2, "h-policy"),
  fn("src/orders/dispatch.ts", "dispatch", 3, 5, 1, "h-dispatch"),
  fn("src/orders/dispatch.ts", "reject", 7, 9, 1, "h-reject"),
  fn("src/portal.ts", "portalDispatch", 5, 8, 2, "h-portal"),
];

/** Patch A: handlers at lines 5–8 delegating to canDispatch (comp 2). */
export const headA: FunctionFact[] = [...baseFns, fn("src/api.ts", "apiDispatch", 5, 8, 2), fn("src/batch.ts", "batchDispatch", 5, 8, 2)];
/** Patch B: handlers at lines 4–7 with `!o.ready || o.hold` inlined (comp 3). */
export const headB: FunctionFact[] = [...baseFns, fn("src/api.ts", "apiDispatch", 4, 7, 3), fn("src/batch.ts", "batchDispatch", 4, 7, 3)];

export const diffAB = [
  { path: "src/api.ts", status: "added" as const },
  { path: "src/batch.ts", status: "added" as const },
  { path: "tests/api.spec.ts", status: "added" as const },
  { path: "tests/batch.spec.ts", status: "added" as const },
];

const record = (file: string, das: [number, number][]): string =>
  [`SF:${file}`, ...das.map(([l, h]) => `DA:${l},${h}`), "end_of_record"].join("\n");

const common = [
  record("src/orders/policy.ts", [[3, 6]]),
  record("src/orders/dispatch.ts", [[4, 3], [8, 6]]),
];

/** Shaped like vitest 5 v8 LCOV of the demo (every line hit). */
export const lcovBase = parseLcov([...common, record("src/portal.ts", [[6, 1], [7, 1]])].join("\n"), ["/x"]).data;
export const lcovA = parseLcov(
  [...common, record("src/portal.ts", [[6, 3], [7, 1]]), record("src/api.ts", [[6, 3], [7, 1]]), record("src/batch.ts", [[6, 3], [7, 1]])].join("\n"),
  ["/x"],
).data;
export const lcovB = parseLcov(
  [...common, record("src/portal.ts", [[6, 3], [7, 1]]), record("src/api.ts", [[5, 3], [6, 1]]), record("src/batch.ts", [[5, 3], [6, 1]])].join("\n"),
  ["/x"],
).data;
