import { afterAll, describe, expect, it } from "vitest";
import { conditionCloneFindings } from "../../src/rules/own/condition-clone.js";
import { delegationFindings } from "../../src/rules/own/delegation.js";
import { generateFix } from "../../src/rules/own/fix.js";
import { policySitesIn } from "../../src/rules/own/policy.js";
import { toSarif } from "../../src/report/sarif.js";
import { cleanupTemps, DISPATCH, factsFor, makeConfig, ORDER_TYPES, POLICY } from "./helpers.js";
import { reportB } from "../report/fixtures.js";

afterAll(cleanupTemps);

const BASE = { "src/orders/types.ts": ORDER_TYPES, "src/orders/dispatch.ts": DISPATCH, "src/orders/policy.ts": POLICY };
const HEAD = `import { dispatch, reject } from "./orders/dispatch.js";
import type { Order, Result } from "./orders/types.js";
`;
const config = makeConfig({
  canDispatch: { file: "src/orders/policy.ts", used_by: { api: "src/api.ts#apiDispatch" } },
});

/** Fixes of the copies of canDispatch in `src/x.ts` (no handler resolves, so every copy is DUP-001 "outside"). */
function fixesOf(x: string) {
  const { facts, dir } = factsFor({ ...BASE, "src/x.ts": x });
  const p = policySitesIn(config, facts, "canDispatch");
  return p.copies.map((s) => generateFix(dir, p, s));
}

describe("generated fix", () => {
  it("reject-form if: negated call, import added after the last import", () => {
    const [f] = fixesOf(`${HEAD}
export function a(o: Order): Result {
  if (!o.ready || o.hold) return reject(o);
  return dispatch(o);
}
`);
    expect(f!.fix).toBe("if (!canDispatch(o)) return reject(o);");
    expect(f!.edits).toEqual([
      { file: "src/x.ts", line: 2, column: 56, endLine: 2, endColumn: 56, replacement: '\nimport { canDispatch } from "./orders/policy.js";' },
      { file: "src/x.ts", line: 5, column: 7, endLine: 5, endColumn: 25, replacement: "!canDispatch(o)" },
    ]);
  });

  it("allow-form if: same polarity, plain call", () => {
    const [f] = fixesOf(`${HEAD}
export function a(o: Order): Result {
  if (o.ready && !o.hold) return dispatch(o);
  return reject(o);
}
`);
    expect(f!.fix).toBe("if (canDispatch(o)) return dispatch(o);");
    expect(f!.edits!.at(-1)!.replacement).toBe("canDispatch(o)");
  });

  it("filter callback", () => {
    const [f] = fixesOf(`${HEAD}
export const ready = (os: Order[]): Order[] => os.filter((o) => o.ready && !o.hold);
`);
    expect(f!.fix).toBe("export const ready = (os: Order[]): Order[] => os.filter((o) => canDispatch(o));");
  });

  it("binds the subject as the probe does: order, job.order", () => {
    const [a] = fixesOf(`${HEAD}
export function a(order: Order): Result {
  if (!order.ready || order.hold) return reject(order);
  return dispatch(order);
}
`);
    expect(a!.fix).toBe("if (!canDispatch(order)) return reject(order);");
    const [b] = fixesOf(`${HEAD}
export function b(job: { order: Order }): Result {
  if (!job.order.ready || job.order.hold) return reject(job.order);
  return dispatch(job.order);
}
`);
    expect(b!.fix).toBe("if (!canDispatch(job.order)) return reject(job.order);");
  });

  it("import already present: only the condition is edited; an alias is used as the callee", () => {
    const [a] = fixesOf(`import { canDispatch } from "./orders/policy.js";\n${HEAD}
export function a(o: Order): Result {
  if (!o.ready || o.hold) return reject(o);
  return dispatch(o);
}
`);
    expect(a!.edits).toHaveLength(1);
    const [b] = fixesOf(`import { canDispatch as can } from "./orders/policy.js";\n${HEAD}
export function a(o: Order): Result {
  if (!o.ready || o.hold) return reject(o);
  return dispatch(o);
}
`);
    expect(b!.fix).toBe("if (!can(o)) return reject(o);");
    expect(b!.edits).toHaveLength(1);
  });

  it("copies the import style of the file (quotes, semicolons, extension)", () => {
    const [f] = fixesOf(`import { dispatch, reject } from './orders/dispatch'
import type { Order, Result } from './orders/types'
export function a(o: Order): Result {
  if (!o.ready || o.hold) return reject(o)
  return dispatch(o)
}
`);
    expect(f!.edits![0]!.replacement).toBe("\nimport { canDispatch } from './orders/policy'");
  });

  it("destructured parameter: message-only fallback, no edits", () => {
    const [f] = fixesOf(`${HEAD}
export function a({ ready, hold }: Order): boolean {
  if (!ready || hold) return false;
  return true;
}
`);
    // The destructured reads never normalise to the policy's atoms, so there may be no copy at all.
    if (f) expect(f).toEqual({ fix: "call canDispatch(…) instead of repeating its condition" });
  });

  it("a local name clash gives the fallback", () => {
    const [f] = fixesOf(`${HEAD}
const canDispatch = 1;
export function a(o: Order): Result {
  if (!o.ready || o.hold) return reject(o);
  return dispatch(o) && canDispatch ? dispatch(o) : dispatch(o);
}
`);
    expect(f).toEqual({ fix: "call canDispatch(…) instead of repeating its condition" });
  });

  it("a parameter or local in an enclosing scope that shadows the policy gives the fallback", () => {
    const msg = { fix: "call canDispatch(…) instead of repeating its condition" };
    const [a] = fixesOf(`${HEAD}
export function a(o: Order, canDispatch: boolean): Result {
  if (!o.ready || o.hold) return reject(o);
  return canDispatch ? dispatch(o) : reject(o);
}
`);
    expect(a).toEqual(msg);
    const [b] = fixesOf(`${HEAD}
export function b(o: Order): Result {
  try {
    return dispatch(o);
  } catch (canDispatch) {
    if (!o.ready || o.hold) return reject(o);
    throw canDispatch;
  }
}
`);
    expect(b).toEqual(msg);
    const [c] = fixesOf(`import { canDispatch } from "./orders/policy.js";\n${HEAD}
export function c(o: Order): Result {
  for (const canDispatch of [1]) { if (!o.ready || o.hold) return reject(o); void canDispatch; }
  return dispatch(o);
}
`);
    expect(c).toEqual(msg);
  });

  it("no directory: fallback", () => {
    const { facts } = factsFor({ ...BASE, "src/api.ts": `${HEAD}export function apiDispatch(o: Order): Result {\n  if (!o.ready || o.hold) return reject(o);\n  return dispatch(o);\n}\n` });
    const p = policySitesIn(config, facts, "canDispatch");
    expect(delegationFindings(p)[0]!.fix).toBe("call canDispatch(…) instead of repeating its condition");
    expect(delegationFindings(p)[0]!.edits).toBeUndefined();
  });
});

describe("hint and SARIF", () => {
  const hinted = makeConfig({
    canDispatch: { file: "src/orders/policy.ts", used_by: { api: "src/api.ts#apiDispatch" }, hint: "rejected orders must go through reject()" },
  });
  const files = { ...BASE, "src/api.ts": `${HEAD}export function apiDispatch(o: Order): Result {\n  if (!o.ready || o.hold) return reject(o);\n  return dispatch(o);\n}\n` };

  it("the hint is a note evidence item, never the fix", () => {
    const { facts, dir } = factsFor(files);
    const p = policySitesIn(hinted, facts, "canDispatch");
    const [f] = delegationFindings(p, dir);
    expect(f!.evidence.at(-1)).toEqual({ kind: "note", message: "rejected orders must go through reject()" });
    expect(f!.fix).toBe("if (!canDispatch(o)) return reject(o);");
    const { facts: f2, dir: d2 } = factsFor({ ...files, "src/z.ts": `${HEAD}export function z(o: Order): Result {\n  if (o.ready && !o.hold) return dispatch(o);\n  return reject(o);\n}\n` });
    const dup = conditionCloneFindings(policySitesIn(hinted, f2, "canDispatch"), d2);
    expect(dup[0]!.evidence.at(-1)!.message).toBe("rejected orders must go through reject()");
  });

  it("edits become SARIF fixes", () => {
    const { facts, dir } = factsFor(files);
    const [f] = delegationFindings(policySitesIn(config, facts, "canDispatch"), dir);
    const report = { ...reportB(), findings: [f!] };
    const fix = toSarif(report).runs[0]!.results![0]!.fixes![0]!;
    expect(fix.artifactChanges).toEqual([
      {
        artifactLocation: { uri: "src/api.ts", uriBaseId: "%SRCROOT%" },
        replacements: [
          { deletedRegion: { startLine: 2, startColumn: 56, endLine: 2, endColumn: 56 }, insertedContent: { text: '\nimport { canDispatch } from "./orders/policy.js";' } },
          { deletedRegion: { startLine: 4, startColumn: 7, endLine: 4, endColumn: 25 }, insertedContent: { text: "!canDispatch(o)" } },
        ],
      },
    ]);
  });
});
