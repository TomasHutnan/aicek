/** output.terminal.* + CLI flags + environment → the option values a terminal renderer takes. */
import type { AicekConfig } from "./schema.js";

export interface ResolvedTerminal {
  color: boolean;
  evidence: boolean;
  fix: boolean;
  notChecked: boolean;
}

/** A CLI flag beats `output.terminal.color`; `auto` = TTY and NO_COLOR unset or empty. */
export function resolveColor(opts: { flag?: boolean | undefined; config: "auto" | "always" | "never"; env?: Record<string, string | undefined>; isTTY?: boolean }): boolean {
  if (opts.flag !== undefined) return opts.flag;
  if (opts.config === "always") return true;
  if (opts.config === "never") return false;
  const noColor = opts.env?.["NO_COLOR"];
  if (noColor !== undefined && noColor !== "") return false;
  return opts.isTTY === true;
}

export function resolveTerminal(config: AicekConfig, env: { flag?: boolean | undefined; env?: Record<string, string | undefined>; isTTY?: boolean }): ResolvedTerminal {
  const t = config.output.terminal;
  return { color: resolveColor({ ...env, config: t.color }), evidence: t.evidence, fix: t.fix, notChecked: t.not_checked };
}
