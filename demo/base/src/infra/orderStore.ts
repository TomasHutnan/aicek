import type { Order } from "../orders/types.js";

const store = new Map<string, Order>();

export function saveOrder(o: Order): void {
  store.set(o.id, o);
}

export function findOrder(id: string): Order | undefined {
  return store.get(id);
}
