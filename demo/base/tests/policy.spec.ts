import { describe, expect, it } from "vitest";
import { canDispatch } from "../src/orders/policy.js";
import { makeOrder } from "./fixtures.js";

describe("canDispatch", () => {
  it("allows a ready order that is not on hold", () => {
    expect(canDispatch(makeOrder())).toBe(true);
  });
  it("refuses an order that is not ready", () => {
    expect(canDispatch(makeOrder({ ready: false }))).toBe(false);
  });
  it("refuses an order on hold", () => {
    expect(canDispatch(makeOrder({ hold: true }))).toBe(false);
  });
});
