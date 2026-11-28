import type { Job, Order, Wide } from "./types.js";

const FLAG = false;

export function rejectForm(o: Order): string {
  if (!o.ready || o.hold) return "rejected";
  return "dispatched";
}

export function statusNotReady(order: Order): boolean {
  if (order.status !== "READY") return false;
  return true;
}

export function statusReadyFlipped(order: Order): boolean {
  return "READY" === order.status;
}

export function aliased(o: Order): string {
  const r = o.ready;
  const h = o.hold;
  const blocked = !r || h;
  if (blocked) return "rejected";
  return "dispatched";
}

export function nested(job: Job): boolean {
  const ord = job.order;
  return ord.ready && !ord.hold;
}

export function destructuredConst(o: Order): boolean {
  const { ready, hold } = o;
  return ready && !hold;
}

export function comparisons(o: Order): number {
  let n = 0;
  if (o.qty >= 10) n++;
  if (!(o.qty < 10)) n++;
  if (o.qty > 10) n++;
  if (10 < o.qty) n++;
  if (o.qty <= 10) n++;
  if (o.shippingLabel != null) n++;
  if (!(o.shippingLabel == undefined)) n++;
  return n;
}

export function folding(o: Order): number {
  let n = 0;
  if (o.ready && true) n++;
  if (o.ready || false) n++;
  if (FLAG && o.ready) n++;
  if (o.ready && o.ready) n++;
  return n;
}

export function contexts(orders: Order[], o: Order): number {
  const ok = orders.filter((x) => x.ready && !x.hold);
  const any = orders.some(function (x) {
    return x.hold;
  });
  let i = 0;
  while (i < ok.length && !any) i++;
  const label = o.ready ? "r" : "n";
  const flags = { both: o.ready && o.hold };
  return label.length + (flags.both ? 1 : 0);
}

export function mixedSubjects(a: Order, b: Order): boolean {
  return a.ready && !b.hold;
}

export function wide(w: Wide): boolean {
  return w.a && w.b && w.c && w.d && w.e && w.f && w.g && w.h && w.i && w.j && w.k && w.l && w.m;
}

export function twelve(w: Wide): boolean {
  return w.a && w.b && w.c && w.d && w.e && w.f && w.g && w.h && w.i && w.j && w.k && w.l;
}

export function untyped(o: { ready: boolean; hold: boolean }): boolean {
  return o.ready && !o.hold;
}

export function sideEffect(o: Order): boolean {
  let x = 0;
  if ((x = o.qty) > 3) return true;
  return x > 0;
}

export function branches(o: Order, xs: number[]): number {
  let n = 0;
  for (const x of xs) n += x;
  switch (o.status) {
    case "READY":
      n++;
      break;
    case "HELD":
      n--;
      break;
    default:
      break;
  }
  try {
    n = n ?? 0;
  } catch {
    n = -1;
  }
  return n;
}
