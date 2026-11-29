/**
 * `aicek mcp` end to end: the built server over stdio (SDK client), on the generated demo repo.
 * The verify tool must return the same report bytes as `aicek verify` for the same target.
 */
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parseTarget } from "../../src/mcp/server.js";
import { AICEK, CLI, makeDemo, runCli, type DemoRepo } from "../engine/demo.js";

const TIMEOUT = 240_000;
let demo: DemoRepo;
let client: Client;
let stderr = "";

interface VerifyOut { verdict: string; exitCode: number; score: { head: number }; findings: { number: number; rule: string; fingerprint: string }[]; reportSha: string }

const text = (r: unknown, i = 0): string => ((r as { content: { text: string }[] }).content[i]?.text ?? "");

beforeAll(async () => {
  execFileSync(process.execPath, [join(AICEK, "node_modules", "typescript", "bin", "tsc"), "-p", "tsconfig.json"], { cwd: AICEK, stdio: "ignore" });
  demo = makeDemo();
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [CLI, "mcp"],
    cwd: demo.repo,
    env: { ...(process.env as Record<string, string>), TMPDIR: demo.tmp, NO_COLOR: "1" },
    stderr: "pipe",
  });
  transport.stderr?.on("data", (d: Buffer) => (stderr += d.toString()));
  client = new Client({ name: "aicek-test", version: "0" });
  await client.connect(transport);   // initialize + initialized
}, TIMEOUT);

afterAll(async () => {
  await client?.close();
  demo?.cleanup();
});

describe("parseTarget", () => {
  it("accepts the CLI's target grammar", () => {
    expect(parseTarget(undefined)).toEqual({ mode: "tree" });
    expect(parseTarget("main..patch-b")).toEqual({ mode: "diff", base: "main", head: "patch-b" });
    expect(parseTarget("at HEAD~1")).toEqual({ mode: "at", commit: "HEAD~1" });
    expect(() => parseTarget("a...b")).toThrow(/three-dot/);
    expect(() => parseTarget("main")).toThrow(/target must be/);
  });
});

describe("aicek mcp over stdio", () => {
  it("initializes and lists the three read-only tools", async () => {
    expect(client.getServerVersion()?.name).toBe("aicek");
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name)).toEqual(["verify", "explain", "config"]);
  });

  it("verify main..patch-b: FAIL 36 with 2 CHG-002, same report hash as the CLI", async () => {
    const r = await client.callTool({ name: "verify", arguments: { target: "main..patch-b" } });
    expect(r.isError).toBeFalsy();
    const s = r.structuredContent as unknown as VerifyOut;
    expect(s.verdict).toBe("FAIL");
    expect(s.exitCode).toBe(1);
    expect(s.score.head).toBe(36);
    expect(s.findings.filter((f) => f.rule === "CHG-002")).toHaveLength(2);
    expect(text(r)).toMatch(/^FAIL score=36 /);
    const mcpBytes = readFileSync(join(demo.repo, ".aicek", "report.json"));
    expect(createHash("sha256").update(mcpBytes).digest("hex")).toBe(s.reportSha);

    const cli = runCli(demo, ["verify", "main..patch-b", "--plain"]);
    expect(cli.code).toBe(1);
    const cliSha = createHash("sha256").update(readFileSync(join(demo.repo, ".aicek", "report.json"))).digest("hex");
    expect(cliSha).toBe(s.reportSha);
    expect(cli.stdout).toBe(text(r));   // same plain view, byte for byte
  }, TIMEOUT);

  it("explain #1 and by fingerprint prefix return the same finding with its probe", async () => {
    const a = await client.callTool({ name: "explain", arguments: { target: "main..patch-b", finding: "#1" } });
    const sa = a.structuredContent as { finding: { rule: string; fingerprint: string; fix?: string }; probes: { policy: string }[] };
    expect(sa.finding.rule).toBe("CHG-002");
    expect(sa.finding.fix).toContain("canDispatch(o)");
    expect(sa.probes.map((p) => p.policy)).toEqual(["canDispatch"]);
    const b = await client.callTool({ name: "explain", arguments: { target: "main..patch-b", finding: sa.finding.fingerprint.slice(0, 10) } });
    expect((b.structuredContent as typeof sa).finding).toEqual(sa.finding);
  }, TIMEOUT);

  it("config returns the resolved config; bad input is an error result with exitCode 2", async () => {
    const c = await client.callTool({ name: "config", arguments: {} });
    expect(JSON.parse(text(c))).toHaveProperty("policies");
    const bad = await client.callTool({ name: "verify", arguments: { target: "main" } });
    expect(bad.isError).toBe(true);
    expect(bad.structuredContent).toMatchObject({ exitCode: 2 });
    expect(stderr).toContain("aicek mcp");
  }, TIMEOUT);
});
