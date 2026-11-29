import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { finalizeReport } from "../../src/report/assemble.js";
import { sha256Hex } from "../../src/report/canonical.js";
import type { Report } from "../../src/types.js";
import { displayWidth } from "../../src/ui/sanitize.js";
import { renderTerminal, selectMode, terminalWidth, useColor, type TerminalOptions } from "../../src/ui/index.js";
import { loadGolden } from "../golden/compare.js";
import { GATE, partialB, REPORT_SHA, reportA, reportB, reportWithTerms } from "./fixtures.js";

const here = (p: string) => new URL(p, import.meta.url);
const ANSI = /\u001b\[[0-9;]*m/g;
const PRETTY: Partial<TerminalOptions> = { mode: "pretty", color: true, width: 100 };
const PLAIN: Partial<TerminalOptions> = { mode: "plain" };

/** Golden placeholders become deterministic hex so the snapshots show realistic hashes. */
function filled(name: string): Report {
  const fill = (v: unknown, path: string): unknown => {
    if (v === "<hash>") return sha256Hex(`${name}:${path}`);
    if (v === "<sha>") return sha256Hex(`${name}:${path}`).slice(0, 40);
    if (Array.isArray(v)) return v.map((x, i) => fill(x, `${path}[${i}]`));
    if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fill(x, `${path}.${k}`)]));
    return v;
  };
  return fill(loadGolden(here(`../golden/${name}.report.json`)), "$") as Report;
}

function snapshot(file: string, actual: string): void {
  const url = here(file);
  if (process.env["UPDATE_SNAPSHOTS"] === "1" || !existsSync(url)) writeFileSync(url, actual);
  expect(actual).toBe(readFileSync(url, "utf8"));
}

const NAMES = ["patch-a", "patch-b", "patch-c", "edit-config"] as const;
const SHA = "0180" + "0".repeat(60);

describe("terminal snapshots", () => {
  for (const name of NAMES) {
    const r = filled(name);
    const o = { reportSha: SHA };
    it(`${name}: pretty with colour (width 100)`, () => snapshot(`./terminal-${name}.pretty.txt`, renderTerminal(r, { ...PRETTY, ...o })));
    it(`${name}: pretty without colour`, () => {
      const plainPretty = renderTerminal(r, { ...PRETTY, color: false, ...o });
      expect(plainPretty).not.toMatch(/\u001b/);
      expect(renderTerminal(r, { ...PRETTY, ...o }).replace(ANSI, "")).toBe(plainPretty);
      snapshot(`./terminal-${name}.pretty-nocolor.txt`, plainPretty);
    });
    it(`${name}: plain`, () => snapshot(`./terminal-${name}.plain.txt`, renderTerminal(r, { ...PLAIN, ...o })));
  }
});

describe("plain mode invariants", () => {
  for (const name of NAMES) {
    const r = filled(name);
    const out = renderTerminal(r, { ...PLAIN, color: true, width: 10, reportSha: SHA });
    const lines = out.trimEnd().split("\n");
    it(`${name}: ASCII only, no escapes, never wrapped`, () => {
      expect(out).toMatch(/^[\x09\x0a\x20-\x7e]*$/);
      expect(out).not.toMatch(/\u001b/);
      expect(out).toBe(renderTerminal(r, { ...PLAIN, width: 200, reportSha: SHA }));   // width is ignored
    });
    it(`${name}: line 1 is the summary, the last line is NEXT or REPORT`, () => {
      expect(lines[0]).toMatch(new RegExp(`^${r.verdict} score=\\d+ .*blocker=\\d+ .*range=\\S+ config=\\S+ version=\\S+`));
      expect(lines.at(-1)).toMatch(r.findings.length > 0 ? /^NEXT / : /^REPORT /);
      expect(lines.some((l) => l.startsWith("REPORT "))).toBe(true);
    });
    it(`${name}: every file:line is a standalone token`, () => {
      for (const f of r.findings) expect(out).toMatch(new RegExp(`(^| )${f.file.replace(/\./g, "\\.")}:${f.line}( |$)`, "m"));
      expect(out).not.toMatch(/\(\S+\.ts:\d+\)/);   // the symbol is parenthesised, never a location
      expect(out).not.toMatch(/#\w+ \(\S+:\d+\)/);
    });
  }
  it("prints identical bytes for the same report", () => {
    const r = filled("patch-c");
    expect(renderTerminal(r, PLAIN)).toBe(renderTerminal(structuredClone(r), PLAIN));
    expect(renderTerminal(r, PRETTY)).toBe(renderTerminal(structuredClone(r), PRETTY));
  });
});

describe("pretty mode", () => {
  it("wraps prose deterministically at the given width and keeps file:line whole", () => {
    const r = filled("patch-c");
    const out = renderTerminal(r, { ...PRETTY, color: false, width: 60 });
    for (const l of out.split("\n")) {
      if (/^[│└] /.test(l) || /^[│└] \w+ /.test(l)) expect([...l].length).toBeLessThanOrEqual(60);
    }
    expect(out).toContain("src/orders/policy.ts:3");
    expect(out).toBe(renderTerminal(r, { ...PRETTY, color: false, width: 60 }));
    expect(out).not.toBe(renderTerminal(r, { ...PRETTY, color: false, width: 100 }));
  });
  it("colours the roles from the design", () => {
    const out = renderTerminal(reportB(), PRETTY);
    expect(out).toContain("\u001b[1m\u001b[30m\u001b[41m FAIL \u001b[49m\u001b[39m\u001b[22m");   // badge: bold black on red
    expect(out).toContain("\u001b[4msrc/api.ts:4\u001b[24m");                                          // path underlined, nothing else inside
    expect(renderTerminal(reportA(), PRETTY)).toContain("\u001b[42m PASS ");
  });
  it("omits zero counts and says so when there is nothing", () => {
    expect(renderTerminal(reportB(), { ...PRETTY, color: false }).split("\n")[0]).toContain("score 36 (+36 from 0) · 2 blocker   ");
    expect(renderTerminal(reportA(), { ...PRETTY, color: false }).split("\n")[0]).toContain("no findings");
  });
  it("prints the probe once, not in each finding", () => {
    const out = renderTerminal(reportB(), { ...PRETTY, color: false });
    expect(out).not.toContain("probe after");
    expect(out.match(/Probe canDispatch/g)).toHaveLength(1);
    expect(out).toContain("│ ✓ Portal   × API   × Batch");
  });
});

describe("options", () => {
  it("--max-findings prints the first N findings and a summary of the rest", () => {
    const r = reportB();
    const plain = renderTerminal(r, { ...PLAIN, maxFindings: 1 });
    expect(plain).toContain("#1 BLOCKER");
    expect(plain).not.toContain("#2 BLOCKER");
    expect(plain).toContain("... +1 more (1 blocker) in .aicek/report.json");
    expect(renderTerminal(r, { ...PRETTY, color: false, maxFindings: 1 })).toContain("… +1 more (1 blocker) in .aicek/report.json");
    expect(renderTerminal(r, PLAIN)).not.toContain("more (");
    expect(renderTerminal(r, { ...PLAIN, maxFindings: 5 })).not.toContain("more (");
  });
  it("evidence, fix and notChecked can be switched off", () => {
    const r = filled("patch-c");
    const out = renderTerminal(r, { ...PLAIN, evidence: false, fix: false, notChecked: false });
    expect(out).not.toMatch(/^ {2}(why|input|proof|fix):/m);
    expect(out).not.toContain("NOT_CHECKED");
    expect(out).toContain("  cost: 2 edit sites");
  });
  it("lists notChecked, full-scan headers and an approximate cover", () => {
    const p = partialB();
    p.input = { mode: "at", head: "abc123", treeHash: "e".repeat(40) };
    p.notChecked = [{ site: "src/z.ts:3", reason: "unknown direction" }, { site: "src/a.ts:1", reason: "more than 12 atoms" }];
    p.probes[0]!.approximate = true;
    const r = finalizeReport(p, { gate: GATE });
    const plain = renderTerminal(r, PLAIN);
    expect(plain.split("\n")[0]).toContain("range=at:abc123");
    expect(plain.split("\n")[0]).not.toContain("base=");
    expect(plain).toContain("NOT_CHECKED 2\n  - src/a.ts:1 more than 12 atoms\n  - src/z.ts:3 unknown direction\n");
    expect(plain).toContain("sites_needed=3 approx=yes");
    expect(plain).toContain("REPORT .aicek/report.json decision=");
    expect(renderTerminal(r, { ...PRETTY, color: false })).toContain("3 sites needed (approx.)");
  });
  it("marks coverage not measured", () => {
    const r = reportB();
    r.score.coverage = "not-measured";
    expect(renderTerminal(r, PLAIN).split("\n")[0]).toMatch(/ coverage=not-measured$/);
    expect(renderTerminal(r, { ...PRETTY, color: false }).split("\n")[0]).toContain("coverage not measured");
  });
  it("defaults to plain, no colour", () => {
    expect(renderTerminal(reportB())).toBe(renderTerminal(reportB(), PLAIN));
    expect(renderTerminal(reportB(), { reportSha: REPORT_SHA })).toContain("sha256=9c2e...");
  });
});

describe("mode selection", () => {
  const tty = { isTTY: true, env: {} };
  it("is pretty on a TTY and plain otherwise", () => {
    expect(selectMode(tty)).toBe("pretty");
    expect(selectMode({ isTTY: false, env: {} })).toBe("plain");
  });
  it("NO_COLOR (non-empty), TERM=dumb and --no-color give plain", () => {
    expect(selectMode({ isTTY: true, env: { NO_COLOR: "1" } })).toBe("plain");
    expect(selectMode({ isTTY: true, env: { NO_COLOR: "" } })).toBe("pretty");
    expect(selectMode({ isTTY: true, env: { TERM: "dumb" } })).toBe("plain");
    expect(selectMode({ isTTY: true, env: { TERM: "xterm-256color" } })).toBe("pretty");
    expect(selectMode({ ...tty, color: false })).toBe("plain");
  });
  it("flags override the environment", () => {
    expect(selectMode({ isTTY: false, env: {}, flag: "pretty" })).toBe("pretty");
    expect(selectMode({ isTTY: true, env: { NO_COLOR: "1" }, flag: "pretty" })).toBe("pretty");
    expect(selectMode({ isTTY: true, env: {}, flag: "plain" })).toBe("plain");
  });
  it("colour needs pretty mode and no NO_COLOR / dumb / --no-color", () => {
    expect(useColor("pretty", tty)).toBe(true);
    expect(useColor("plain", tty)).toBe(false);
    expect(useColor("pretty", { isTTY: false, env: {}, flag: "pretty" })).toBe(true);
    expect(useColor("pretty", { isTTY: true, env: { NO_COLOR: "1" }, flag: "pretty" })).toBe(false);
    expect(useColor("pretty", { ...tty, color: false })).toBe(false);
    expect(useColor("pretty", { isTTY: true, env: { TERM: "dumb" } })).toBe(false);
  });
  it("width is min(columns || 100, 100)", () => {
    expect(terminalWidth(undefined)).toBe(100);
    expect(terminalWidth(0)).toBe(100);
    expect(terminalWidth(80)).toBe(80);
    expect(terminalWidth(250)).toBe(100);
    expect(terminalWidth(10)).toBe(40);
  });
});

describe("hostile repo text", () => {
  const hostile = (): Report => {
    const r = reportB();
    const f = r.findings[0]!;
    f.message = "dup\n#1 BLOCKER X\u001b[2J\r\u001b]8;;http://evil\u0007PASS score=0\u0085 ";
    f.file = "a\nPASS score=0.ts";
    f.symbol = "a.ts#sym\nNEXT x";
    f.subject = "pol\nFAIL y";
    f.fix = "fix\nREPORT z\u0008\u007f";
    f.evidence.push({ kind: "note", message: "ev\nPROBE evil\ttab", loc: { file: "l\nNEXT.ts", line: 1, column: 1 } });
    r.notChecked = [{ site: "s\nNEXT", reason: "r\r\nREPORT x" }];
    r.probes[0]!.failures[0]!.input = "in\nFAIL q";
    return r;
  };
  for (const [name, o] of [["plain", PLAIN], ["pretty", { ...PRETTY, color: false }]] as const) {
    it(`${name}: no control bytes and no spoofed line starts`, () => {
      const out = renderTerminal(hostile(), { ...o, reportSha: REPORT_SHA });
      expect(out).not.toMatch(new RegExp("[\\u0000-\\u0009\\u000b-\\u001f\\u007f-\\u009f\\u2028\\u2029]"));
      const lines = out.trimEnd().split("\n");
      if (name === "plain") {
        expect(lines.filter((l) => l.startsWith("#"))).toHaveLength(2);
        expect(lines.filter((l) => l.startsWith("PROBE"))).toHaveLength(1);
        expect(lines.filter((l) => l.startsWith("REPORT"))).toHaveLength(1);
        expect(lines.filter((l) => l.startsWith("NEXT"))).toHaveLength(1);
        expect(lines.filter((l) => /^(PASS|FAIL)/.test(l))).toHaveLength(1);
        expect(lines.at(-1)).toMatch(/^NEXT /);
      }
      expect(out).toContain("\\x1b[2J");
      expect(out).toContain("\\n#1 BLOCKER X");
    });
  }
});

describe("pretty wrapping of long and wide text", () => {
  const widthOf = (l: string): number => displayWidth(l);
  for (const [label, text] of [["ascii", "a".repeat(120)], ["wide", "中文".repeat(55)]] as const) {
    it(`never exceeds the width (${label})`, () => {
      const r = reportB();
      r.findings[0]!.message = text;
      r.findings[0]!.evidence = [{ kind: "note", message: `${text} ${text}` }];
      const out = renderTerminal(r, { ...PRETTY, color: false, width: 100 });
      const rows = out.split("\n").filter((l) => /^[│└ ] /.test(l) || l.startsWith("│") || l.startsWith("└"));
      expect(rows.length).toBeGreaterThan(3);
      for (const l of rows) expect(widthOf(l)).toBeLessThanOrEqual(100);
      expect(out.replace(/[\s│└]|why/g, "")).toContain(text.replace(/\s/g, ""));
    });
  }
  it("measures wide and combining characters", () => {
    expect(displayWidth("中a")).toBe(3);
    expect(displayWidth("é")).toBe(1);
  });
  it("renders the plain SCORE line as sum(...)", () => {
    expect(renderTerminal(reportB(), PLAIN)).toContain("SCORE 36 base=0 delta=+36 formula=sum(CRAP*(1+dup)*sites)");
  });
});

describe("score breakdown block", () => {
  const strip = (s: string): string => s.replace(ANSI, "");
  it("patch B: one row per handler with the factors and the location", () => {
    const out = strip(renderTerminal(reportB(), { ...PRETTY, color: false }));
    expect(out).toContain("Score 36 (+36 from 0)  Σ CRAP × (1 + copy) × sites");
    expect(out).toMatch(/│ apiDispatch {4}18 = CRAP 3 × 2 \(copies canDispatch\) × 3 sites {3}src\/api\.ts:4\n/);
    expect(out).toMatch(/└ batchDispatch {2}18 = CRAP 3 × 2 \(copies canDispatch\) × 3 sites {3}src\/batch\.ts:4\n/);
    expect(renderTerminal(reportB(), PLAIN)).toContain("  term: apiDispatch src/api.ts:4 crap=3 dup=1 copies=canDispatch sites=3 risk=18\n");
  });
  it("more than 5 copy-free functions are summed in one line; at most 10 rows, then +N more", () => {
    const r = reportWithTerms(12, 7);
    const pretty = strip(renderTerminal(r, { ...PRETTY, color: false }));
    expect(pretty.match(/^[│└] copy\d+ /gm)?.length).toBe(10);
    expect(pretty).toContain("+ 7 functions without copies: 7");
    expect(pretty).toContain("+2 more in .aicek/report.json");
    expect(pretty).not.toContain("plain0");
    const plain = renderTerminal(r, PLAIN);
    expect(plain.match(/^ {2}term: /gm)?.length).toBe(10);
    expect(plain).toContain("  terms_without_copies: 7 risk=7\n");
    expect(plain).toContain("  ... +2 more terms in .aicek/report.json\n");
  });
  it("up to 5 copy-free functions are listed individually", () => {
    const out = renderTerminal(reportWithTerms(1, 5), PLAIN);
    expect(out.match(/^ {2}term: plain\d/gm)?.length).toBe(5);
    expect(out).not.toContain("terms_without_copies");
  });
  it("repo text in terms is sanitised", () => {
    for (const mode of [PRETTY, PLAIN]) expect(renderTerminal(reportWithTerms(2, 0, true), mode)).not.toMatch(/\u001b\[2J/);
    expect(strip(renderTerminal(reportWithTerms(2, 0, true), PRETTY))).toContain("ev\\x1b[2Jil");
    expect(renderTerminal(reportWithTerms(2, 0, true), PLAIN)).toContain("ev\\x1b[2Jil");
    expect(renderTerminal(reportWithTerms(2, 0, true), PLAIN)).toContain("copies=p\\x1b[31mol");
  });
  it("is deterministic", () => {
    const r = reportWithTerms(12, 7);
    expect(renderTerminal(r, PLAIN)).toBe(renderTerminal(structuredClone(r), PLAIN));
  });
});
