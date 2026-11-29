import { AsyncLocalStorage } from "node:async_hooks";

/** What a loop point reports: what it is working on and, when known, how far along (`current` of `total`). */
export interface Detail {
  detail?: string;
  current?: number;
  total?: number;
}

interface Scope {
  sink: (d: Detail) => void;
  prefix: string;
}

const store = new AsyncLocalStorage<Scope>();

/**
 * Detail reporting for the interactive UI, without threading a callback through every stage (same idea as
 * `cancelScope` in exec.ts). Observation only: `reportDetail` returns nothing and no caller reads anything back,
 * so a run produces the same report with or without a sink. Without a scope it does nothing at all.
 */
export function progressScope<T>(sink: ((d: Detail) => void) | undefined, fn: () => T): T {
  return sink ? store.run({ sink, prefix: "" }, fn) : fn();
}

/** Labels (`head`, `base`) the details reported inside `fn`; no-op without a scope. */
export function withDetailPrefix<T>(prefix: string, fn: () => T): T {
  const s = store.getStore();
  return s ? store.run({ sink: s.sink, prefix }, fn) : fn();
}

/** Report the loop point the current stage has reached. Cheap when nobody listens. */
export function reportDetail(d: Detail): void {
  const s = store.getStore();
  if (!s) return;
  s.sink(s.prefix && d.detail !== undefined ? { ...d, detail: `${s.prefix} ${d.detail}` } : s.prefix ? { ...d, detail: s.prefix } : d);
}
