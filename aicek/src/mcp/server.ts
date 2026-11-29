/**
 * `aicek mcp`: the gate as MCP tools over stdio (knowledge-base/cli.md#mcp). Read-only toward the source: the
 * tools run the same engine as `aicek verify` (which writes .aicek/ like the CLI does), no LLM, no network.
 * stdout carries only the MCP protocol; diagnostics go to stderr.
 */
import { readFileSync } from "node:fs";
import { join, posix } from "node:path";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema, type CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { verify } from "../engine.js";
import { ConfigError, ToolError } from "../errors.js";
import { loadConfig } from "../config/load.js";
import { renderResolved } from "../config/resolved.js";
import { resolveTerminal } from "../config/terminal-options.js";
import { exitCodeFor } from "../report/assemble.js";
import { renderTerminal } from "../report/terminal.js";
import type { InputSpec } from "../source/index.js";
import { repoRootOf } from "../source/git.js";
import { EXIT, type Finding, type Report } from "../types.js";
import { TOOL_VERSION } from "../version.js";

export interface McpOptions {
  /** Directory inside the repo to verify; default the server's cwd. */
  repo: string;
  /** Repo-relative config path (`--config`). */
  configPath: string;
}

/** `"<base>..<head>"`, `"at <commit>"` or absent (working tree): the CLI's target grammar. */
export function parseTarget(s: string | undefined): InputSpec {
  const t = s?.trim() ?? "";
  if (t === "") return { mode: "tree" };
  const at = /^at\s+(\S+)$/.exec(t);
  if (at?.[1]) return { mode: "at", commit: at[1] };
  if (t.includes("...")) throw new ConfigError(`three-dot ranges are not supported: ${t} (use base..head)`);
  const i = t.indexOf("..");
  if (i <= 0 || i === t.length - 2 || t.indexOf("..", i + 2) !== -1 || /\s/.test(t)) {
    throw new ConfigError(`target must be "<base>..<head>" or "at <commit>", got ${t}`);
  }
  return { mode: "diff", base: t.slice(0, i), head: t.slice(i + 2) };
}

const VerifyArgs = z.object({ target: z.string().optional(), noTests: z.boolean().optional(), noProbe: z.boolean().optional() }).strict();
const ExplainArgs = z.object({ target: z.string().optional(), finding: z.string().min(1) }).strict();
const ConfigArgs = z.object({}).strict();

const TARGET_DOC = 'Diff "<base>..<head>" (e.g. "main..HEAD") or "at <commit>"; omitted: the working tree.';

export const TOOLS = [
  {
    name: "verify",
    description:
      "Run the aicek quality gate (same engine and report as `aicek verify`). Returns the plain terminal output and the key parts of the canonical report: verdict, exitCode (0 PASS, 1 FAIL, 2 error), score, findings, notChecked, reportSha.",
    inputSchema: {
      type: "object" as const,
      properties: {
        target: { type: "string", description: TARGET_DOC },
        noTests: { type: "boolean", description: "like --no-tests: skip coverage and the probe" },
        noProbe: { type: "boolean", description: "like --no-probe: skip the change experiment" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "explain",
    description: "One finding's full evidence from a verify run: message, evidence, cost, fix, the probe row and the witness test.",
    inputSchema: {
      type: "object" as const,
      properties: {
        target: { type: "string", description: TARGET_DOC },
        finding: { type: "string", description: 'finding number ("#2" or "2") or its fingerprint (a unique prefix is enough)' },
      },
      required: ["finding"],
      additionalProperties: false,
    },
  },
  {
    name: "config",
    description: "The resolved aicek.yml (defaults applied), as JSON.",
    inputSchema: { type: "object" as const, properties: {}, additionalProperties: false },
  },
];

type Run = Awaited<ReturnType<typeof verify>>;

/** Tool implementations, separate from the transport (testable without stdio). */
export class AicekTools {
  private queue: Promise<unknown> = Promise.resolve();
  constructor(private readonly o: McpOptions) {}

  /** One verify at a time: runs share .aicek/ and the snapshot cache. */
  private serial<T>(f: () => Promise<T>): Promise<T> {
    const next = this.queue.then(f, f);
    this.queue = next.catch(() => undefined);
    return next;
  }

  private async run(target: string | undefined, tests: boolean, probe: boolean): Promise<Run> {
    const repoRoot = await repoRootOf(this.o.repo);
    return this.serial(() => verify({ repoRoot, target: parseTarget(target), configPath: this.o.configPath, tests, probe }));
  }

  async verify(args: unknown): Promise<CallToolResult> {
    const a = VerifyArgs.parse(args ?? {});
    const r = await this.run(a.target, a.noTests !== true, a.noProbe !== true);
    const t = resolveTerminal(r.config.config, { flag: false, env: {}, isTTY: false });   // output.terminal sections, as `verify --plain`
    const text = renderTerminal(r.report, { mode: "plain", color: false, evidence: t.evidence, fix: t.fix, notChecked: t.notChecked, reportSha: r.reportSha, reportPath: posix.join(r.outDirRel, "report.json") });
    const structured = verifySummary(r.report, r.reportSha);
    return { content: [{ type: "text", text }, { type: "text", text: JSON.stringify(structured, null, 2) }], structuredContent: structured };
  }

  async explain(args: unknown): Promise<CallToolResult> {
    const a = ExplainArgs.parse(args ?? {});
    const r = await this.run(a.target, true, true);
    const { finding, number } = pickFinding(r.report, a.finding);
    const probes = r.report.probes.filter((p) => finding.subject !== undefined && p.policy === finding.subject);
    const fp12 = finding.fingerprint.slice(0, 12);
    const witness = r.witnesses.filter((w) => w.path.includes(fp12));
    const structured = { number, finding, probes, witness, reportSha: r.reportSha };
    return { content: [{ type: "text", text: JSON.stringify(structured, null, 2) }], structuredContent: structured };
  }

  async config(args: unknown): Promise<CallToolResult> {
    ConfigArgs.parse(args ?? {});
    const repoRoot = await repoRootOf(this.o.repo);
    let content: string;
    try {
      content = readFileSync(join(repoRoot, this.o.configPath), "utf8");
    } catch {
      throw new ConfigError("config file not found", this.o.configPath);
    }
    const text = renderResolved(loadConfig(this.o.configPath, { content }).config, true);
    return { content: [{ type: "text", text }] };
  }

  async call(name: string, args: unknown): Promise<CallToolResult> {
    try {
      if (name === "verify") return await this.verify(args);
      if (name === "explain") return await this.explain(args);
      if (name === "config") return await this.config(args);
      return errorResult(`unknown tool: ${name}`);
    } catch (e) {
      if (e instanceof ConfigError || e instanceof ToolError || e instanceof z.ZodError) return errorResult(e.message.split("\n")[0] ?? "");
      return errorResult(`internal error: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
}

/** The report's decision-relevant parts plus the exit code the CLI would return. */
export function verifySummary(report: Report, reportSha: string): Record<string, unknown> {
  return {
    verdict: report.verdict,
    exitCode: exitCodeFor(report),
    score: report.score,
    findings: report.findings.map((f, i) => ({ number: i + 1, ...f })),
    notChecked: report.notChecked,
    decisionHash: report.decisionHash,
    reportSha,
  };
}

function pickFinding(report: Report, sel: string): { finding: Finding; number: number } {
  const s = sel.trim().replace(/^#/, "");
  if (/^\d+$/.test(s)) {
    const n = Number(s);
    const f = report.findings[n - 1];
    if (!f) throw new ConfigError(`no finding #${n} (the report has ${report.findings.length})`);
    return { finding: f, number: n };
  }
  const hits = report.findings.map((f, i) => ({ finding: f, number: i + 1 })).filter((h) => h.finding.fingerprint.startsWith(s));
  if (hits.length === 1 && hits[0]) return hits[0];
  throw new ConfigError(hits.length === 0 ? `no finding with fingerprint ${s}` : `fingerprint prefix ${s} is ambiguous (${hits.length} findings)`);
}

function errorResult(message: string): CallToolResult {
  return { isError: true, content: [{ type: "text", text: JSON.stringify({ exitCode: EXIT.ERROR, error: message }) }], structuredContent: { exitCode: EXIT.ERROR, error: message } };
}

/** Serve until stdin closes. */
export async function runMcpServer(o: McpOptions): Promise<void> {
  const tools = new AicekTools(o);
  const server = new Server({ name: "aicek", version: TOOL_VERSION }, { capabilities: { tools: {} } });
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: TOOLS }));
  server.setRequestHandler(CallToolRequestSchema, async (req) => tools.call(req.params.name, req.params.arguments));
  const transport = new StdioServerTransport();
  const closed = new Promise<void>((resolve) => {
    transport.onclose = () => resolve();
    process.stdin.once("end", () => resolve());
  });
  await server.connect(transport);
  process.stderr.write(`aicek mcp ${TOOL_VERSION}: serving verify, explain, config on stdio\n`);
  await closed;
  await server.close();
}

