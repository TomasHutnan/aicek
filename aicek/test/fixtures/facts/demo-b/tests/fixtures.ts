import type { Order } from "../src/orders/types.js";

// Every fixture carries a shipping label, so the label requirement never breaks existing tests.
export function makeOrder(overrides: Partial<Order> = {}): Order {
  return { id: "o-1", ready: true, hold: false, shippingLabel: "LBL-1", ...overrides };
}
