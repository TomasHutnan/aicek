import { describe, expect, it } from "vitest";
import { apiDispatch } from "../src/api.js";
import { makeOrder } from "./fixtures.js";

describe("apiDispatch", () => {
  it("dispatches a ready order", () => {
    expect(apiDispatch(makeOrder()).status).toBe("dispatched");
  });
  it("rejects an order that is not ready", () => {
    expect(apiDispatch(makeOrder({ ready: false })).status).toBe("rejected");
  });
  it("rejects an order on hold", () => {
    expect(apiDispatch(makeOrder({ hold: true })).status).toBe("rejected");
  });
});
