import checkA from "./defA.js";
import checkB from "./defB.js";
import type { Job, Order } from "./types.js";

// 1. receivers of one type stay apart
export function bothObjects(a: Order, b: Order): boolean {
  return Boolean(a && b);
}
export function oneObject(a: Order): boolean {
  return Boolean(a);
}
export function bothReady(a: Order, b: Order): boolean {
  return a.ready && b.ready;
}
export function oneReady(a: Order): boolean {
  return a.ready;
}
export function viaAliasedReceiver(job: Job): boolean {
  const ord = job.order;
  return job.order.ready && !ord.hold;
}

// 2. aliases over reassigned bindings stay opaque
export function reassignedParam(o: Order, p: Order): boolean {
  const r = o.ready;
  o = p;
  return r;
}
export function mutatedField(o: Order): boolean {
  const r = o.ready;
  o.ready = false;
  return r;
}
export function reassignedDestructure(o: Order, p: Order): boolean {
  const { ready } = o;
  o = p;
  return ready;
}
export function stableAlias(o: Order): boolean {
  const r = o.ready;
  return r;
}

// 3. optional chaining is its own atom
export function optional(o: Order | undefined): boolean {
  return o?.ready === true;
}
export function plain(o: Order): boolean {
  return o.ready === true;
}

// 4. locals of nested functions never share a positional name
export function nestedLocals(y: boolean, xs: boolean[]): boolean[] {
  return xs.filter((x) => x && y);
}

// 5. side effects at the root of the condition
export async function rootEffects(a: boolean, b: boolean, f: () => Promise<boolean>): Promise<number> {
  let i = 0;
  if ((a = b)) i++;
  if (++i) i++;
  if (await f()) i++;
  return i;
}

// 6. default imports from different modules are different atoms
export function defaults(o: Order): boolean {
  return checkA(o) && checkB(o);
}

// round 2 -------------------------------------------------------------------

declare function mutate(o: Order): void;
declare function next(): Order;

// 1. passing a binding to a call, or calling a method on it, may mutate it
export function passedToCall(o: Order): boolean {
  const r = o.ready;
  mutate(o);
  return r;
}
// A call that passes the binding only after the alias is used can't change what the alias reads.
export function passedAfterUse(o: Order): string {
  const blocked = !o.ready || o.hold;
  if (blocked) return fail(o);
  return "ok";
}
export function destructuredPassedAfterUse(o: Order): string {
  const { ready, hold } = o;
  if (hold || !ready) return fail(o);
  return "ok";
}
// ... but a loop around the use brings the call back before the next use of an alias declared outside it.
export function passedInLoop(o: Order, n: number): string {
  const blocked = !o.ready || o.hold;
  for (let i = 0; i < n; i++) {
    if (blocked) return "no";
    mutate(o);
  }
  return "ok";
}
declare function fail(o: Order): string;
// A use inside a closure runs when the closure is called, not where it is written.
export function closureUse(o: Order): string {
  const blocked = !o.ready || o.hold;
  const fn = (): string => {
    if (blocked) return "no";
    return "ok";
  };
  mutate(o);
  return fn();
}
// A `for` initializer runs once; the incrementor runs before the condition is re-tested.
export function forInitializer(o: Order): string {
  for (const blocked = !o.ready || o.hold; blocked; mutate(o)) {
    return "no";
  }
  return "ok";
}
// A chain of aliases: the outermost use is the one that counts.
export function chainedAlias(o: Order): string {
  const a = !o.ready || o.hold;
  const b = a;
  mutate(o);
  if (b) return "no";
  return "ok";
}
export class Holder {
  constructor(public order: Order) {}
  reset(): void {
    this.order = next();
  }
  // 2. `this` is a binding root
  viaThis(): boolean {
    const r = this.order.ready;
    this.order = next();
    return r;
  }
  viaThisCall(): boolean {
    const r = this.order.ready;
    this.reset();
    return r;
  }
  thisStable(): boolean {
    const r = this.order.ready;
    return r;
  }
}

// 4. a computed receiver is a new receiver at every occurrence
export function twoCalls(): boolean {
  return next().ready && !next().hold;
}
export function oneCall(): boolean {
  const n = next();
  return n.ready && !n.hold;
}

// nested functions don't end the scan early
export function nestedThenEffect(o: Order, xs: number[]): boolean {
  const r = o.ready;
  xs.forEach((x) => x + 1);
  o = next();
  return r;
}
export function nestedComplexity(xs: number[]): number {
  const inner = (x: number) => (x > 0 ? 1 : 0);
  return xs.length > 0 && xs[0] !== undefined ? inner(xs[0]) : 0;
}
