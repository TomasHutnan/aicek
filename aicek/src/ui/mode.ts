/** Terminal mode selection (cli.md#terminal-output). Pure: callers pass env and TTY facts. */
export type TerminalMode = "pretty" | "plain";

export interface ModeInput {
  flag?: TerminalMode | undefined;     // --pretty / --plain
  isTTY: boolean;
  env: Record<string, string | undefined>;
  color?: boolean | undefined;          // false with --no-color
}

const noColorEnv = (env: ModeInput["env"]): boolean => env["NO_COLOR"] !== undefined && env["NO_COLOR"] !== "";

/** Pretty iff stdout is a TTY, NO_COLOR is unset, TERM is not dumb and --no-color is absent; flags override. */
export function selectMode(i: ModeInput): TerminalMode {
  if (i.flag) return i.flag;
  if (!i.isTTY || noColorEnv(i.env) || i.env["TERM"] === "dumb" || i.color === false) return "plain";
  return "pretty";
}

/** Colour is only ever on in pretty mode, and never against NO_COLOR, TERM=dumb or --no-color. */
export function useColor(mode: TerminalMode, i: ModeInput): boolean {
  return mode === "pretty" && !noColorEnv(i.env) && i.env["TERM"] !== "dumb" && i.color !== false;
}

/** Pretty wrapping width: min(columns || 100, 100), at least 40. */
export function terminalWidth(columns: number | undefined): number {
  const c = columns !== undefined && Number.isFinite(columns) && columns > 0 ? Math.floor(columns) : 100;
  return Math.max(40, Math.min(c, 100));
}
