/** Writing proposals into a config document (proposed-aicek.yml and --accept) and the terminal view. */
import { isMap, isSeq, parseDocument, Scalar, YAMLMap, YAMLSeq, type Document } from "yaml";
import { byteCompare } from "../util/sort.js";
import { sanitize } from "../ui/sanitize.js";
import { GLYPHS, muted, nextLine, paintLines, path as pathSpan, repo, type Line, type Term } from "../ui/doc.js";
import { wrapSpans } from "../ui/render-pretty.js";
import type { Span } from "../ui/theme.js";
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

/** The config text with the entries added to `reconfig.dismissed`; the list is sorted by id, comments are kept. */
export function applyDismissals(configText: string, entries: readonly { id: string; reason: string }[]): string {
  const doc = parseDocument(configText);
  if (!isMap(doc.contents)) throw new Error("config is not a YAML mapping");
  let rec = doc.get("reconfig", true);
  if (!(rec instanceof YAMLMap)) {
    rec = new YAMLMap();
    doc.set("reconfig", rec);
  }
  const map = rec as YAMLMap;
  const cur: unknown = map.get("dismissed", true);
  let list: YAMLSeq;
  if (isSeq(cur)) list = cur;
  else {
    list = new YAMLSeq();
    map.set("dismissed", list);
  }
  list.flow = false;
  for (const e of entries) list.items.push(doc.createNode({ id: e.id, reason: e.reason }, { flow: false } as never));
  const idOf = (n: unknown): string => String(isMap(n) ? (n.get("id") ?? "") : "");
  list.items.sort((a, b) => byteCompare(idOf(a), idOf(b)));
  return doc.toString({ flowCollectionPadding: false });
}

export interface DismissedView {
  dismissed: readonly { id: string; reason: string; present: boolean }[];
  show: boolean;
}

/** The terminal view: plain (the default, stable lines) or, with a pretty `term`, blocks in the shared style (cli.md#output-style). */
export function renderProposals(
  proposals: readonly Proposal[],
  notProposed: readonly { site: string; reason: string; id?: string }[],
  outDirRel: string,
  view?: DismissedView,
  term?: Term,
): string {
  if (term?.mode === "pretty") return paintLines(proposalLines(proposals, notProposed, outDirRel, view, term.width), term.color);
  return plainProposals(proposals, notProposed, outDirRel, view);
}

function plainProposals(
  proposals: readonly Proposal[],
  notProposed: readonly { site: string; reason: string; id?: string }[],
  outDirRel: string,
  view?: DismissedView,
): string {
  const lines: string[] = [];
  if (proposals.length === 0) lines.push("no proposals");
  for (const p of proposals) {
    const how = p.source === "drafted" ? "drafted by LLM" : `${p.support}/${p.opportunities} (${Math.round(p.confidence * 100)} %)`;
    lines.push(`${p.id}  ${how}`, `  ${p.summary}`);
    for (const e of p.evidence.slice(0, 3)) lines.push(`  ${e.loc}${e.note ? `  ${e.note}` : ""}`);
  }
  for (const n of notProposed) lines.push(`not proposed: ${n.site}: ${n.reason}${n.id !== undefined ? `  [${n.id}]` : ""}`);
  const dismissed = view?.dismissed ?? [];
  const present = dismissed.filter((d) => d.present);
  if (present.length > 0) lines.push(`${present.length} dismissed (aicek.yml -> reconfig.dismissed)`);
  for (const d of dismissed.filter((x) => !x.present)) lines.push(`stale dismissal: ${d.id} (no longer found; remove it from aicek.yml)`);
  if (view?.show) for (const d of dismissed) lines.push(`dismissed ${d.id}${d.present ? "" : " (stale)"}: ${d.reason}`);
  lines.push(`written: ${outDirRel}/reconfig/proposals.json, proposed-aicek.yml, rules/`);
  // Every line carries repo text (names, summaries, reasons from aicek.yml): no control characters reach the terminal.
  return `${lines.map(sanitize).join("\n")}\n`;
}

function proposalLines(
  proposals: readonly Proposal[],
  notProposed: readonly { site: string; reason: string; id?: string }[],
  outDirRel: string,
  view: DismissedView | undefined,
  width: number,
): Line[] {
  const dismissed = view?.dismissed ?? [];
  const present = dismissed.filter((d) => d.present);
  const stale = dismissed.filter((d) => !d.present);
  const out: Line[] = [];
  const n = proposals.length;
  out.push([
    { text: `${n} proposal${n === 1 ? "" : "s"}`, bold: true, ...(n === 0 ? { tone: "muted" as const } : {}) },
    muted(` · ${notProposed.length} not proposed · ${present.length} dismissed`),
  ], []);

  for (const p of proposals) {
    const how = p.source === "drafted" ? "drafted by LLM" : `${p.support}/${p.opportunities} (${Math.round(p.confidence * 100)} %)`;
    out.push([{ text: `${GLYPHS.pointer} `, tone: "code" }, { ...repo(p.id), bold: true }, { text: "  " }, muted(how)]);
    const body: Line[] = wrapSpans([{ text: sanitize(p.summary), repo: true }], Math.max(20, width - 2));
    const shown = p.evidence.slice(0, 3);
    for (const e of shown) body.push([pathSpan(e.loc), ...(e.note ? [{ text: "  " }, { ...muted(sanitize(e.note)), repo: true } as Span] : [])]);
    body.forEach((l, i) => out.push([muted(i === body.length - 1 ? GLYPHS.end : GLYPHS.bar), { text: " " }, ...l]));
    out.push([]);
  }

  for (const x of notProposed) out.push([muted(`${GLYPHS.minor} not proposed `), { ...muted(sanitize(x.site)), repo: true }, muted(`: ${sanitize(x.reason)}`), ...(x.id !== undefined ? [muted(`  [${sanitize(x.id)}]`)] : [])]);
  if (notProposed.length > 0) out.push([]);

  const warn = (text: string): Line => [{ text: `${GLYPHS.warn} ${sanitize(text)}`, tone: "warn" }];
  if (present.length > 0) out.push(warn(`${present.length} dismissed (aicek.yml → reconfig.dismissed)`));
  for (const d of stale) out.push(warn(`stale dismissal: ${d.id} (no longer found; remove it from aicek.yml)`));
  if (view?.show) for (const d of dismissed) out.push(warn(`dismissed ${d.id}${d.present ? "" : " (stale)"}: ${d.reason}`));
  if (present.length + stale.length > 0 || view?.show) out.push([]);

  out.push([muted(`written  ${sanitize(outDirRel)}/reconfig/proposals.json · proposed-aicek.yml · rules/`)]);
  if (n > 0) {
    out.push(nextLine([{ command: `aicek reconfig --accept ${sanitize(proposals[0]!.id)}`, label: "write it into aicek.yml" }, ...(n > 1 ? [{ command: "aicek reconfig --accept-all", label: "write all" }] : [])]));
  }
  return out;
}
