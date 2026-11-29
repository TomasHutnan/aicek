import { findOrder } from "../infra/orderStore.js";
import type { Order } from "../orders/types.js";

export class OrderQueryService {
  byId(id: string): Order | undefined {
    return findOrder(id);
  }

  labelOf(id: string): string | null {
    return findOrder(id)?.shippingLabel ?? null;
  }
}
