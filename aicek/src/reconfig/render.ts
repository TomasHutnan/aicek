/** Writing proposals into a config document (proposed-aicek.yml and --accept) and the terminal view. */
import { isMap, parseDocument, Scalar, YAMLMap, type Document } from "yaml";
import type { Proposal } from "./types.js";

function section(doc: Document, key: "policies" | "conventions"): YAMLMap {
  const cur = doc.get(key, true);
  if (cur instanceof YAMLMap) {
    if (cur.items.length === 0) cur.flow = false;   // `policies: {}` becomes a block map
    return cur;
  }
  const m = new YAMLMap();
  doc.set(key, m);
  return m;
}

/** The config text plus the proposals; with `comments`, each entry is marked as proposed. Existing text keeps its comments. */
export function applyProposals(configText: string, proposals: readonly Proposal[], opts: { comments: boolean }): string {
  const doc = parseDocument(configText);
  if (!isMap(doc.contents)) throw new Error("config is not a YAML mapping");
  for (const p of proposals) {
    if (p.kind === "experiment") {
      const policy = (doc.get("policies", true) as YAMLMap | undefined)?.get(p.name, true);
      if (!(policy instanceof YAMLMap)) throw new Error(`policy ${p.name} does not exist in the config`);
      if (policy.has("experiment")) throw new Error(`policy ${p.name} already has an experiment`);
      const key = new Scalar("experiment");
      if (opts.comments) key.commentBefore = ` PROPOSED by aicek reconfig (${p.id}; drafted by LLM). Review, then keep or delete.`;
      policy.items.push(doc.createPair(key, doc.createNode(p.entry, { flow: false } as never)));
      continue;
    }
    const map = section(doc, p.kind === "policy" ? "policies" : "conventions");
    if (map.has(p.name)) throw new Error(`${p.kind === "policy" ? "policy" : "convention"} ${p.name} already exists in the config`);
    const key = new Scalar(p.name);
    if (opts.comments) {
      const how = p.source === "drafted" ? "drafted by LLM" : `mined, support ${p.support}/${p.opportunities}`;
      key.commentBefore = ` PROPOSED by aicek reconfig (${p.id}; ${how}). Review, then keep or delete.`;
    }
    map.items.push(doc.createPair(key, doc.createNode(p.entry, { flow: false } as never)));
  }
  return doc.toString();
}

export function renderProposals(proposals: readonly Proposal[], notProposed: readonly { site: string; reason: string }[], outDirRel: string): string {
  const lines: string[] = [];
  if (proposals.length === 0) lines.push("no proposals");
  for (const p of proposals) {
    const how = p.source === "drafted" ? "drafted by LLM" : `${p.support}/${p.opportunities} (${Math.round(p.confidence * 100)} %)`;
    lines.push(`${p.id}  ${how}`, `  ${p.summary}`);
    for (const e of p.evidence.slice(0, 3)) lines.push(`  ${e.loc}${e.note ? `  ${e.note}` : ""}`);
  }
  for (const n of notProposed) lines.push(`not proposed: ${n.site}: ${n.reason}`);
  lines.push(`written: ${outDirRel}/reconfig/proposals.json, proposed-aicek.yml, rules/`);
  return `${lines.join("\n")}\n`;
}
