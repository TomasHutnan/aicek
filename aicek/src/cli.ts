#!/usr/bin/env node
/**
 * aicek command tree (knowledge-base/cli.md). `parseCli` is pure and tested; `main` dispatches.
 */
import { spawnSync } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Command, CommanderError, InvalidArgumentError, Option } from "commander";
import { basename, join, posix, relative, isAbsolute } from "node:path";
import { outputDir, replayProbe, reportText, verify } from "./engine.js";
import { ConfigError, ToolError } from "./errors.js";
import { canonicalRepoPath } from "./config/protected.js";
import { exitCodeFor } from "./report/assemble.js";
import { renderTerminal } from "./report/terminal.js";
import { resolveTerminal } from "./config/terminal-options.js";
import { renderAnnotations } from "./report/annotations.js";
import { githubOutputLines, renderResolved } from "./config/resolved.js";
import { loadConfig } from "./config/load.js";
import { appendFileSync, readFileSync } from "node:fs";
import { readFileAt } from "./source/git.js";
import { selectMode, terminalWidth, useColor } from "./ui/index.js";
import { renderReplay, renderResolvedView } from "./ui/commands.js";
import { diagLine, paintLines, resolveTerm, type Term } from "./ui/doc.js";
import type { Tone } from "./ui/theme.js";
import { renderMarkdown } from "./report/markdown.js";
import { REPORT_JSON } from "./report/write.js";
import { perturb, renderPerturb, writePerturb } from "./perturb/index.js";
import { PATCH_LOG_JSON, previewFix, runPatch } from "./patch/index.js";
import { patchSummary, renderPatch } from "./patch/render.js";
import { sanitize } from "./ui/sanitize.js";
import type { RulesDeps } from "./ui/rules-model.js";
import { sha256Hex } from "./report/canonical.js";
import { splitCommand } from "./util/exec.js";
import { repoRootOf, resolveCommit } from "./source/git.js";
import { diagnoseTarget } from "./source/refs.js";
import { EXIT, type ExitCode, type Severity } from "./types.js";
import { TOOL_VERSION } from "./version.js";

export interface GlobalOptions {
  config: string;
  json: boolean;
  color: boolean | undefined;   // --color / --no-color; undefined: output.terminal.color decides
  style?: "pretty" | "plain";     // --pretty / --plain; absent: chosen from the environment (ui/mode.ts)
}

/** Style flags read straight from argv, for errors raised before (or without) a parsed command. */
function argvGlobal(argv: readonly string[]): Pick<GlobalOptions, "style" | "color"> {
  return { style: argv.includes("--pretty") ? "pretty" : argv.includes("--plain") ? "plain" : undefined, color: argv.includes("--no-color") ? false : undefined } as Pick<GlobalOptions, "style" | "color">;
}

/** stdout / stderr terminal for a command: same mode rules as verify (ui/mode.ts). */
const termOf = (g: Pick<GlobalOptions, "style" | "color">, stream: { isTTY?: boolean | undefined; columns?: number | undefined } = process.stdout): Term => resolveTerm({ flag: g.style, color: g.color, stream, env: process.env });

/** `aicek: message` on stderr: one line, a red bold prefix in pretty mode. `raw` keeps newlines (stack traces). */
function diag(message: string, g: Pick<GlobalOptions, "style" | "color">, tone: Tone = "danger", raw = false): void {
  process.stderr.write(raw ? `aicek: ${message}\n` : diagLine(message, termOf(g, process.stderr), tone));
}

export const OUTPUT_FORMATS = ["text", "json", "sarif", "md", "html"] as const;
export type OutputFormat = (typeof OUTPUT_FORMATS)[number];

function parseFormats(v: string): OutputFormat[] {
  const items = v.split(",").map((s) => s.trim()).filter((s) => s !== "");
  for (const f of items) {
    if (!(OUTPUT_FORMATS as readonly string[]).includes(f)) throw new InvalidArgumentError(`unknown format ${f} (expected ${OUTPUT_FORMATS.join(", ")})`);
  }
  if (items.length === 0) throw new InvalidArgumentError("--format needs at least one format");
  return [...new Set(items)] as OutputFormat[];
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
      tests: boolean;                 // false with --no-tests
      formats?: OutputFormat[];       // --format, overrides output.formats
      annotations?: boolean;          // --annotations / --no-annotations, overrides ci.annotations
      maxFindings?: number;           // --max-findings
    }
  | { cmd: "ui"; global: GlobalOptions; target: VerifyTarget; pick?: boolean; probe: boolean; tests: boolean }
  | { cmd: "config"; global: GlobalOptions; json: boolean; githubOutput: boolean; from?: string }
  | { cmd: "probe"; global: GlobalOptions; site: { file: string; line: number }; target: VerifyTarget }
  | { cmd: "perturb"; global: GlobalOptions; base: string; head: string; runs: number; tests: boolean }
  | {
      cmd: "patch";
      global: GlobalOptions;
      threshold: Severity | null;     // null when only -n was given
      numbers: number[];              // sorted, unique
      maxIter: number;
      agent?: "claude" | "opencode" | "none";   // absent: none when every selected finding has edits, else claude
      dryRun: boolean;
    }
  | { cmd: "reconfig"; global: GlobalOptions; target: VerifyTarget; accept: string[]; acceptAll: boolean; dismiss: string[]; reason?: string; showDismissed: boolean; drafts: string[]; probeDrafts: { policy: string; prose: string }[] }
  | { cmd: "skills-install"; global: GlobalOptions; dir: string; agents: string; force: boolean }
  | { cmd: "skills-list"; global: GlobalOptions }
  | { cmd: "help"; output: string }
  | { cmd: "mcp"; global: GlobalOptions; repo: string }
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
    .option("--color", "force colours (overrides output.terminal.color)")
    .option("--no-color", "disable colours")
    .option("--pretty", "force the pretty terminal view (glyphs, colour, wrapping)")
    .option("--plain", "force the plain terminal view (ASCII, stable prefixes, no colour)")
    .option("-i, --interactive", "open the interactive session (same as `aicek ui`; TTY only)", false)
    .exitOverride()
    .configureOutput({ writeOut: (s) => (out += s), writeErr: (s) => (out += s) });

  const global = (): GlobalOptions => {
    const o = program.opts<{ config: string; json: boolean; color?: boolean; pretty?: boolean; plain?: boolean }>();
    if (o.pretty && o.plain) throw new InvalidArgumentError("--pretty and --plain are mutually exclusive");
    return { config: o.config, json: o.json, color: o.color, ...(o.pretty ? { style: "pretty" as const } : o.plain ? { style: "plain" as const } : {}) };
  };

  program
    .command("verify")
    .description("check a diff (base..head), a commit (at <commit>) or the working tree")
    .argument("[target...]", "<base>..<head> | at <commit>")
    .option("--verify", "run twice and compare report hashes", false)
    .addOption(new Option("--fail-on <severity>", "override gate.fail_on").choices(["blocker", "high"]))
    .option("--approve <hash>", "approve a config change for GATE-001")
    .option("--approve-head", "approve the head config's hash", false)
    .option("--no-probe", "skip the probe (CHG-003)")
    .option("--no-tests", "do not run the repo's tests: coverage not measured (cov = 100 %), probe skipped")
    .option("--format <list>", "comma-separated output formats (text, json, sarif, md, html); overrides output.formats", parseFormats)
    .option("--annotations", "print GitHub ::error/::warning commands for blocker, high and medium findings (overrides ci.annotations)")
    .option("--no-annotations", "do not print workflow commands")
    .option("--max-findings <n>", "print only the first n findings in the terminal view (default: all)", positiveInt("--max-findings"))
    .action((target: string[], o: { maxFindings?: number; verify: boolean; failOn?: "blocker" | "high"; approve?: string; approveHead: boolean; probe: boolean; tests: boolean; format?: OutputFormat[]; annotations?: boolean }) => {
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
        tests: o.tests,
        ...(o.format ? { formats: o.format } : {}),
        ...(o.annotations !== undefined ? { annotations: o.annotations } : {}),
        ...(o.maxFindings ? { maxFindings: o.maxFindings } : {}),
      };
    });

  program
    .command("ui")
    .description("interactive session: live progress, findings, evidence, fix preview (TTY only)")
    .argument("[target...]", "<base>..<head> | at <commit> (none: choose in the session, key r)")
    .option("--base <ref>", "open on this base (with --head; alone: head is HEAD); not with a positional target")
    .option("--head <ref>", "open on this head (needs --base)")
    .option("--no-probe", "skip the probe (CHG-003)")
    .option("--no-tests", "do not run the repo's tests")
    .action((target: string[], o: { probe: boolean; tests: boolean; base?: string; head?: string }) => {
      if (o.base !== undefined || o.head !== undefined) {
        if (target.length > 0) throw new InvalidArgumentError("--base/--head cannot be combined with a positional target (use one or the other)");
        if (o.base === undefined) throw new InvalidArgumentError("--head needs --base");
        if (o.base === "" || o.head === "") throw new InvalidArgumentError("--base and --head need a ref");
        result = { cmd: "ui", global: global(), target: { mode: "diff", base: o.base, head: o.head ?? "HEAD" }, probe: o.probe, tests: o.tests };
        return;
      }
      result = { cmd: "ui", global: global(), target: parseVerifyTarget(target), pick: target.length === 0, probe: o.probe, tests: o.tests };
    });

  program
    .command("config")
    .description("print the resolved config (defaults applied)")
    .option("--github-output", "append the ci.* options as key=value lines to $GITHUB_OUTPUT", false)
    .option("--from <rev>", "read the config from this git revision (falls back to the working tree when it has none)")
    .action((o: { githubOutput: boolean; from?: string }) => {
      result = { cmd: "config", global: global(), json: program.opts<{ json: boolean }>().json, githubOutput: o.githubOutput, ...(o.from ? { from: o.from } : {}) };
    });

  program
    .command("probe")
    .description("replay one probe injection and rerun its tests")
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
    .option("--no-tests", "pass --no-tests to every verify run")
    .action((range: { base: string; head: string }, o: { runs: number; tests: boolean }) => {
      result = { cmd: "perturb", global: global(), ...range, runs: o.runs, tests: o.tests };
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
    .addOption(new Option("--agent <agent>", "coding agent for findings without edits (none: deterministic edits only)").choices(["claude", "opencode", "none"]))
    .option("--dry-run", "print the tasks and edits only, change nothing", false)
    .action((o: { all: boolean; blocker: boolean; high: boolean; medium: boolean; low: boolean; n: number[]; maxIter: number; agent?: "claude" | "opencode" | "none"; dryRun: boolean }) => {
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
        ...(o.agent ? { agent: o.agent } : {}),
        dryRun: o.dryRun,
      };
    });

  program
    .command("reconfig")
    .description("propose new rules (mining, optional LLM drafting) for the owner to accept or reject")
    .argument("[target...]", "at <commit> (default: the working tree)")
    .option("--accept <id...>", "write these proposals into the config", [] as string[])
    .option("--accept-all", "write every proposal into the config", false)
    .option("--dismiss <id...>", "stop showing these proposals / near-misses; recorded in aicek.yml (reconfig.dismissed)", [] as string[])
    .option("--reason <text>", "why (required with --dismiss)")
    .option("--show-dismissed", "list dismissed ids with their reasons", false)
    .option("--draft <prose>", "draft a rule from prose with the LLM (repeatable)", (v: string, prev: string[] = []) => [...prev, v], [] as string[])
    .option("--draft-probe <policy-and-prose...>", 'draft a policy\'s probe (requirement + tests) from the prose of the next requirement: --draft-probe canDispatch "every order needs a shipping label"')
    .action((target: string[], o: { accept: string[]; acceptAll: boolean; dismiss: string[]; reason?: string; showDismissed: boolean; draft: string[]; draftProbe?: string[] }) => {
      const t = parseVerifyTarget(target);
      if (t.mode === "diff") throw new InvalidArgumentError("usage: aicek reconfig [at <commit>]");
      if (o.dismiss.length > 0 && (o.reason === undefined || o.reason.trim() === "")) throw new InvalidArgumentError("--dismiss needs --reason \"<text>\"");
      if (o.reason !== undefined && o.dismiss.length === 0) throw new InvalidArgumentError("--reason only goes with --dismiss");
      const clash = o.acceptAll ? o.dismiss : o.dismiss.filter((id) => o.accept.includes(id));
      if (clash.length > 0) throw new InvalidArgumentError(`cannot both accept and dismiss ${clash.join(", ")}`);
      const de = o.draftProbe ?? [];
      if (de.length % 2 !== 0) throw new InvalidArgumentError('usage: aicek reconfig --draft-probe <policy> "<prose of the next requirement>"');
      const probeDrafts = Array.from({ length: de.length / 2 }, (_, i) => ({ policy: de[2 * i]!, prose: de[2 * i + 1]! }));
      result = { cmd: "reconfig", global: global(), target: t, accept: o.accept, acceptAll: o.acceptAll, dismiss: o.dismiss, ...(o.reason !== undefined ? { reason: o.reason } : {}), showDismissed: o.showDismissed, drafts: o.draft, probeDrafts };
    });

  program
    .command("mcp")
    .description("serve verify, explain and config as MCP tools over stdio (read-only, no LLM)")
    .option("--repo <dir>", "repository to verify (default: the current directory)", ".")
    .action((o: { repo: string }) => {
      result = { cmd: "mcp", global: global(), repo: o.repo };
    });

  const skills = program.command("skills").description("install the agent skills that teach coding agents to use aicek");
  skills
    .command("install")
    .description("copy the aicek skills into <dir>/.agents/skills and link them for the chosen agents")
    .option("--dir <repo>", "target repository (default: the current directory)", ".")
    .option("--agents <list>", "comma-separated agents to link for: claude, codex, opencode", "claude,codex,opencode")
    .option("--force", "overwrite files and links that differ", false)
    .action((o: { dir: string; agents: string; force: boolean }) => {
      result = { cmd: "skills-install", global: global(), dir: o.dir, agents: o.agents, force: o.force };
    });
  skills
    .command("list")
    .description("print the bundled skills and what they are for")
    .action(() => {
      result = { cmd: "skills-list", global: global() };
    });

  try {
    program.parse([...argv], { from: "user" });
  } catch (e) {
    if (e instanceof CommanderError && (e.code === "commander.helpDisplayed" || e.code === "commander.help")) {
      // `aicek -i` has no subcommand, which commander answers with the help.
      if (e.code === "commander.help" && program.opts<{ interactive: boolean }>().interactive) return { cmd: "ui", global: global(), target: { mode: "tree" }, pick: true, probe: true, tests: true };
      return { cmd: "help", output: out };
    }
    if (e instanceof CommanderError && e.code === "commander.version") return { cmd: "version", output: out };
    throw e;
  }
  if (program.opts<{ interactive: boolean }>().interactive) {
    // `-i` alone opens the session on the working tree; `-i verify <target>` opens it on that target.
    if (!result) return { cmd: "ui", global: global(), target: { mode: "tree" }, pick: true, probe: true, tests: true };
    if (result.cmd === "verify") return { cmd: "ui", global: result.global, target: result.target, probe: result.probe, tests: result.tests };
    if (result.cmd !== "ui") throw new InvalidArgumentError("-i works with `aicek`, `aicek ui` and `aicek verify`");
  }
  if (!result) {
    // No subcommand: show help.
    return { cmd: "help", output: program.helpInformation() };
  }
  return result;
}

/**
 * `aicek verify`: run the engine on the repo containing the current directory, write the outputs,
 * print the terminal view (or the report JSON with --json) and map the verdict to 0/1.
 */
async function runVerify(p: Extract<ParsedCommand, { cmd: "verify" }>): Promise<ExitCode> {
  const repoRoot = await repoRootOf(process.cwd());
  const result = await verify({
    repoRoot,
    target: p.target,
    configPath: p.global.config,
    ...(p.failOn ? { failOn: p.failOn } : {}),
    ...(p.approve ? { approve: p.approve } : {}),
    approveHead: p.approveHead,
    probe: p.probe,
    tests: p.tests,
    selfCheck: p.selfCheck,
    ...(p.formats ? { formats: p.formats } : {}),
  });
  const formats: readonly string[] = p.formats ?? result.config.config.output.formats;
  if (p.global.json) {
    process.stdout.write(reportText(result.report));
  } else if (p.formats?.includes("md") && !formats.includes("text")) {
    const md = result.config.config.output.markdown;   // same options as the written report.md
    process.stdout.write(renderMarkdown(result.report, { maxFindings: md.max_findings, maxEvidenceBlocks: md.max_evidence_blocks, ownerTable: md.owner_table, notChecked: md.not_checked }));   // `--format md` alone prints the comment body
  } else if (formats.includes("text")) {
    // Mode from flags/TTY/NO_COLOR (ui/mode.ts); colour and sections from output.terminal + flags (config/terminal-options.ts).
    const isTTY = process.stdout.isTTY === true;
    const mode = selectMode({ flag: p.global.style, isTTY, env: process.env, color: p.global.color });
    const t = resolveTerminal(result.config.config, { flag: p.global.color, env: process.env, isTTY });
    process.stdout.write(
      renderTerminal(result.report, {
        mode,
        color: mode === "pretty" && t.color,
        width: terminalWidth(process.stdout.columns),
        evidence: t.evidence,
        fix: t.fix,
        notChecked: t.notChecked,
        ...(p.maxFindings ? { maxFindings: p.maxFindings } : {}),
        reportSha: result.reportSha,
        reportPath: posix.join(result.outDirRel, REPORT_JSON),
      }),
    );
  }
  if (p.annotations ?? result.config.config.ci.annotations) (p.global.json ? process.stderr : process.stdout).write(renderAnnotations(result.report));
  if (formats.includes("html")) diag("html output is not implemented yet; skipped", p.global, "warn");
  if (result.selfCheck) diag(`--verify: 2 runs, identical report sha256 ${result.selfCheck[0]}`, p.global, "ok");
  return exitCodeFor(result.report);
}

/** `aicek config`: the resolved config; `--github-output` appends the ci.* lines to $GITHUB_OUTPUT. */
async function runConfigCmd(p: Extract<ParsedCommand, { cmd: "config" }>): Promise<ExitCode> {
  const repoRoot = await repoRootOf(process.cwd());
  let content: string | undefined;
  if (p.from) content = (await readFileAt(repoRoot, p.from, p.global.config)) ?? undefined;
  // An older base config may pin an older aicek; only a config read from that revision skips the version check.
  const fromRev = content !== undefined;
  if (content === undefined) content = readFileSync(join(repoRoot, p.global.config), "utf8");
  const raw = /^requires:\s*aicek\s+(\d+\.\d+\.\d+)/m.exec(content);
  const loaded = loadConfig(p.global.config, { content, ...(fromRev && raw?.[1] ? { toolVersion: raw[1] } : {}) });
  if (p.githubOutput) {
    const file = process.env["GITHUB_OUTPUT"];
    if (!file) throw new ConfigError("--github-output needs $GITHUB_OUTPUT");
    appendFileSync(file, githubOutputLines(loaded.config).join("\n") + "\n");
  }
  process.stdout.write(p.json ? renderResolved(loaded.config, true) : renderResolvedView(loaded.config, p.global.config, termOf(p.global)));
  return EXIT.PASS;
}

/** `aicek probe --site`: print the replayed row and failures; 0 when every entry point passes, 1 otherwise. */
async function runProbeCmd(p: Extract<ParsedCommand, { cmd: "probe" }>): Promise<ExitCode> {
  const repoRoot = await repoRootOf(process.cwd());
  const out = await replayProbe({ repoRoot, target: p.target, configPath: p.global.config, site: `${p.site.file}:${p.site.line}` });
  if (!out.row) {
    for (const n of out.notChecked) diag(`${n.site}: ${n.reason}`, p.global);
    return EXIT.ERROR;
  }
  if (p.global.json) {
    process.stdout.write(`${JSON.stringify({ policy: out.policy, row: out.row, failures: out.failures }, null, 2)}\n`);
  } else {
    process.stdout.write(renderReplay({ policy: out.policy, row: out.row, failures: out.failures }, termOf(p.global)));
  }
  return Object.values(out.row.results).every((r) => r === "PASS") ? EXIT.PASS : EXIT.FAIL;
}

/** `aicek perturb`: exact reruns plus harmless variants, each in a fresh verify process; 0 when the hashes hold. */
async function runPerturbCmd(p: Extract<ParsedCommand, { cmd: "perturb" }>): Promise<ExitCode> {
  const repoRoot = await repoRootOf(process.cwd());
  const res = await perturb({
    repoRoot,
    base: p.base,
    head: p.head,
    runs: p.runs,
    tests: p.tests,
    cliPath: fileURLToPath(import.meta.url),
    configPath: p.global.config,
  });
  writePerturb(join(repoRoot, ".aicek"), res);
  const t = termOf(p.global);
  process.stdout.write(p.global.json ? `${JSON.stringify(res, null, 2)}\n` : renderPerturb(res, { mode: t.mode, color: t.color }));
  return res.exactReportsMatch && res.allDecisionsMatch && res.variantsEffective ? EXIT.PASS : EXIT.FAIL;
}

/** `aicek reconfig`: write the proposals; 1 when a draft was rejected or an --accept id is unknown. */
async function runReconfigCmd(p: Extract<ParsedCommand, { cmd: "reconfig" }>): Promise<ExitCode> {
  const { reconfig, renderProposals, perunClient } = await import("./reconfig/index.js");
  const repoRoot = await repoRootOf(process.cwd());
  const res = await reconfig({
    repoRoot,
    target: p.target as { mode: "tree" } | { mode: "at"; commit: string },
    configPath: p.global.config,
    accept: p.accept,
    acceptAll: p.acceptAll,
    ...(p.dismiss.length > 0 && p.reason !== undefined ? { dismiss: p.dismiss, reason: p.reason } : {}),
    ...(p.drafts.length > 0 ? { drafts: p.drafts } : {}),
    ...(p.probeDrafts.length > 0 ? { probeDrafts: p.probeDrafts } : {}),
    ...(p.drafts.length + p.probeDrafts.length > 0 ? { client: perunClient() } : {}),
  });
  process.stdout.write(p.global.json ? `${JSON.stringify(res.file, null, 2)}\n` : renderProposals(res.file.proposals, res.file.notProposed, res.outDirRel, { dismissed: res.file.dismissed, show: p.showDismissed }, termOf(p.global)));
  if (res.accepted.length > 0) diag(`accepted ${res.accepted.join(", ")} into ${p.global.config}; GATE-001 will hold the change for review`, p.global, "ok");
  for (const id of res.unknownIds) diag(`unknown proposal ${id}; nothing accepted`, p.global, "warn");
  if (res.dismissedNow.length > 0) diag(`dismissed ${res.dismissedNow.join(", ")} in ${p.global.config} (reconfig.dismissed); GATE-001 will hold the change for review`, p.global, "ok");
  for (const id of res.alreadyDismissed) diag(`${id} is already dismissed; nothing changed`, p.global, "warn");
  for (const id of res.unknownDismissIds) diag(`unknown id ${id}; nothing dismissed`, p.global, "warn");
  return res.rejectedDrafts.length > 0 || res.unknownIds.length > 0 || res.unknownDismissIds.length > 0 ? EXIT.FAIL : EXIT.PASS;
}

/** `aicek patch`: fix findings from the last verify (edits first, agents for the rest), rerun verify. */
async function runPatchCmd(p: Extract<ParsedCommand, { cmd: "patch" }>): Promise<ExitCode> {
  const repoRoot = await repoRootOf(process.cwd());
  const t = termOf(p.global);
  const res = await runPatch({
    repoRoot,
    configPath: p.global.config,
    threshold: p.threshold,
    numbers: p.numbers,
    maxIter: p.maxIter,
    ...(p.agent ? { agent: p.agent } : {}),
    dryRun: p.dryRun,
    // Plain mode streams the stable lines as each finding is done; pretty renders the whole run once it is over.
    ...(t.mode === "plain" ? {} : { out: () => {} }),
    onProgress: (text) => {
      if (t.mode === "pretty" && process.stderr.isTTY === true) process.stderr.write(`${paintLines([[{ text: `aicek: ${sanitize(text)} …`, tone: "muted" }]], t.color)}`);
    },
  });
  if (t.mode === "pretty") {
    const flags = [p.threshold && p.threshold !== "low" ? { blocker: "-B", high: "-H", medium: "-M" }[p.threshold as string] : undefined, ...p.numbers.map((n) => `-n${n}`), p.agent ? `--agent ${p.agent}` : undefined, p.maxIter !== 1 ? `--max-iter ${p.maxIter}` : undefined, p.global.config !== "aicek.yml" ? `--config ${p.global.config}` : undefined].filter((x): x is string => x !== undefined);
    process.stdout.write(renderPatch(res.view, t, { applyCommand: ["aicek patch", ...flags].join(" "), logPath: `${outputDir(loadConfig(join(repoRoot, p.global.config)).config).replace(/\/+$/, "")}/${PATCH_LOG_JSON}` }));
  }
  return res.exit;
}

/**
 * Where `$VISUAL` / `$EDITOR` is told to go: `+line -- file`, or `--goto file:line` for the VS Code family. `file` comes
 * from the report, so it must stay inside the repo (no `..`, no symlink out) and never look like an option. No shell.
 */
export function openInEditor(repoRoot: string, file: string, line: number): { message: string; spawned: boolean } {
  const where = `${file}:${line}`;
  const editor = process.env["VISUAL"] || process.env["EDITOR"];
  if (!editor) return { message: `no $VISUAL or $EDITOR set; the finding is at ${where}`, spawned: false };
  let rel: string;
  try {
    rel = canonicalRepoPath(file, "finding path");
    const real = realpathSync(join(repoRoot, rel));
    const inside = relative(realpathSync(repoRoot), real);
    if (inside === ".." || inside.startsWith("../") || isAbsolute(inside)) throw new Error("resolves outside the repo");
  } catch (e) {
    const why = (e as NodeJS.ErrnoException).code === "ENOENT" ? "is not in the working tree" : "is outside the repo; not opened";
    return { message: `${where} ${why}`, spawned: false };
  }
  if (rel.startsWith("-")) return { message: `${where} starts with "-"; not opened`, spawned: false };
  try {
    const [cmd, ...args] = splitCommand(editor);
    if (!cmd) return { message: `$EDITOR is empty; the finding is at ${where}`, spawned: false };
    const vscode = /^(code|codium|cursor)(\.cmd)?$/.test(basename(cmd));
    const goto = vscode ? ["--goto", `${rel}:${line}`] : [`+${line}`, "--", rel];
    const r = spawnSync(cmd, [...args, ...goto], { stdio: "inherit", cwd: repoRoot });
    return r.error ? { message: `could not start ${cmd}: ${r.error.message}; the finding is at ${where}`, spawned: false } : { message: `back from ${basename(cmd)} (${where})`, spawned: true };
  } catch (e) {
    return { message: `${(e as Error).message}; the finding is at ${where}`, spawned: false };
  }
}

/**
 * `aicek ui`: the interactive session (src/tui/, loaded only here). The engine, preview and apply are handed
 * to it as callbacks, so the TUI imports neither. Exits with the verdict at quit (0/1), 130 when cancelled.
 */
async function runUi(p: Extract<ParsedCommand, { cmd: "ui" }>): Promise<ExitCode> {
  const tty = process.stdin.isTTY === true && process.stdout.isTTY === true;
  const hasRefs = p.target.mode !== "tree";
  // Refs given on the command line are resolved before anything is drawn. Without a terminal the error says
  // "did you mean origin/x?" (exit 2); with one the picker opens on the typed range and the user confirms the fix.
  let startProblem: { message: string; suggestion?: VerifyTarget } | undefined;
  if (hasRefs && tty) {
    startProblem = (await diagnoseTarget(await repoRootOf(process.cwd()), p.target)) ?? undefined;
  } else if (hasRefs) {
    const root = await repoRootOf(process.cwd());
    if (p.target.mode === "diff") {
      await resolveCommit(root, p.target.base);
      await resolveCommit(root, p.target.head);
    } else if (p.target.mode === "at") await resolveCommit(root, p.target.commit);
  }
  if (!tty) {
    diag("ui needs an interactive terminal (stdin and stdout must be TTYs); use `aicek verify` here", p.global);
    return EXIT.ERROR;
  }
  const repoRoot = await repoRootOf(process.cwd());
  const configPath = p.global.config;
  let current: VerifyTarget = p.target;   // the range on screen; the Rules panel mines for it
  /** Fixes edit the checked-out tree: when the range on screen ends elsewhere, say so instead of failing on a missing file. */
  const notCheckedOut = (): string | null => {
    const ref = current.mode === "diff" ? current.head : current.mode === "at" ? current.commit : null;
    if (ref === null) return null;
    const rev = (r: string): string => spawnSync("git", ["rev-parse", "--verify", "--quiet", "--end-of-options", `${r}^{commit}`], { cwd: repoRoot, encoding: "utf8" }).stdout.trim();
    return rev(ref) === rev("HEAD") ? null : `a fix edits the checked-out tree, which is not ${ref}: check that branch out first (git switch), then rerun`;
  };
  const colorEnv = { flag: undefined, isTTY: true, env: process.env, color: p.global.color };
  const { runInteractive } = await import("./tui/index.js");
  const outcomeOf = (report: Awaited<ReturnType<typeof verify>>["report"], sha: string, rel: string) => ({ report, reportSha: sha, reportPath: posix.join(rel, REPORT_JSON) });
  const res = await runInteractive({
    color: useColor(selectMode(colorEnv), colorEnv),
    version: TOOL_VERSION,
    target: p.target.mode === "diff" ? `${p.target.base}..${p.target.head}` : p.target.mode === "at" ? `at ${p.target.commit}` : "working tree",
    repoRoot,
    startTarget: p.target,
    pick: p.pick === true || startProblem !== undefined,
    ...(startProblem ? { startProblem } : {}),
    deps: {
      verify: async ({ signal, onProgress, target }) => {
        current = target ?? p.target;
        const r = await verify({ repoRoot, target: current, configPath, probe: p.probe, tests: p.tests, signal, onProgress });
        return outcomeOf(r.report, r.reportSha, r.outDirRel);
      },
      preview: (report, n) => {
        const off = notCheckedOut();
        if (off) return { method: "none", files: [], reason: off };
        try {
          return previewFix(repoRoot, configPath, report, n);
        } catch (e) {
          return { method: "none", files: [], reason: (e as Error).message };
        }
      },
      apply: async (n) => {
        const off = notCheckedOut();
        if (off) return { ok: false, message: off };
        try {
          const patched = await runPatch({ repoRoot, configPath, threshold: null, numbers: [n], maxIter: 1, agent: "none", dryRun: false, tests: p.tests, out: () => {}, onProgress: () => {} });
          const rel = outputDir(loadConfig(join(repoRoot, configPath)).config).replace(/\/+$/, "");
          const text = readFileSync(join(repoRoot, rel, REPORT_JSON), "utf8");
          return { ok: patched.view.entries.some((e) => e.action === "fixed"), message: patchSummary(patched.view), outcome: outcomeOf(JSON.parse(text), sha256Hex(text), rel) };
        } catch (e) {
          if (e instanceof ConfigError || e instanceof ToolError) return { ok: false, message: e.message.split("\n")[0] ?? "patch failed" };
          throw e;
        }
      },
      openEditor: (file, line) => openInEditor(repoRoot, file, line),
      rules: await uiRulesDeps({ repoRoot, configPath, target: () => (current.mode === "at" ? { mode: "at", commit: current.commit } : { mode: "tree" }), env: process.env }),
    },
  });
  if (res.error) diag(res.error.split("\n")[0] ?? "", p.global);
  if (res.printAfter) process.stdout.write(res.printAfter);
  return res.exitCode;
}

/**
 * The Rules panel's `aicek reconfig`: mine, accept, dismiss, draft, each followed by a fresh mining so the list is
 * current. Loaded lazily (reconfig/ pulls in the LLM client); the TUI only sees these callbacks.
 */
async function uiRulesDeps(o: { repoRoot: string; configPath: string; target: () => { mode: "tree" } | { mode: "at"; commit: string }; env: NodeJS.ProcessEnv }): Promise<RulesDeps> {
  const { reconfig, perunClient, rulesModel } = await import("./reconfig/index.js");
  const { progressScope } = await import("./util/progress.js");
  type Run = { onProgress: (p: { detail?: string; current?: number; total?: number }) => void };
  const base = { repoRoot: o.repoRoot, get target() { return o.target(); }, configPath: o.configPath };
  const mining = <T,>(run: Run, fn: () => Promise<T>): Promise<T> => {
    run.onProgress({ detail: "reading the working tree" });
    return progressScope((d) => run.onProgress(d), fn);
  };
  const mine = async (run: Run, extra: Partial<Parameters<typeof reconfig>[0]> = {}) => {
    const res = await mining(run, () => reconfig({ ...base, ...extra }));
    return { res, model: rulesModel(res.file, res.outDirRel) };
  };
  const canDraft = Boolean(o.env.LLM_API_KEY);
  return {
    canDraft,
    draftHint: "drafting is a network call and needs LLM_API_KEY (set it in .env, restart)",
    mine: async (run) => (await mine(run)).model,
    accept: async (id, run) => {
      const r = await mine(run, { accept: [id] });
      if (r.res.unknownIds.length > 0) return { ok: false, message: `unknown proposal ${id}; nothing accepted`, model: r.model };
      const again = await mine(run);
      return { ok: r.res.accepted.length > 0, message: `accepted ${r.res.accepted.join(", ")} into ${o.configPath}; GATE-001 will hold this change until a human approves it`, model: again.model };
    },
    dismiss: async (id, reason, run) => {
      const r = await mine(run, { dismiss: [id], reason });
      if (r.res.unknownDismissIds.length > 0) return { ok: false, message: `unknown id ${id}; nothing dismissed`, model: r.model };
      if (r.res.dismissedNow.length === 0) return { ok: false, message: `${id} is already dismissed; nothing changed`, model: r.model };
      const again = await mine(run);
      return { ok: true, message: `dismissed ${id} in ${o.configPath} (reconfig.dismissed); GATE-001 will hold this change until a human approves it`, model: again.model };
    },
    draft: async (prose, run) => {
      const r = await mine(run, { drafts: [prose], client: perunClient(o.env) });
      const rejected = r.res.rejectedDrafts[0];
      return { ok: rejected === undefined, message: rejected ? `draft rejected: ${rejected.reason}` : "draft added to the proposals (not in aicek.yml until you accept it)", model: r.model };
    },
  };
}

/** `aicek skills install`
/** `aicek skills install`: 0 when written or already in place, 1 when a conflict refused it, 2 on a bad argument. */
async function runSkillsInstall(p: Extract<ParsedCommand, { cmd: "skills-install" }>): Promise<ExitCode> {
  const { installSkills, parseAgents, renderInstall } = await import("./skills/index.js");
  const res = installSkills({ dir: p.dir, agents: parseAgents(p.agents), force: p.force });
  (res.ok ? process.stdout : process.stderr).write(renderInstall(res));
  return res.ok ? EXIT.PASS : EXIT.FAIL;
}

async function runSkillsList(): Promise<ExitCode> {
  const { listSkills, renderList } = await import("./skills/index.js");
  process.stdout.write(renderList(listSkills()));
  return EXIT.PASS;
}

/** Run the CLI; returns the exit code. */
export async function main(argv: readonly string[]): Promise<ExitCode> {
  let parsed: ParsedCommand;
  try {
    parsed = parseCli(argv);
  } catch (e) {
    const msg = e instanceof Error ? e.message.replace(/^error: /, "") : String(e);
    diag(msg, argvGlobal(argv));
    return EXIT.ERROR;
  }
  // Bare `aicek` in a terminal opens the session; piped, it prints the usage as before.
  if (parsed.cmd === "help" && argv.length === 0 && process.stdin.isTTY === true && process.stdout.isTTY === true) {
    parsed = { cmd: "ui", global: { config: "aicek.yml", json: false, color: undefined }, target: { mode: "tree" }, pick: true, probe: true, tests: true };
  }
  const g = "global" in parsed ? parsed.global : argvGlobal(argv);
  try {
    switch (parsed.cmd) {
      case "ui":
        return await runUi(parsed);
      case "help":
      case "version":
        process.stdout.write(parsed.output);
        return EXIT.PASS;
      case "verify":
        return await runVerify(parsed);
      case "config":
        return await runConfigCmd(parsed);
      case "probe":
        return await runProbeCmd(parsed);
      case "perturb":
        return await runPerturbCmd(parsed);
      case "reconfig":
        return await runReconfigCmd(parsed);
      case "patch":
        return await runPatchCmd(parsed);
      case "skills-install":
        return await runSkillsInstall(parsed);
      case "skills-list":
        return await runSkillsList();
      case "mcp": {
        const { runMcpServer } = await import("./mcp/server.js");   // lazy: the SDK loads only for `aicek mcp`
        await runMcpServer({ repo: parsed.repo, configPath: parsed.global.config });
        return EXIT.PASS;
      }
      default:
        diag(`${(parsed as { cmd: string }).cmd}: not implemented`, g);
        return EXIT.ERROR;
    }
  } catch (e) {
    if (e instanceof ConfigError || e instanceof ToolError) {
      diag(e.message.split("\n")[0] ?? "", g);
      return EXIT.ERROR;
    }
    diag(`internal error: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`, g, "danger", true);
    return EXIT.ERROR;
  }
}

const invokedDirectly = process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
if (invokedDirectly) {
  main(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}
