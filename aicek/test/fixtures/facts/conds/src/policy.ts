import type { Order } from "./types.js";

export function canDispatch(o: Order): boolean {
  return o.ready && !o.hold;
}

export function canDispatchDestructured({ ready, hold }: Order): boolean {
  return ready && !hold;
}

export const isReadyStatus = (order: Order) => order.status === "READY";
