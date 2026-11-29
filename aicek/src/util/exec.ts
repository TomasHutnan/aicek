import { AsyncLocalStorage } from "node:async_hooks";
import { basename, delimiter, join, resolve } from "node:path";
import { execa } from "execa";
import { CancelledError, ConfigError, ToolError } from "../errors.js";

/** The fixed environment every child process gets (determinism.md#mechanisms). */
export const FIXED_ENV: Readonly<Record<string, string>> = {
  LC_ALL: "C",
  LANG: "C",
  TZ: "UTC",
  NO_COLOR: "1",
  FORCE_COLOR: "0",
  CI: "1",
};

/**
 * The AbortSignal of the verify run in progress, if any (interactive mode). Every child process started inside
 * `cancelScope` is killed when it aborts, without threading a signal through each stage. It only ever stops work;
 * it never changes what a finished run returns.
 */
const cancelStore = new AsyncLocalStorage<AbortSignal>();

/** Run `fn` so that every `run()` call inside it (however deep, however async) honours `signal`. */
export function cancelScope<T>(signal: AbortSignal | undefined, fn: () => T): T {
  return signal ? cancelStore.run(signal, fn) : fn();
}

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

/** True for npx-like launchers given by name or path, on any platform ("/usr/bin/npx", "npx.cmd"). */
export function isForbiddenCommand(command: string): boolean {
  const base = basename(command.replaceAll("\\", "/")).toLowerCase().replace(/\.(cmd|exe|bat|ps1)$/, "");
  return FORBIDDEN.has(base);
}

/**
 * Run a child process with the fixed environment. `node_modules/.bin` of cwd (and of `binRoots`)
 * is prepended to PATH, so tools resolve locally. Never runs npx. Does not throw on non-zero exit.
 */
export async function run(command: string, args: readonly string[], opts: RunOptions): Promise<RunResult> {
  if (isForbiddenCommand(command)) throw new ToolError(`refusing to run ${command}: verify must not fetch packages`);
  const bins = [opts.cwd, ...(opts.binRoots ?? [])].map((r) => join(resolve(r), "node_modules", ".bin"));
  const path = [...bins, process.env.PATH ?? ""].join(delimiter);
  const signal = cancelStore.getStore();
  if (signal?.aborted) throw new CancelledError();
  try {
    const r = await execa(command, [...args], {
      cwd: opts.cwd,
      env: { ...FIXED_ENV, ...opts.env, PATH: path },
      extendEnv: true,
      reject: false,
      stripFinalNewline: false,
      ...(opts.input !== undefined ? { input: opts.input } : {}),
      ...(opts.timeoutMs !== undefined ? { timeout: opts.timeoutMs } : {}),
      ...(signal ? { cancelSignal: signal, forceKillAfterDelay: 2000 } : {}),
    });
    if (signal?.aborted) throw new CancelledError();
    if (r.failed && r.exitCode === undefined) {
      if (r.timedOut) throw new ToolError(`${command} timed out after ${(opts.timeoutMs ?? 0) / 1000} s`, { timedOut: true });
      throw new ToolError(`${command} failed to start: ${r.shortMessage}`);
    }
    return { exitCode: r.exitCode ?? 1, stdout: String(r.stdout), stderr: String(r.stderr) };
  } catch (e) {
    if (e instanceof ToolError || e instanceof CancelledError) throw e;
    if (signal?.aborted) throw new CancelledError();
    throw new ToolError(`${command} failed to start: ${(e as Error).message}`);
  }
}

/**
 * Shell-free POSIX-style split of a configured command string into argv. Never executes a shell.
 * Adjacent quoted and unquoted segments join into one word (`--flag="a b"` → `--flag=a b`).
 * Single quotes are literal; inside double quotes and unquoted text, `\` escapes the next character.
 * An unterminated quote is a ConfigError.
 */
export function splitCommand(cmd: string): string[] {
  const out: string[] = [];
  let word = "";
  let inWord = false;
  let quote: "'" | '"' | null = null;
  for (let i = 0; i < cmd.length; i++) {
    const c = cmd[i]!;
    if (quote === "'") {
      if (c === "'") quote = null;
      else word += c;
    } else if (quote === '"') {
      if (c === '"') quote = null;
      else if (c === "\\" && i + 1 < cmd.length && '"\\$`'.includes(cmd[i + 1]!)) word += cmd[++i];
      else word += c;
    } else if (c === "'" || c === '"') {
      quote = c;
      inWord = true;
    } else if (c === "\\" && i + 1 < cmd.length) {
      word += cmd[++i];
      inWord = true;
    } else if (/\s/.test(c)) {
      if (inWord) out.push(word);
      word = "";
      inWord = false;
    } else {
      word += c;
      inWord = true;
    }
  }
  if (quote) throw new ConfigError(`unterminated ${quote} quote in command: ${cmd}`);
  if (inWord) out.push(word);
  return out;
}
