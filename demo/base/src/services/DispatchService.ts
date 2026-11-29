import { canDispatch } from "../orders/policy.js";
import { dispatch, reject } from "../orders/dispatch.js";
import type { Order, Result } from "../orders/types.js";

export class DispatchService {
  run(o: Order): Result {
    if (!canDispatch(o)) return reject(o);
    return dispatch(o);
  }
}
