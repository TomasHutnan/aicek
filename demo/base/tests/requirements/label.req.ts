// Requirement tests for the next change: every order needs a shipping label.
// They fail on current code by design; aicek's change experiment (CHG-003) runs them.
// One top-level describe per used_by label in aicek.yml.
import { describe, expect, it } from "vitest";
import { portalDispatch } from "../../src/portal.js";
import { apiDispatch } from "../../src/api.js";
import { batchDispatch } from "../../src/batch.js";
import { makeOrder } from "../fixtures.js";

const handlers = { portal: portalDispatch, api: apiDispatch, batch: batchDispatch };

for (const [label, handler] of Object.entries(handlers)) {
  describe(label, () => {
    it("accepts a ready order with a label", () => {
      expect(handler(makeOrder()).status).toBe("dispatched");
    });
    it("rejects a ready order without a label", () => {
      expect(handler(makeOrder({ shippingLabel: null })).status).toBe("rejected");
    });
  });
}
