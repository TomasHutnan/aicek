/** Terminal output of a Report: view model → pretty or plain renderer (cli.md#terminal-output). */
import type { Report } from "../types.js";
import { renderPlain } from "./render-plain.js";
import { renderPretty } from "./render-pretty.js";
import type { TerminalMode } from "./mode.js";
import { buildViewModel, type ViewOptions } from "./view-model.js";

export { selectMode, terminalWidth, useColor, type ModeInput, type TerminalMode } from "./mode.js";
export { buildViewModel, type VerifyViewModel, type ViewOptions } from "./view-model.js";
export { asciify } from "./glyphs.js";

export interface TerminalOptions extends ViewOptions {
  mode: TerminalMode;
  color: boolean;               // honoured in pretty mode only
  width: number;                // pretty wrapping width; plain never wraps
}

export const DEFAULT_TERMINAL_OPTIONS: TerminalOptions = { mode: "plain", color: false, width: 100, evidence: true, fix: true, notChecked: true };

/** The full terminal output, ending with a newline. Same report + same options → same bytes. */
export function renderTerminal(report: Report, opts: Partial<TerminalOptions> = {}): string {
  const o: TerminalOptions = { ...DEFAULT_TERMINAL_OPTIONS, ...opts };
  const vm = buildViewModel(report, o);
  return o.mode === "pretty" ? renderPretty(vm, { width: o.width, color: o.color }) : renderPlain(vm);
}
