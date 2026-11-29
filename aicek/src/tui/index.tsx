/**
 * Entry of the interactive mode. Loaded only through `await import("./tui/index.js")` from cli.ts, so verify,
 * patch and CI never load React or Ink (dependency-cruiser: verify-path-no-tui, tui-lazy-import-only).
 */
import { render } from "ink";
import { App } from "./app.js";
import type { UiOptions, UiResult } from "./types.js";

export type { UiDeps, UiOptions, UiResult, Outcome, Preview, Progress } from "./types.js";

/** Runs the session until the user quits or cancels; the caller prints `printAfter` and exits with `exitCode`. */
export async function runInteractive(opts: UiOptions): Promise<UiResult> {
  let result: UiResult = { exitCode: 130, printAfter: "" };
  const instance = render(<App opts={opts} onDone={(r) => void (result = r)} />, {
    exitOnCtrlC: false,
    patchConsole: false,
    ...(opts.stdin ? { stdin: opts.stdin } : {}),
    ...(opts.stdout ? { stdout: opts.stdout } : {}),
  });
  await instance.waitUntilExit();
  return result;
}
