#!/usr/bin/env node
/**
 * aicek command tree (knowledge-base/cli.md). `parseCli` is pure and tested; `main` dispatches.
 */
import { pathToFileURL } from "node:url";
import { Command, CommanderError, InvalidArgumentError, Option } from "commander";
import { ConfigError, ToolError } from "./errors.js";
import { EXIT, type ExitCode, type Severity } from "./types.js";
import { TOOL_VERSION } from "./version.js";

export interface GlobalOptions {
  config: string;
  json: boolean;
  color: boolean;
}

export type VerifyTarget =
  | { mode: "tree" }
  | { mode: "diff"; base: string; head: string }
  | { mode: "at"; commit: string };

export type ParsedCommand =
  | {
      cmd: "verify";
      global: GlobalOptions;
      target: VerifyTarget;
      selfCheck: boolean;             // --verify
      failOn?: "blocker" | "high";
      approve?: string;
      approveHead: boolean;
      probe: boolean;                 // false with --no-probe
    }
  | { cmd: "probe"; global: GlobalOptions; site: { file: string; line: number }; target: VerifyTarget }
  | { cmd: "perturb"; global: GlobalOptions; base: string; head: string; runs: number }
  | {
      cmd: "patch";
      global: GlobalOptions;
      threshold: Severity | null;     // null when only -n was given
      numbers: number[];              // sorted, unique
      maxIter: number;
      agent: "claude" | "opencode";
      dryRun: boolean;
    }
  | { cmd: "reconfig"; global: GlobalOptions; acceptAll: boolean; llm: boolean }
  | { cmd: "help"; output: string }
  | { cmd: "version"; output: string };

/** `a..b` → {base, head}. Rejects three-dot ranges and empty sides. */
export function parseRange(s: string): { base: string; head: string } {
  if (s.includes("...")) throw new InvalidArgumentError(`three-dot ranges are not supported: ${s} (use base..head)`);
  const i = s.indexOf("..");
  if (i <= 0 || i === s.length - 2 || s.indexOf("..", i + 2) !== -1) {
    throw new InvalidArgumentError(`expected base..head, got ${s}`);
  }
  return { base: s.slice(0, i), head: s.slice(i + 2) };
}

function parseVerifyTarget(args: string[]): VerifyTarget {
  if (args.length === 0) return { mode: "tree" };
  if (args[0] === "at") {
    if (args.length !== 2 || !args[1]) throw new InvalidArgumentError("usage: aicek verify at <commit>");
    return { mode: "at", commit: args[1] };
  }
  if (args.length === 1 && args[0]) return { mode: "diff", ...parseRange(args[0]) };
  throw new InvalidArgumentError("usage: aicek verify [<base>..<head> | at <commit>]");
}

function positiveInt(name: string) {
  return (v: string): number => {
    if (!/^\d+$/.test(v) || Number(v) < 1) throw new InvalidArgumentError(`${name} must be a positive integer`);
    return Number(v);
  };
}

function collectInt(v: string, prev: number[] = []): number[] {
  if (!/^\d+$/.test(v) || Number(v) < 1) throw new InvalidArgumentError(`finding number must be a positive integer, got ${v}`);
  return [...prev, Number(v)];
}

function parseSite(v: string): { file: string; line: number } {
  const m = /^(.+):(\d+)$/.exec(v);
  if (!m || !m[1] || Number(m[2]) < 1) throw new InvalidArgumentError(`expected <file>:<line>, got ${v}`);
  return { file: m[1], line: Number(m[2]) };
}

const THRESHOLD_ORDER: Severity[] = ["blocker", "high", "medium", "low"];

/** Parse argv (without node and script). Throws CommanderError / InvalidArgumentError on bad input. */
export function parseCli(argv: readonly string[]): ParsedCommand {
  let result: ParsedCommand | undefined;
  let out = "";

  const program = new Command("aicek")
    .description("Deterministic quality gate for AI-written code")
    .version(TOOL_VERSION, "-V, --version")
    .option("--config <path>", "config file", "aicek.yml")
    .option("--json", "print the report JSON to stdout", false)
    .option("--no-color", "disable colours")
    .exitOverride()
    .configureOutput({ writeOut: (s) => (out += s), writeErr: (s) => (out += s) });

  const global = (): GlobalOptions => {
    const o = program.opts<{ config: string; json: boolean; color: boolean }>();
    return { config: o.config, json: o.json, color: o.color };
  };

  program
    .command("verify")
    .description("check a diff (base..head), a commit (at <commit>) or the working tree")
    .argument("[target...]", "<base>..<head> | at <commit>")
    .option("--verify", "run twice and compare report hashes", false)
    .addOption(new Option("--fail-on <severity>", "override gate.fail_on").choices(["blocker", "high"]))
    .option("--approve <hash>", "approve a config change for GATE-001")
    .option("--approve-head", "approve the head config's hash", false)
    .option("--no-probe", "skip the change experiment (CHG-003)")
    .action((target: string[], o: { verify: boolean; failOn?: "blocker" | "high"; approve?: string; approveHead: boolean; probe: boolean }) => {
      if (o.approve && o.approveHead) throw new InvalidArgumentError("--approve and --approve-head are mutually exclusive");
      result = {
        cmd: "verify",
        global: global(),
        target: parseVerifyTarget(target),
        selfCheck: o.verify,
        ...(o.failOn ? { failOn: o.failOn } : {}),
        ...(o.approve ? { approve: o.approve } : {}),
        approveHead: o.approveHead,
        probe: o.probe,
      };
    });

  program
    .command("probe")
    .description("replay one experiment injection and rerun its tests")
    .requiredOption("--site <file:line>", "decision site", parseSite)
    .argument("[target...]", "<base>..<head> | at <commit>")
    .action((target: string[], o: { site: { file: string; line: number } }) => {
      result = { cmd: "probe", global: global(), site: o.site, target: parseVerifyTarget(target) };
    });

  program
    .command("perturb")
    .description("rerun verify on harmless variants and print both hashes per run")
    .argument("<range>", "<base>..<head>", parseRange)
    .option("--runs <n>", "exact reruns", positiveInt("--runs"), 10)
    .action((range: { base: string; head: string }, o: { runs: number }) => {
      result = { cmd: "perturb", global: global(), ...range, runs: o.runs };
    });

  program
    .command("patch")
    .description("let agents fix findings from the last verify, then verify again")
    .option("-a, --all", "every finding (default)", false)
    .option("-B, --blocker", "blockers only", false)
    .option("-H, --high", "high and above", false)
    .option("-M, --medium", "medium and above", false)
    .option("-L, --low", "everything", false)
    .option("-n <number>", "finding number from the last verify (repeatable)", collectInt, [] as number[])
    .option("--max-iter <n>", "fix → verify iterations", positiveInt("--max-iter"), 1)
    .addOption(new Option("--agent <agent>", "coding agent").choices(["claude", "opencode"]).default("claude"))
    .option("--dry-run", "print the tasks only", false)
    .action((o: { all: boolean; blocker: boolean; high: boolean; medium: boolean; low: boolean; n: number[]; maxIter: number; agent: "claude" | "opencode"; dryRun: boolean }) => {
      const picked: Severity[] = [];
      if (o.blocker) picked.push("blocker");
      if (o.high) picked.push("high");
      if (o.medium) picked.push("medium");
      if (o.low || o.all) picked.push("low");
      // The lowest threshold wins; nothing at all means every finding.
      let threshold: Severity | null = null;
      for (const s of THRESHOLD_ORDER) if (picked.includes(s)) threshold = s;
      if (threshold === null && o.n.length === 0) threshold = "low";
      result = {
        cmd: "patch",
        global: global(),
        threshold,
        numbers: [...new Set(o.n)].sort((a, b) => a - b),
        maxIter: o.maxIter,
        agent: o.agent,
        dryRun: o.dryRun,
      };
    });

  program
    .command("reconfig")
    .description("propose new rules for the owner to accept or reject")
    .option("--accept-all", "accept every proposal", false)
    .option("--no-llm", "mining only, no LLM drafting")
    .action((o: { acceptAll: boolean; llm: boolean }) => {
      result = { cmd: "reconfig", global: global(), acceptAll: o.acceptAll, llm: o.llm };
    });

  try {
    program.parse([...argv], { from: "user" });
  } catch (e) {
    if (e instanceof CommanderError && (e.code === "commander.helpDisplayed" || e.code === "commander.help")) {
      return { cmd: "help", output: out };
    }
    if (e instanceof CommanderError && e.code === "commander.version") return { cmd: "version", output: out };
    throw e;
  }
  if (!result) {
    // No subcommand: show help.
    return { cmd: "help", output: program.helpInformation() };
  }
  return result;
}

/** Run the CLI; returns the exit code. */
export async function main(argv: readonly string[]): Promise<ExitCode> {
  let parsed: ParsedCommand;
  try {
    parsed = parseCli(argv);
  } catch (e) {
    const msg = e instanceof Error ? e.message.replace(/^error: /, "") : String(e);
    process.stderr.write(`aicek: ${msg}\n`);
    return EXIT.ERROR;
  }
  try {
    switch (parsed.cmd) {
      case "help":
      case "version":
        process.stdout.write(parsed.output);
        return EXIT.PASS;
      default:
        process.stderr.write(`aicek ${parsed.cmd}: not implemented\n`);
        return EXIT.ERROR;
    }
  } catch (e) {
    if (e instanceof ConfigError || e instanceof ToolError) {
      process.stderr.write(`aicek: ${e.message}\n`);
      return EXIT.ERROR;
    }
    process.stderr.write(`aicek: internal error: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}\n`);
    return EXIT.ERROR;
  }
}

const invokedDirectly = process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
if (invokedDirectly) {
  main(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}
