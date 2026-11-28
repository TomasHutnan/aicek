/** Public API of the fact extractor (consumed by rules, probe and score). */
export { extractFacts, bodyHash, type SnapshotMeta } from "./extract.js";
export {
  ATOM_CAP, atomsOf, canonicalize, condText, displayText, unqualify, equivalent, evaluate, isBooleanish, isPredicateCallback, negate,
  normalizeCondition, type CondAnalysis, type NormalizeOptions, type RelPath,
} from "./conditions.js";
export { complexity, isBranch } from "./complexity.js";
export { compactText, structuralText } from "./text.js";
