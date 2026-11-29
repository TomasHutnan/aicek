/** The Rules panel (aicek reconfig inside the TUI) with fake deps. */
import { render } from "ink-testing-library";
import { describe, expect, it, vi } from "vitest";
import { App } from "../../src/tui/app.js";
import type { Outcome, RulesDeps, RulesModel, UiDeps } from "../../src/tui/types.js";
import { loadGolden } from "../golden/compare.js";

const tick = (ms = 40): Promise<void> => new Promise((r) => setTimeout(r, ms));
const KEY = { down: "\x1b[B", enter: "\r", esc: "\x1b", backspace: "\x7f" };
const out = (): Outcome => ({ report: loadGolden(new URL("../golden/patch-b.report.json", import.meta.url)), reportSha: "0".repeat(64), reportPath: ".aicek/report.json" });

const MODEL: RulesModel = {
  outDir: ".aicek/reconfig",
  items: [
    { id: "policy:canDispatch", kind: "proposal", confidence: 0.75, basis: "3/4", summary: "canDispatch decides dispatch; 3 of 4 handlers delegate", evidence: [{ loc: "src/portal.ts:9", note: "delegates" }, { loc: "src/api.ts:5" }], yaml: "canDispatch:\n  policy_file: src/policy.ts\n" },
    { id: "convention:naming-x", kind: "proposal", confidence: 1, basis: "5/5", summary: "handlers end in Handler", evidence: [] },
    { id: "near-miss:abc123def456", kind: "near-miss", summary: "src/a.ts, src/b.ts: 2 equivalent conditions", evidence: [] },
    { id: "policy:old", kind: "dismissed", summary: "dismissed", reason: "we like the copy", evidence: [] },
    { id: "policy:gone", kind: "stale", summary: "dismissed, no longer found: remove it from aicek.yml", reason: "r", evidence: [] },
  ],
};

function setup(over: Partial<RulesDeps> = {}) {
  const rules = {
    canDraft: false,
    draftHint: "drafting needs LLM_API_KEY in the environment",
    mine: vi.fn(async (run) => { run.onProgress({ detail: "head src/a.ts", current: 3, total: 9 }); await tick(300); return MODEL; }),
    accept: vi.fn(async () => ({ ok: true, message: "accepted policy:canDispatch into aicek.yml; GATE-001 will hold this change until a human approves it", model: { ...MODEL, items: MODEL.items.slice(1) } })),
    dismiss: vi.fn(async () => ({ ok: true, message: "dismissed near-miss:abc123def456", model: MODEL })),
    draft: vi.fn(async () => ({ ok: true, message: "draft added", model: MODEL })),
    ...over,
  } satisfies RulesDeps;
  const deps: UiDeps = { verify: async () => out(), preview: () => ({ method: "none", files: [] }), apply: async () => ({ ok: true, message: "" }), openEditor: () => ({ message: "", spawned: false }), rules };
  const t = render(<App opts={{ deps, color: false, target: "x", size: { columns: 100, rows: 40 } }} onDone={() => undefined} />);
  return { t, rules };
}
const mined = async () => {
  const s = setup();
  await tick();
  s.t.stdin.write("5");
  await tick();
  s.t.stdin.write(KEY.enter);   // mine
  await tick(450);
  return s;
};

describe("Rules panel", () => {
  it("is a fifth tab; Enter mines with progress, then lists proposals, near-misses and dismissed", async () => {
    const s = setup();
    await tick();
    expect(s.t.lastFrame()).toContain("Rules");
    s.t.stdin.write("5");
    await tick();
    expect(s.t.lastFrame()).toContain("mine proposals");
    s.t.stdin.write(KEY.enter);
    await tick(130);
    expect(s.t.lastFrame()).toMatch(/mining +━+─* 3\/9 head src\/a\.ts/);
    await tick(300);
    const f = s.t.lastFrame()!;
    expect(f).toContain("[Rules 2]");
    expect(f).toMatch(/› policy:canDispatch +75% +3\/4/);
    expect(f).toContain("convention:naming-x");
    expect(f).toContain("Near-misses");
    expect(f).toContain("near-miss:abc123def456");
    expect(f).toContain("Dismissed");
    expect(f).toContain("Stale dismissals");
    expect(s.rules.mine).toHaveBeenCalledTimes(1);
    s.t.unmount();
  });

  it("R from another tab switches to Rules and mines", async () => {
    const s = setup();
    await tick();
    s.t.stdin.write("R");
    await tick(500);
    expect(s.t.lastFrame()).toContain("policy:canDispatch");
    s.t.unmount();
  });

  it("Enter expands the evidence and the config entry of the selected item", async () => {
    const s = await mined();
    expect(s.t.lastFrame()).not.toContain("src/portal.ts:9");
    s.t.stdin.write(KEY.enter);
    await tick();
    const f = s.t.lastFrame()!;
    expect(f).toContain("src/portal.ts:9  delegates");
    expect(f).toContain("src/api.ts:5");
    expect(f).toContain("policy_file: src/policy.ts");
    s.t.stdin.write(KEY.enter);
    await tick();
    expect(s.t.lastFrame()).not.toContain("src/portal.ts:9");
    s.t.unmount();
  });

  it("a asks y/n first; n and Esc change nothing; y accepts, says GATE-001 holds it and shows the refreshed list", async () => {
    const s = await mined();
    s.t.stdin.write("a");
    await tick();
    expect(s.t.lastFrame()).toContain("Accept policy:canDispatch into aicek.yml? y/n");
    expect(s.t.lastFrame()).toContain("GATE-001");
    s.t.stdin.write("n");
    await tick();
    s.t.stdin.write("a");
    await tick();
    s.t.stdin.write(KEY.esc);
    await tick();
    expect(s.rules.accept).not.toHaveBeenCalled();
    s.t.stdin.write("a");
    await tick();
    s.t.stdin.write("y");
    await tick(80);
    expect(s.rules.accept).toHaveBeenCalledExactlyOnceWith("policy:canDispatch", expect.anything());
    const f = s.t.lastFrame()!;
    expect(f).toContain("GATE-001 will hold this change until a human approves it");
    expect(f).toContain("[Rules 1]");
    s.t.unmount();
  });

  it("a on a near-miss or dismissed entry explains instead of asking", async () => {
    const s = await mined();
    for (let i = 0; i < 2; i++) s.t.stdin.write(KEY.down);
    await tick();
    s.t.stdin.write("a");
    await tick();
    expect(s.t.lastFrame()).toContain("a near-miss is not a proposal");
    expect(s.rules.accept).not.toHaveBeenCalled();
    s.t.unmount();
  });

  it("d needs a reason: empty Enter warns, Esc cancels, typed reason dismisses", async () => {
    const s = await mined();
    s.t.stdin.write("d");
    await tick();
    expect(s.t.lastFrame()).toContain("Dismiss policy:canDispatch, reason:");
    s.t.stdin.write(KEY.enter);
    await tick();
    expect(s.t.lastFrame()).toContain("a reason is required");
    expect(s.rules.dismiss).not.toHaveBeenCalled();
    s.t.stdin.write(KEY.esc);
    await tick();
    expect(s.t.lastFrame()).not.toContain("Dismiss policy");
    expect(s.rules.dismiss).not.toHaveBeenCalled();

    s.t.stdin.write("d");
    await tick();
    s.t.stdin.write("keep the copyx");
    await tick();
    s.t.stdin.write(KEY.backspace);
    await tick();
    expect(s.t.lastFrame()).toContain("reason: keep the copy▏");
    s.t.stdin.write(KEY.enter);
    await tick(80);
    expect(s.rules.dismiss).toHaveBeenCalledExactlyOnceWith("policy:canDispatch", "keep the copy", expect.anything());
    s.t.unmount();
  });

  it("d on an already dismissed entry says so", async () => {
    const s = await mined();
    for (let i = 0; i < 3; i++) s.t.stdin.write(KEY.down);
    await tick();
    s.t.stdin.write("d");
    await tick();
    expect(s.t.lastFrame()).toContain("policy:old is already dismissed");
    s.t.unmount();
  });

  it("D without the LLM key shows the hint and opens no input; with the key it asks for the prose and drafts", async () => {
    const s = await mined();
    s.t.stdin.write("D");
    await tick();
    expect(s.t.lastFrame()).toContain("drafting needs LLM_API_KEY");
    expect(s.t.lastFrame()).not.toContain("Draft a rule");
    s.t.unmount();

    const k = setup({ canDraft: true });
    await tick();
    k.t.stdin.write("5");
    await tick();
    k.t.stdin.write(KEY.enter);
    await tick(450);
    k.t.stdin.write("D");
    await tick();
    expect(k.t.lastFrame()).toContain("Draft a rule (LLM, network)");
    k.t.stdin.write("handlers must call canDispatch");
    await tick();
    k.t.stdin.write(KEY.enter);
    await tick(80);
    expect(k.rules.draft).toHaveBeenCalledExactlyOnceWith("handlers must call canDispatch", expect.anything());
    k.t.unmount();
  });

  it("the panel says so when the session has no reconfig, and a failing mine shows the error", async () => {
    const s = setup({ mine: async () => { throw new Error("config file not found"); } });
    await tick();
    s.t.stdin.write("R");
    await tick(100);
    expect(s.t.lastFrame()).toContain("config file not found");
    s.t.unmount();
  });
});
