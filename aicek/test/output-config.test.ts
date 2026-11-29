import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { githubOutputLines, renderResolved } from "../src/config/resolved.js";
import { loadConfig } from "../src/config/load.js";
import { ConfigError } from "../src/errors.js";
import { escapeData, escapeProperty, renderAnnotations } from "../src/report/annotations.js";
import { renderMarkdown } from "../src/report/markdown.js";
import { toSarif } from "../src/report/sarif.js";
import { renderTerminal, resolveColor } from "../src/report/terminal.js";
import { parseCli } from "../src/cli.js";

const colorOf = (argv: string[]) => (parseCli(argv) as { global: { color?: boolean } }).global.color;
import { reportB, reportA } from "./report/fixtures.js";

const MIN = `version: 1
requires: aicek 0.2.0
language: typescript
source: ["src/**/*.ts"]
tests: ["tests/**/*.spec.ts"]
`;
const load = (extra: string) => loadConfig("aicek.yml", { content: MIN + extra });

describe("schema", () => {
  it("accepts every new key", () => {
    const { config } = load(`output:
  formats: [text, md]
  terminal: { color: never, evidence: false, fix: false, not_checked: false }
  markdown: { max_findings: 1, max_evidence_blocks: 0, owner_table: false, not_checked: false }
  sarif: { min_severity: high }
  witness: false
ci: { pr_comment: on-failure, sarif_upload: false, annotations: true }
`);
    expect(config.output.sarif.min_severity).toBe("high");
    expect(config.ci.pr_comment).toBe("on-failure");
  });
  it.each([
    ["output:\n  terminal: { colour: auto }\n", /terminal.*colour|Unrecognized/i, 3],
    ["output:\n  terminal:\n    color: sometimes\n", /color/, 4],
    ["ci:\n  pr_comment: sometimes\n", /pr_comment/, 7],
    ["ci:\n  extra: 1\n", /Unrecognized|extra/, 7],
    ["output:\n  markdown: { max_findings: -1 }\n", /max_findings/, 7],
  ])("rejects %j with a line", (extra, msg) => {
    try {
      load(extra);
      throw new Error("accepted");
    } catch (e) {
      expect(e).toBeInstanceOf(ConfigError);
      expect((e as Error).message).toMatch(msg);
      expect((e as ConfigError).line).toBeGreaterThanOrEqual(6);
    }
  });
  it("output and ci edits change the config hash (GATE-001 keeps holding them)", () => {
    expect(load("ci: { annotations: true }\n").hash).not.toBe(loadConfig("aicek.yml", { content: MIN }).hash);
  });
});

describe("aicek config", () => {
  it("--github-output lines follow ci.* and derive verify_formats", () => {
    expect(githubOutputLines(load("").config)).toEqual([
      "pr_comment=always", "sarif_upload=true", "annotations=false", "formats=text,json,sarif", "verify_formats=text,json,sarif,md",
    ]);
    expect(githubOutputLines(load("output: { formats: [text] }\nci: { pr_comment: never, sarif_upload: false, annotations: true }\n").config)).toEqual([
      "pr_comment=never", "sarif_upload=false", "annotations=true", "formats=text", "verify_formats=text",
    ]);
  });
  it("prints defaults deterministically", () => {
    const c = load("").config;
    expect(renderResolved(c, true)).toBe(renderResolved(c, true));
    expect(JSON.parse(renderResolved(c, true)).ci).toEqual({ annotations: false, pr_comment: "always", sarif_upload: true });
    expect(renderResolved(c, false)).toContain("pr_comment: always");
  });
  it("parses the command and flags", () => {
    expect(parseCli(["config", "--github-output", "--from", "origin/main"])).toMatchObject({ cmd: "config", githubOutput: true, from: "origin/main" });
    expect(parseCli(["--json", "config"])).toMatchObject({ cmd: "config", json: true });
  });
  it("appends to $GITHUB_OUTPUT (file contract)", () => {
    const d = mkdtempSync(join(tmpdir(), "aicek-go-"));
    try {
      const f = join(d, "out");
      writeFileSync(f, "x=1\n");
      appendFileSync(f, githubOutputLines(load("").config).join("\n") + "\n");
      expect(readFileSync(f, "utf8").startsWith("x=1\npr_comment=always\n")).toBe(true);
    } finally {
      rmSync(d, { recursive: true, force: true });
    }
  });
});

describe("flags beat config", () => {
  it("--color / --no-color / absent", () => {
    expect(colorOf(["--color", "verify"])).toBe(true);
    expect(colorOf(["--no-color", "verify"])).toBe(false);
    expect(colorOf(["verify"])).toBeUndefined();
    expect(parseCli(["verify", "--annotations"])).toMatchObject({ annotations: true });
    expect(parseCli(["verify", "--no-annotations"])).toMatchObject({ annotations: false });
    expect(parseCli(["verify"])).not.toHaveProperty("annotations");
  });
  it("resolveColor: flag, then config, then TTY/NO_COLOR", () => {
    expect(resolveColor({ flag: false, config: "always", isTTY: true })).toBe(false);
    expect(resolveColor({ flag: true, config: "never" })).toBe(true);
    expect(resolveColor({ config: "always", env: { NO_COLOR: "1" } })).toBe(true);
    expect(resolveColor({ config: "never", isTTY: true })).toBe(false);
    expect(resolveColor({ config: "auto", isTTY: true, env: {} })).toBe(true);
    expect(resolveColor({ config: "auto", isTTY: true, env: { NO_COLOR: "1" } })).toBe(false);
    expect(resolveColor({ config: "auto", isTTY: false, env: {} })).toBe(false);
  });
});

describe("renderers: defaults unchanged, each option changes only its output", () => {
  it("defaults equal no options", () => {
    const r = reportB();
    expect(renderMarkdown(r, { maxFindings: 50, maxEvidenceBlocks: 10, ownerTable: true, notChecked: true })).toBe(renderMarkdown(r));
    expect(renderTerminal(r, { evidence: true, fix: true, notChecked: true })).toBe(renderTerminal(r));
    expect(toSarif(r, { minSeverity: "info" })).toEqual(toSarif(r));
  });
  it("terminal switches", () => {
    const r = reportB();
    const full = renderTerminal(r);
    expect(full).toContain("why:");
    expect(full).toContain("fix:");
    expect(full).toContain("next:");
    expect(renderTerminal(r, { evidence: false })).not.toContain("why:");
    const nf = renderTerminal(r, { fix: false });
    expect(nf).not.toContain("fix:");
    expect(nf).not.toContain("next:");
    expect(nf).toContain("why:");
    expect(renderTerminal(r, { color: true })).toMatch(/\u001b\[/);
    expect(renderTerminal(r, { color: false })).not.toMatch(/\u001b\[/);
  });
  it("markdown caps and sections", () => {
    const r = reportB();
    expect(r.findings.length).toBeGreaterThan(1);
    const capped = renderMarkdown(r, { maxFindings: 1 });
    expect(capped).toContain(`+${r.findings.length - 1} more in report.json`);
    expect(renderMarkdown(r, { maxEvidenceBlocks: 0 })).not.toContain("<details>\n<summary>#");
    expect(renderMarkdown(r)).toContain("Owner's table");
    expect(renderMarkdown(r, { ownerTable: false })).not.toContain("Owner's table");
    expect(renderMarkdown(r, { notChecked: false })).not.toContain("Not checked");
    expect(renderMarkdown(r)).toContain("Not checked");
  });
  it("sarif min_severity filters results and rules", () => {
    const r = reportB();
    const all = toSarif(r).runs[0]!.results!.length;
    expect(all).toBe(r.findings.length);
    expect(toSarif(r, { minSeverity: "blocker" }).runs[0]!.results!.length).toBe(r.findings.filter((f) => f.severity === "blocker").length);
    const none = toSarif(reportA(), { minSeverity: "blocker" }).runs[0]!;
    expect(none.results).toEqual([]);
    expect(none.tool.driver.rules).toEqual([]);
  });
});

describe("annotations", () => {
  it("escapes workflow-command metacharacters", () => {
    expect(escapeData("a%b\r\nc::error")).toBe("a%25b%0D%0Ac::error");
    expect(escapeProperty("x:y,z%")).toBe("x%3Ay%2Cz%25");
  });
  it("one command per blocker/high/medium finding, AST line, no injection", () => {
    const r = reportB();
    const evil = { ...r, findings: [{ ...r.findings[0]!, file: "a,b:c.ts", message: "x\n::error::pwned" }] };
    const out = renderAnnotations(evil);
    expect(out.split("\n").filter(Boolean)).toHaveLength(1);
    expect(out).toContain("file=a%2Cb%3Ac.ts,line=");
    expect(out).toContain("x%0A::error::pwned");
    expect(out.startsWith("::error ")).toBe(true);
    expect(renderAnnotations(reportA())).toBe("");
  });
});
