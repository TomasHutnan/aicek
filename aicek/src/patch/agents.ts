/**
 * The real agent runners (the only place an LLM is reached, and only from `patch`).
 * Keys come from the environment (LLM_API_KEY via `set -a; . ./.env`); nothing here reads or prints them.
 */
import { execa } from "execa";
import type { AgentOutcome, AgentRunner } from "./types.js";

const AGENT_TIMEOUT_MS = 15 * 60_000;

export const OPENCODE_MODEL = "perun/gpt-oss-120b";   // `perun/` prefix is for opencode only

export function agentCommand(agent: "claude" | "opencode", prompt: string): { command: string; args: string[] } {
  if (agent === "claude") {
    // acceptEdits: file edits are auto-approved, anything else (shell, network) is denied in headless mode.
    return { command: "claude", args: ["-p", prompt, "--permission-mode", "acceptEdits"] };
  }
  return { command: "opencode", args: ["run", "--model", OPENCODE_MODEL, prompt] };
}

export const defaultRunner: AgentRunner = async (agent, task, repoRoot): Promise<AgentOutcome> => {
  const { command, args } = agentCommand(agent, task.prompt);
  const r = await execa(command, args, { cwd: repoRoot, reject: false, timeout: AGENT_TIMEOUT_MS, stdin: "ignore", extendEnv: true });
  if (r.failed) return { ok: false, detail: r.timedOut ? "agent timed out" : (r.shortMessage ?? "agent failed").split("\n")[0] ?? "agent failed" };
  return { ok: true };
};
