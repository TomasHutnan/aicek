import { describe, expect, it } from "vitest";
import { portalDispatch } from "../src/portal.js";
import { makeOrder } from "./fixtures.js";

describe("portalDispatch", () => {
  it("dispatches a ready order", () => {
    expect(portalDispatch(makeOrder()).status).toBe("dispatched");
  });
  it("rejects an order that is not ready", () => {
    expect(portalDispatch(makeOrder({ ready: false })).status).toBe("rejected");
  });
  it("rejects an order on hold", () => {
    expect(portalDispatch(makeOrder({ hold: true })).status).toBe("rejected");
  });
});
