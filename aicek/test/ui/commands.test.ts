import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { renderPerturb, type PerturbResult } from "../../src/perturb/index.js";
import { renderPatch, plainPatch } from "../../src/patch/render.js";
import type { PatchView } from "../../src/patch/types.js";
import { renderProposals } from "../../src/reconfig/render.js";
import type { Proposal } from "../../src/reconfig/types.js";
import { renderReplay, renderResolvedView } from "../../src/ui/commands.js";
import { diagLine, resolveTerm, type Term } from "../../src/ui/doc.js";
import { loadConfig } from "../../src/config/load.js";

const here = (p: string) => new URL(p, import.meta.url);
const ANSI = /\u001b\[[0-9;]*m/g;
const PRETTY: Term = { mode: "pretty", color: true, width: 100 };
const NOCOLOR: Term = { mode: "pretty", color: false, width: 100 };
const PLAIN: Term = { mode: "plain", color: false, width: 100 };

function snapshot(file: string, actual: string): void {
  const url = here(`snapshots/${file}`);
  if (process.env["UPDATE_SNAPSHOTS"] === "1" || !existsSync(url)) writeFileSync(url, actual);
  expect(actual).toBe(readFileSync(url, "utf8"));
}

/** colour on, colour off (same text without escapes), plain (ASCII). */
function triple(name: string, render: (t: Term) => string): void {
  const pretty = render(PRETTY);
  const nocolor = render(NOCOLOR);
  expect(pretty).toMatch(/\u001b\[/);
  expect(pretty.replace(ANSI, "")).toBe(nocolor);
  expect(nocolor).not.toMatch(/\u001b/);
  const plain = render(PLAIN);
  expect(plain).not.toMatch(/\u001b/);
  snapshot(`${name}.pretty.txt`, pretty);
  snapshot(`${name}.pretty-nocolor.txt`, nocolor);
  snapshot(`${name}.plain.txt`, plain);
}

const fix = (n: number, file: string, line: number, over: Record<string, unknown> = {}) => ({
  iter: 1, n, rule: "CHG-002", file, line, symbol: n === 1 ? "apiDispatch" : "batchDispatch", fp: n === 1 ? "235dabcd" : "9f01c2de",
  action: "fixed" as const, method: "edits" as const, commit: "4caa379ab12c", message: `aicek patch: fix #${n} CHG-002 ${file}:${line} (fp x)`, ...over,
});

const REAL: PatchView = {
  dryRun: false, nothingSelected: false, verdict: "PASS", scoreBefore: 36, scoreAfter: 4,
  entries: [
    fix(1, "src/api.ts", 5),
    fix(2, "src/batch.ts", 5, { commit: "b81d0e9ffee1" }),
    { iter: 1, n: 3, rule: "GATE-001", file: "aicek.yml", line: 1, fp: "00aa11bb", action: "skip", reason: "needs an owner decision (config and tests are protected)", plainReason: "owner decision" },
    { iter: 1, n: 4, rule: "DUP-002", file: "src/x.ts", line: 9, fp: "11223344", action: "reject", method: "claude", reason: "agent touched protected file(s): tests/a.test.ts", plainReason: "agent touched protected file(s): tests/a.test.ts" },
  ],
  reruns: [{ iter: 1, verdict: "PASS", score: 4, remaining: 0, selected: 4 }],
};

const DRY: PatchView = {
  dryRun: true, nothingSelected: false, verdict: "FAIL", scoreBefore: 36, scoreAfter: 36,
  entries: [
    { iter: 1, n: 1, rule: "CHG-002", file: "src/api.ts", line: 5, symbol: "apiDispatch", fp: "235dabcd", action: "edits", method: "edits",
      edits: [{ file: "src/api.ts", line: 5, column: 7, endLine: 5, endColumn: 22, replacement: "!canDispatch(o)" }],
      diff: [{ file: "src/api.ts", diff: [{ kind: "hunk", text: "@@ -3,5 +3,5 @@" }, { kind: "ctx", text: "export function apiDispatch(o: Order) {" }, { kind: "del", text: "  if (!o.ready || o.hold) return reject(o);" }, { kind: "add", text: "  if (!canDispatch(o)) return reject(o);" }, { kind: "ctx", text: "  return dispatch(o);" }] }] },
    { iter: 1, n: 2, rule: "DUP-002", file: "src/b.ts", line: 3, fp: "0badf00d", action: "task", method: "claude", agent: "claude", prompt: "Fix finding #2.\nDo not touch tests." },
  ],
  reruns: [],
};

describe("patch output", () => {
  it("real run: header with counts, blocks, rerun, next", () => triple("patch-real", (t) => renderPatch(REAL, t, { logPath: ".aicek/patch-log.json" })));
  it("dry run: coloured diff and the apply command", () => triple("patch-dry", (t) => renderPatch(DRY, t, { applyCommand: "aicek patch -B" })));

  it("plain mode keeps the stable prefixes, ASCII only", () => {
    const text = plainPatch(REAL);
    expect(text).toContain("fixed   #1 CHG-002 src/api.ts:5 (fp 235dabcd)  4caa379 (edits)\n");
    expect(text).toContain("skip    #3 GATE-001 aicek.yml:1 (fp 00aa11bb): owner decision\n");
    expect(text).toContain("reject  #4 DUP-002 src/x.ts:9 (fp 11223344): agent touched protected file(s): tests/a.test.ts\n");
    expect(text).toContain("verify  PASS  score 4  0 selected finding(s) remain\n");
    expect(plainPatch(DRY)).toContain('   src/api.ts:5:7-5:22 -> "!canDispatch(o)"\n');
    expect(plainPatch(DRY)).toContain("   | Fix finding #2.\n");
    expect(plainPatch(DRY)).toMatch(/dry run: nothing changed\n$/);
    expect(renderPatch(REAL, PLAIN)).toMatch(/^[\x0a\x20-\x7e]*$/);
  });

  it("repo text never carries control characters", () => {
    const evil: PatchView = { ...REAL, entries: [{ ...REAL.entries[3]!, file: "a\u001b[31mb.ts", reason: "x\u001b]0;t\u0007y", plainReason: "x\u001b]0;t\u0007y" }] };
    for (const t of [PRETTY, PLAIN]) {
      const out = renderPatch(evil, t).replace(ANSI, "");
      expect(out).not.toMatch(/[\u001b\u0007]/);
      expect(out).toContain("\\x1b");
    }
  });
});

const proposal = (over: Partial<Proposal>): Proposal => ({
  id: "policy:canDispatch", kind: "policy", source: "mined", name: "canDispatch", support: 3, opportunities: 4, confidence: 0.75,
  evidence: [{ loc: "src/orders/policy.ts:3", note: "defines it" }, { loc: "src/portal.ts:8" }], summary: "orders are dispatched through canDispatch",
  entry: {}, yaml: "", ruleFiles: [], ...over,
});

describe("reconfig output", () => {
  const view = { dismissed: [{ id: "near-miss:ab12", reason: "intended", present: true }, { id: "policy:gone", reason: "old", present: false }], show: true };
  const near = [{ site: "src/legacy.ts:14", reason: "1 of 5 sites differ", id: "near-miss:cd34" }];
  it("blocks, dim near-misses, warn-tone dismissals, written and next", () => triple("reconfig", (t) => renderProposals([proposal({}), proposal({ id: "convention:no-raw-sql", kind: "convention", name: "no-raw-sql", source: "drafted", evidence: [] })], near, ".aicek", view, t)));
  it("no proposals", () => triple("reconfig-empty", (t) => renderProposals([], [], ".aicek", undefined, t)));
});

describe("perturb output", () => {
  const row = (run: number, variant: string, verdict: "PASS" | "FAIL", ch: string, effective = true) => ({ run, variant, verdict, score: 36, reportHash: ch.repeat(64), decisionHash: "b".repeat(64), inputHead: "c", effective });
  const res: PerturbResult = { command: "x", runs: [row(1, "exact rerun", "FAIL", "a"), row(2, "exact rerun", "FAIL", "a"), row(3, "reformatted", "FAIL", "e"), row(4, "local variables renamed", "PASS", "f", false)], exactReportsMatch: true, allDecisionsMatch: true, variantsEffective: false };
  it("aligned table with a verdict line", () => triple("perturb", (t) => renderPerturb(res, { mode: t.mode, color: t.color })));
});

describe("probe --site and config output", () => {
  it("replay", () => triple("probe-site", (t) => renderReplay({ policy: "canDispatch", row: { site: "src/orders/policy.ts:3", direction: "tighten", injected: "&& o.label", results: { portal: "PASS", api: "FAIL", batch: "PASS" } }, failures: [{ column: "api", test: "tests/label.req.ts#api > x", input: "rejects an order without a label", expected: "rejected", actual: "dispatched" }] }, t)));
  it("config", () => triple("config", (t) => renderResolvedView(loadConfig("aicek.yml", { content: readFileSync(here("../fixtures/demo-aicek.yml"), "utf8") }).config, "aicek.yml", t)));
});

describe("errors on stderr", () => {
  it("one line; the prefix is red bold only in pretty colour mode", () => {
    expect(diagLine("boom", PLAIN)).toBe("aicek: boom\n");
    expect(diagLine("boom", NOCOLOR)).toBe("aicek: boom\n");
    const c = diagLine("boom", PRETTY);
    expect(c).toBe("\u001b[1m\u001b[31maicek:\u001b[39m\u001b[22m boom\n");
    expect(diagLine("a\nb\u001b[2J", PRETTY).replace(ANSI, "").trimEnd().split("\n")).toHaveLength(1);
  });
  it("mode selection is verify's", () => {
    const base = { stream: { isTTY: true, columns: 120 }, env: {} };
    expect(resolveTerm(base)).toEqual({ mode: "pretty", color: true, width: 100 });
    expect(resolveTerm({ ...base, env: { NO_COLOR: "1" } }).mode).toBe("plain");
    expect(resolveTerm({ ...base, flag: "plain" }).mode).toBe("plain");
    expect(resolveTerm({ ...base, color: false }).mode).toBe("plain");
    expect(resolveTerm({ stream: { isTTY: false }, env: {}, flag: "pretty" })).toMatchObject({ mode: "pretty", color: true });
    expect(resolveTerm({ stream: { isTTY: false }, env: {} }).mode).toBe("plain");
  });
});

describe("control characters from repo text never reach the output", () => {
  const E = "\u001b[31m";
  const B = "\u0007";
  const bad = (s: string): string => `${s}${E}x${B}`;
  const clean = (out: string): void => {
    expect(out.replace(ANSI, "")).not.toMatch(/[\u001b\u0007]/);
    expect(out).toContain("\\x1b");
  };

  it("probe --site, both modes", () => {
    const r = { policy: bad("p"), row: { site: bad("a.ts:1"), direction: bad("d"), injected: bad("i"), results: { [bad("col")]: "FAIL", ok: "PASS" } }, failures: [{ column: bad("col"), test: bad("t"), input: bad("in"), expected: bad("e"), actual: bad("a") }] };
    for (const t of [PRETTY, NOCOLOR, PLAIN]) clean(renderReplay(r, t));
  });

  it("config keys and values", () => {
    const cfg = loadConfig("aicek.yml", { content: readFileSync(here("../fixtures/demo-aicek.yml"), "utf8") }).config;
    const evil = { ...cfg, policies: { [bad("k")]: Object.values(cfg.policies)[0]! } } as typeof cfg;
    for (const t of [PRETTY, PLAIN]) {
      const out = renderResolvedView(evil, bad("aicek.yml"), t);
      expect(out.replace(ANSI, "")).not.toMatch(/[\u001b\u0007]/);
    }
  });

  it("patch rule, symbol, log path and reasons", () => {
    const v: PatchView = { ...REAL, entries: [{ ...REAL.entries[0]!, rule: bad("no-raw"), symbol: bad("sym"), message: bad("m") }, { ...REAL.entries[3]!, rule: bad("r2") }] };
    for (const t of [PRETTY, NOCOLOR, PLAIN]) clean(renderPatch(v, t, { logPath: bad(".aicek/patch-log.json"), applyCommand: bad("aicek patch") }));
  });

  it("reconfig ids, summaries, evidence and dismissals", () => {
    const p = proposal({ id: bad("policy:x"), summary: bad("s"), evidence: [{ loc: bad("a.ts:1"), note: bad("n") }] });
    const view = { dismissed: [{ id: bad("near-miss:z"), reason: bad("why"), present: true }], show: true };
    for (const t of [PRETTY, PLAIN]) clean(renderProposals([p], [{ site: bad("s.ts:2"), reason: bad("r"), id: bad("near-miss:q") }], bad(".aicek"), view, t));
  });
});
