import type { Order, Result } from "./types.js";

declare function reject(o: Order): Result;
declare function dispatch(o: Order): Result;
interface Res { status(code: number): Res; json(body: unknown): Res }
interface Job { order: Order }

export function canDispatch(o: Order): boolean { return o.ready && !o.hold; }
export function viaReturnFalse(o: Order): boolean {
  if (!o.ready || o.hold) return false;
  return true;
}
export function viaThrow(job: Job): Result {
  if (!job.order.ready || job.order.hold) throw new Error("no");
  return dispatch(job.order);
}
export function viaContinue(orders: Order[]): void {
  for (const o of orders) {
    if (!o.ready || o.hold) continue;
    dispatch(o);
  }
}
export function viaStatus(o: Order, res: Res): Res {
  if (!o.ready || o.hold) {
    return res.status(409).json({ error: "not ready" });
  }
  return res.status(200).json(dispatch(o));
}
export function viaAllowIf(o: Order): Result {
  if (o.ready && !o.hold) return dispatch(o);
  return reject(o);
}
export function viaElse(o: Order): Result {
  if (o.ready && !o.hold) {
    return dispatch(o);
  } else {
    return reject(o);
  }
}
export const viaFilter = (os: Order[]): Order[] => os.filter((o) => o.ready && !o.hold);
export const viaSome = (os: Order[]): boolean => os.some((o) => { return o.ready && !o.hold; });
export function viaNullish(a: Order | undefined, b: Order): Result {
  if (!(a ?? b).ready) return reject(a ?? b);
  return dispatch(b);
}
export function helper(o: Order): boolean { return o.ready && !o.hold; }
export function unknownIf(o: Order): void {
  if (o.ready && !o.hold) dispatch(o);
}
export function destructured({ ready, hold }: Order): boolean { return ready && !hold; }
export function viaTernary(o: Order): Result { return !o.ready || o.hold ? reject(o) : dispatch(o); }
export function nestedSites(o: Order): Result { if ((o.ready && !o.hold ? o.hold : !o.ready) || o.hold) return reject(o); return dispatch(o); }
