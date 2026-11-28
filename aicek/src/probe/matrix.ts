/**
 * CHG-003 matrix, canonical site and minimal set cover (probe.md#algorithm steps 6–7).
 */
import type { ProbeOutcome } from "../types.js";

/** Exact search up to this many sites; greedy above (marked `approximate`). */
export const EXACT_COVER_LIMIT = 12;

export interface Cover {
  indices: number[];            // chosen rows, ascending
  approximate: boolean;
  uncovered: string[];          // columns no row passes (config order); the cover ignores them
}

/**
 * The smallest set of rows with a PASS in every coverable column. Rows must already be in sorted
 * site order: exact search goes by increasing set size and, within a size, by lexicographic index
 * order, so ties go to the earliest sites. Above EXACT_COVER_LIMIT rows: greedy (most new columns,
 * ties by the earliest row), `approximate: true`.
 */
export function minimalCover(rows: readonly Record<string, ProbeOutcome>[], columns: readonly string[]): Cover {
  const uncovered = columns.filter((c) => !rows.some((r) => r[c] === "PASS"));
  const need = columns.filter((c) => !uncovered.includes(c));
  if (need.length === 0) return { indices: [], approximate: rows.length > EXACT_COVER_LIMIT, uncovered };
  const covers = (chosen: number[]): boolean => need.every((c) => chosen.some((i) => rows[i]![c] === "PASS"));

  if (rows.length <= EXACT_COVER_LIMIT) {
    const n = rows.length;
    for (let size = 1; size <= n; size++) {
      const pick = (start: number, chosen: number[]): number[] | null => {
        if (chosen.length === size) return covers(chosen) ? chosen : null;
        for (let i = start; i <= n - (size - chosen.length); i++) {
          const r = pick(i + 1, [...chosen, i]);
          if (r) return r;
        }
        return null;
      };
      const found = pick(0, []);
      if (found) return { indices: found, approximate: false, uncovered };
    }
    return { indices: [], approximate: false, uncovered }; // unreachable: every needed column has a PASS row
  }

  const left = new Set(need);
  const chosen: number[] = [];
  while (left.size > 0) {
    let best = -1;
    let bestGain = 0;
    rows.forEach((r, i) => {
      if (chosen.includes(i)) return;
      const gain = [...left].filter((c) => r[c] === "PASS").length;
      if (gain > bestGain) {
        best = i;
        bestGain = gain;
      }
    });
    if (best < 0) break;
    chosen.push(best);
    for (const c of need) if (rows[best]![c] === "PASS") left.delete(c);
  }
  return { indices: chosen.sort((a, b) => a - b), approximate: true, uncovered };
}

export interface CanonicalCandidate {
  key: string;                  // site key
  inPolicy: boolean;            // the site sits in the policy function (policy.file + symbol)
  handlerLabel: string | null;  // used_by label of the handler it sits in
}

/**
 * The "one edit" site: the policy function's site; else the site in the first used_by handler
 * (config order) that has one. Candidates are in sorted site order, so the first match wins.
 */
export function canonicalSite(candidates: readonly CanonicalCandidate[], columns: readonly string[]): string | null {
  const policy = candidates.find((c) => c.inPolicy);
  if (policy) return policy.key;
  for (const col of columns) {
    const h = candidates.find((c) => c.handlerLabel === col);
    if (h) return h.key;
  }
  return null;
}

/** Matrix row results with keys in column order (the report canonicaliser sorts them anyway). */
export function orderedResults(results: Record<string, ProbeOutcome>, columns: readonly string[]): Record<string, ProbeOutcome> {
  const out: Record<string, ProbeOutcome> = {};
  for (const c of columns) out[c] = results[c] ?? "FAIL";
  return out;
}

