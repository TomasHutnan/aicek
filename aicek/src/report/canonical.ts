import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import canonicalizeImport from "canonicalize";

// canonicalize ships CJS with a default export; normalise both interop shapes.
const canonicalize = ((canonicalizeImport as unknown as { default?: unknown }).default ??
  canonicalizeImport) as (value: unknown) => string | undefined;

/** RFC 8785 canonical JSON (sorted keys, normalised numbers). Rejects values with no JSON form. */
export function canonicalJson(value: unknown): string {
  const out = canonicalize(value);
  if (out === undefined) throw new TypeError("value has no canonical JSON form");
  return out;
}

export function sha256Hex(data: string | Buffer): string {
  return createHash("sha256").update(data).digest("hex");
}

/** sha256 of the canonical JSON of a value. */
export function canonicalHash(value: unknown): string {
  return sha256Hex(canonicalJson(value));
}

/** Write canonical JSON plus a trailing newline. The report hash is sha256 of exactly these bytes. */
export function writeCanonical(path: string, value: unknown): string {
  const text = canonicalJson(value) + "\n";
  writeFileSync(path, text);
  return sha256Hex(text);
}
