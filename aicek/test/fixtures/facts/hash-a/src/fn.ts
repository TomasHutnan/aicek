export interface Order {
  ready: boolean;
  hold: boolean;
  qty: number;
}

// Sum quantities of dispatchable orders.
export function total(orders: Order[], limit: number): number {
  let sum = 0;
  for (const order of orders) {
    if (order.ready && !order.hold) {
      sum += order.qty;
    }
  }
  return sum > limit ? limit : sum;
}

export function label(o: Order): string {
  return o.ready ? 'ready' : 'waiting';
}

export const pick = (o: Order) => o.ready && !o.hold;
