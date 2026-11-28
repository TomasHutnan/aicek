import type { Order } from "./types.js";

export default (o: Order): boolean => o.ready;
