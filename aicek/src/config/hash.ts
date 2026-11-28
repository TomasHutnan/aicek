import { canonicalHash } from "../report/canonical.js";

/**
 * Config hash: sha256 over the RFC 8785 canonical JSON of the document as written (before defaults).
 * Hashing what the owner wrote means formatting, comments and key order don't change it,
 * while any edit to a value does. `requires` pins the tool version, so defaults can't drift under it.
 */
export function configHash(raw: unknown): string {
  return canonicalHash(raw);
}

/** Short form for display: "aicek.yml@a3f9". */
export function shortHash(hash: string, n = 4): string {
  return hash.slice(0, n);
}
