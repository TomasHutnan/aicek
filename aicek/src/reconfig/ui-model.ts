import type { RuleItem, RulesModel } from "../ui/rules-model.js";
import type { ProposalsFile } from "./types.js";

/** The flat list the interactive Rules panel shows: proposals, near-misses, rejected drafts, then dismissed and stale ids. */
export function rulesModel(file: ProposalsFile, outDirRel: string): RulesModel {
  const items: RuleItem[] = [];
  for (const p of file.proposals) {
    items.push({
      id: p.id,
      kind: "proposal",
      confidence: p.confidence,
      basis: p.source === "drafted" ? "drafted by LLM" : `${p.support}/${p.opportunities}`,
      summary: p.summary,
      evidence: p.evidence.map((e) => ({ loc: e.loc, ...(e.note ? { note: e.note } : {}) })),
      yaml: p.yaml,
    });
  }
  for (const n of file.notProposed) {
    items.push({ id: n.id ?? "", kind: n.id !== undefined ? "near-miss" : "rejected", summary: `${n.site}: ${n.reason}`, evidence: [] });
  }
  for (const d of file.dismissed) items.push({ id: d.id, kind: d.present ? "dismissed" : "stale", summary: d.present ? "dismissed" : "dismissed, no longer found: remove it from aicek.yml", reason: d.reason, evidence: [] });
  return { items, outDir: `${outDirRel}/reconfig` };
}
