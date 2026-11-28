import type { Order, Result } from "./types.js";

export function dispatch(o: Order): Result {
  return { status: "dispatched", orderId: o.id };
}

export function reject(o: Order): Result {
  return { status: "rejected", orderId: o.id };
}
