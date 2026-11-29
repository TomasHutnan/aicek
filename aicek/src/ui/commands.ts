/** Terminal views of the small commands (`probe --site`, `config`): same theme, glyphs and modes as verify (cli.md#output-style). */
import { stringify } from "yaml";
import { sanitize } from "./sanitize.js";
import { canonicalJson } from "../report/canonical.js";
import type { AicekConfig } from "../config/schema.js";
import type { ProbeFailure } from "../types.js";
import { GLYPHS, muted, nextLine, paintLines, path, repo, type Line, type Term } from "./doc.js";
import { gutterRows } from "./render-pretty.js";
import type { Span } from "./theme.js";

export interface ReplayView {
  policy: string | null;
  row: { site: string; direction: string; injected: string; results: Record<string, string> };
  failures: readonly ProbeFailure[];
}

/** `aicek probe --site`: the replayed row and its failures. Plain keeps the exact earlier lines. */
export function renderReplay(r: ReplayView, t: Term): string {
  if (t.mode === "plain") {
    const z = sanitize;
    const cells = Object.entries(r.row.results).map(([c, v]) => `${z(c)} ${z(v)}`).join(", ");
    return `${z(r.row.site)}  ${z(r.row.direction)}  ${z(r.row.injected)}\n${cells}\n${r.failures.map((f) => `  FAIL ${z(f.column)}: ${z(f.input)} (expected ${z(f.expected)}, actual ${z(f.actual)})\n`).join("")}`;
  }
  const head: Line = [{ text: "Probe", bold: true }, ...(r.policy ? [{ text: " " }, repo(r.policy, "code")] : []), muted(" one edit at "), path(r.row.site), muted(` · ${r.row.direction} · `), repo(r.row.injected, "code")];
  const cells: Span[] = [];
  Object.entries(r.row.results).forEach(([c, v], i) => {
    if (i > 0) cells.push({ text: "   " });
    cells.push(v === "PASS" ? { text: `${GLYPHS.ok} ${sanitize(c)}`, tone: "ok" } : { text: `${GLYPHS.fail} ${sanitize(c)}`, tone: "danger", bold: true });
  });
  const rows = [{ spans: cells }, ...r.failures.map((f) => ({ spans: [{ text: sanitize(f.column), tone: "danger" as const }, { text: "  " }, repo(f.input), muted(` (expected ${sanitize(f.expected)}, actual ${sanitize(f.actual)})  `), repo(f.test, "muted")] }))];
  const lines: Line[] = [head, ...gutterRows(rows, t.width, 0)];
  const failed = Object.values(r.row.results).some((v) => v !== "PASS");
  if (failed) lines.push(nextLine([{ command: "aicek verify", label: "the full report with this probe" }]));
  return paintLines(lines, t.color);
}

/** `aicek config` (human form): the resolved YAML. Plain is the YAML itself; pretty dims the keys and puts a title above. */
export function renderResolvedView(c: AicekConfig, configPath: string, t: Term): string {
  const yaml = stringify(JSON.parse(canonicalJson(c)) as unknown);
  if (t.mode === "plain") return yaml;
  const lines: Line[] = [[{ text: "Resolved config", bold: true }, muted(` · ${configPath}`)], []];
  for (const l of yaml.replace(/\n$/, "").split("\n")) {
    const m = /^(\s*(?:- )?)([^:#\s][^:]*):(.*)$/.exec(l);
    if (!m) lines.push([repo(l)]);
    else {
      const val = (m[3] ?? "").trim();
      const tone = val === "true" ? "ok" : val === "false" ? "muted" : undefined;
      lines.push([{ text: m[1] ?? "" }, { ...muted(m[2] ?? ""), repo: true }, muted(":"), ...(val === "" ? [] : [{ text: " " }, repo(val, tone)])]);
    }
  }
  return paintLines(lines, t.color);
}
