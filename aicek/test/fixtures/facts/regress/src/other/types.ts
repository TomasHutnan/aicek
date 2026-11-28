// 3. a different type that is also called Order
export interface Order {
  ready: boolean;
}

export function otherReady(o: Order): boolean {
  return o.ready;
}
