import { describe, expect, it } from "vitest";
import { DispatchService } from "../src/services/DispatchService.js";
import { OrderQueryService } from "../src/services/OrderQueryService.js";
import { ResultService } from "../src/services/ResultService.js";
import { makeOrder } from "./fixtures.js";

describe("services", () => {
  it("DispatchService dispatches a ready order and rejects one that is not ready", () => {
    const s = new DispatchService();
    expect(s.run(makeOrder({ id: "svc-1" })).status).toBe("dispatched");
    expect(s.run(makeOrder({ id: "svc-2", ready: false })).status).toBe("rejected");
  });
  it("OrderQueryService finds a dispatched order and its label", () => {
    new DispatchService().run(makeOrder({ id: "svc-3" }));
    const q = new OrderQueryService();
    expect(q.byId("svc-3")?.id).toBe("svc-3");
    expect(q.labelOf("svc-3")).toBe("LBL-1");
    expect(q.labelOf("missing")).toBeNull();
  });
  it("ResultService describes a result", () => {
    expect(new ResultService().describe({ status: "rejected", orderId: "o-9" })).toBe("o-9 rejected");
  });
});
