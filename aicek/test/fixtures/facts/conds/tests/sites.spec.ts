import { describe, expect, it, test } from "vitest";
import { canDispatch } from "../src/policy.js";
import type { Order } from "../src/types.js";

const o: Order = { id: "1", ready: true, hold: false, qty: 1, status: "READY" };

describe("canDispatch", () => {
  it("allows", () => {
    expect(canDispatch(o)).toBe(true);
    expect(canDispatch({ ...o, hold: true })).not.toBe(true);
  });
  describe("edge", () => {
    it.skip("skipped", () => {
      expect(canDispatch(o)).toBeDefined();
    });
    it.todo("later");
  });
});

describe.only("focused", () => {
  test("inherits only", async () => {
    await expect(Promise.resolve(canDispatch(o))).resolves.toBe(true);
  });
});
