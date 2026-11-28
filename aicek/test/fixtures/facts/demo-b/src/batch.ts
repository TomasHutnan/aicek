import { dispatch, reject } from "./orders/dispatch.js";
import type { Order, Result } from "./orders/types.js";

export function batchDispatch(o: Order): Result {
  if (!o.ready || o.hold) return reject(o);
  return dispatch(o);
}
