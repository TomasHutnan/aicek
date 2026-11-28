import { delimiter, join, resolve } from "node:path";
import { execa } from "execa";
import { ToolError } from "../errors.js";

/** The fixed environment every child process gets (determinism.md#mechanisms). */
export const FIXED_ENV: Readonly<Record<string, string>> = {
  LC_ALL: "C",
  LANG: "C",
  TZ: "UTC",
  NO_COLOR: "1",
  FORCE_COLOR: "0",
  CI: "1",
};

export interface RunOptions {
  cwd: string;
  /** Extra directories whose node_modules/.bin go first on PATH, after cwd's own. */
  binRoots?: string[];
  env?: Record<string, string>;
  input?: string;
  timeoutMs?: number;
}

export interface RunResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

const FORBIDDEN = new Set(["npx", "pnpx", "bunx"]);

/**
 * Run a child process with the fixed environment. `node_modules/.bin` of cwd (and of `binRoots`)
 * is prepended to PATH, so tools resolve locally. Never runs npx. Does not throw on non-zero exit.
 */
export async function run(command: string, args: readonly string[], opts: RunOptions): Promise<RunResult> {
  if (FORBIDDEN.has(command)) throw new ToolError(`refusing to run ${command}: verify must not fetch packages`);
  const bins = [opts.cwd, ...(opts.binRoots ?? [])].map((r) => join(resolve(r), "node_modules", ".bin"));
  const path = [...bins, process.env.PATH ?? ""].join(delimiter);
  try {
    const r = await execa(command, [...args], {
      cwd: opts.cwd,
      env: { ...FIXED_ENV, ...opts.env, PATH: path },
      extendEnv: true,
      reject: false,
      stripFinalNewline: false,
      ...(opts.input !== undefined ? { input: opts.input } : {}),
      ...(opts.timeoutMs !== undefined ? { timeout: opts.timeoutMs } : {}),
    });
    if (r.failed && r.exitCode === undefined) {
      throw new ToolError(`${command} failed to start: ${r.shortMessage}`);
    }
    return { exitCode: r.exitCode ?? 1, stdout: String(r.stdout), stderr: String(r.stderr) };
  } catch (e) {
    if (e instanceof ToolError) throw e;
    throw new ToolError(`${command} failed to start: ${(e as Error).message}`);
  }
}

/** Shell-free split of a configured command string ("vitest run --coverage") into argv. Quotes "…" and '…' supported. */
export function splitCommand(cmd: string): string[] {
  const out: string[] = [];
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
  for (let m = re.exec(cmd); m; m = re.exec(cmd)) out.push(m[1] ?? m[2] ?? m[3] ?? "");
  return out;
}
