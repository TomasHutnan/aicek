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
  /** false: nested loops report what they work on, but not their own i/n (the outer stage keeps the bar). */
  counts: boolean;
}

const store = new AsyncLocalStorage<Scope>();

/**
 * Detail reporting for the interactive UI, without threading a callback through every stage (same idea as
 * `cancelScope` in exec.ts). Observation only: `reportDetail` returns nothing and no caller reads anything back,
 * so a run produces the same report with or without a sink. Without a scope it does nothing at all.
 */
export function progressScope<T>(sink: ((d: Detail) => void) | undefined, fn: () => T): T {
  return sink ? store.run({ sink, prefix: "", counts: true }, fn) : store.exit(fn);   // an unhooked run nested in a hooked one must not report to the outer sink
}

/** Labels (`head`, `base`) the details reported inside `fn`; no-op without a scope. */
export function withDetailPrefix<T>(prefix: string, fn: () => T, opts: { counts?: boolean } = {}): T {
  const s = store.getStore();
  return s ? store.run({ sink: s.sink, prefix, counts: opts.counts !== false && s.counts }, fn) : fn();
}

/** Report the loop point the current stage has reached. Cheap when nobody listens. */
export function reportDetail(d: Detail): void {
  const s = store.getStore();
  if (!s) return;
  const { current: _c, total: _t, ...bare } = d;
  const base = s.counts ? d : bare;
  s.sink(s.prefix ? { ...base, detail: base.detail !== undefined ? `${s.prefix} ${base.detail}` : s.prefix } : base);
}
