export interface Order { ready: boolean; hold: boolean; qty: number }

export function total(items: Order[], cap: number): number
{
  let acc = 0
  /* loop */
  for (const it of items) {
    if ((it.ready) && !it.hold) { acc += it.qty }
  }
  return (acc > cap) ? cap : acc
}

export function label(x: Order): string {
  return x.ready
    ? "ready"
    : "waiting";
}

export const pick = (y: Order) =>
  y.ready &&
  !y.hold;
