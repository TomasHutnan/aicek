import type { Result } from "../orders/types.js";

export class ResultService {
  describe(r: Result): string {
    return `${r.orderId} ${r.status}`;
  }
}
