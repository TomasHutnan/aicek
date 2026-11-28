import type { Order } from "./types.js";

export function canDispatch(o: Order): boolean { return o.ready && !o.hold; }
