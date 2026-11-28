import { describe, expect, it } from "vitest";
import { batchDispatch } from "../src/batch.js";
import { makeOrder } from "./fixtures.js";

describe("batchDispatch", () => {
  it("dispatches a ready order", () => {
    expect(batchDispatch(makeOrder()).status).toBe("dispatched");
  });
  it("rejects an order that is not ready", () => {
    expect(batchDispatch(makeOrder({ ready: false })).status).toBe("rejected");
  });
  it("rejects an order on hold", () => {
    expect(batchDispatch(makeOrder({ hold: true })).status).toBe("rejected");
  });
});
