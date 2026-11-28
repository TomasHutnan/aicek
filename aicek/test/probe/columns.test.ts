import { afterAll, describe, expect, it } from "vitest";
import { probeColumns } from "../../src/probe/index.js";
import { policySitesIn } from "../../src/rules/own/policy.js";
import { cleanupTemps, DISPATCH, factsFor, makeConfig, ORDER_TYPES, POLICY } from "../rules/helpers.js";

afterAll(cleanupTemps);

describe("probe columns", () => {
  it("use the same labels as the policy rules for glob used_by on class methods", () => {
    const { facts } = factsFor({
      "src/orders/types.ts": ORDER_TYPES,
      "src/orders/dispatch.ts": DISPATCH,
      "src/orders/policy.ts": POLICY,
      "src/handlers.ts": `import { canDispatch } from "./orders/policy.js";
import { dispatch, reject } from "./orders/dispatch.js";
import type { Order, Result } from "./orders/types.js";
export class Api {
  apiDispatch(o: Order): Result { return canDispatch(o) ? dispatch(o) : reject(o); }
}
export function batchDispatch(o: Order): Result { return canDispatch(o) ? dispatch(o) : reject(o); }
`,
    });
    const cfg = makeConfig({
      canDispatch: {
        file: "src/orders/policy.ts",
        used_by: ["src/handlers.ts#*"],
        experiment: { requirement: "$subject.shippingLabel != null", tests: "tests/requirements/label.req.ts" },
      },
    });
    const labels = policySitesIn(cfg, facts, "canDispatch").handlers.map((h) => h.label);
    expect(labels).toContain("Api.apiDispatch");
    expect(probeColumns({ policyName: "canDispatch", config: cfg, headFacts: facts })).toEqual(labels);
  });
});
