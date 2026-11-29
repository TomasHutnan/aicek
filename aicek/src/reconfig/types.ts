/** Shapes of `.aicek/reconfig/proposals.json` (knowledge-base/reconfig.md). */

export interface EvidenceItem {
  /** `file:line`, repo-relative, line from an AST node. */
  loc: string;
  note?: string;
}

export interface Proposal {
  /** `policy:<name>`, `convention:<key>` or `experiment:<policy>`; what `--accept` takes. */
  id: string;
  kind: "policy" | "convention" | "experiment";
  source: "mined" | "drafted";
  /** Key under `policies:` / `conventions:`; for an experiment, the policy it belongs to. */
  name: string;
  support: number;
  opportunities: number;
  /** support / opportunities, rounded to 3 decimals (1 for drafts). */
  confidence: number;
  /** Capped (EVIDENCE_CAP) and sorted by file, line. */
  evidence: EvidenceItem[];
  /** One line saying what the proposal means. */
  summary: string;
  /** The config entry as it will be written (JSON form of the YAML). */
  entry: Record<string, unknown>;
  /** The entry as YAML, ready to paste under its section. */
  yaml: string;
  /** Rule files to write next to the config: repo-relative path → content. Sorted by path. */
  ruleFiles: { path: string; content: string }[];
  /** Experiment drafts: the requirement test file to write (repo-relative `.req.ts` path, content). */
  testFile?: { path: string; content: string };
  /** Drafts only: the owner's prose and what the rule run found. */
  draft?: { prose: string; model: string; hits: number | null; explanation: string; notCovered: string | null };
}

export interface NotProposed {
  /** `near-miss:<hex>` for mined near-misses (stable under moves and reformatting); absent for rejected drafts. */
  id?: string;
  site: string;
  reason: string;
}

export interface ProposalsFile {
  version: 1;
  input: { mode: "tree" | "at"; ref: string; treeHash: string };
  proposals: Proposal[];
  notProposed: NotProposed[];
  /** From `aicek.yml` reconfig.dismissed, sorted by id; `present` = the id was found in this run. */
  dismissed: { id: string; reason: string; present: boolean }[];
}

export const EVIDENCE_CAP = 10;
