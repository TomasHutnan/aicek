import { describe, expect, it } from "vitest";
import { progressScope, reportDetail, withDetailPrefix } from "../../src/util/progress.js";
import { rulesBody } from "../../src/tui/screens.js";

describe("progressScope", () => {
  it("an unhooked run nested in a hooked one does not report to the outer sink", () => {
    const seen: string[] = [];
    progressScope((d) => void seen.push(d.detail ?? ""), () => {
      reportDetail({ detail: "outer" });
      progressScope(undefined, () => reportDetail({ detail: "inner" }));
      withDetailPrefix("p", () => reportDetail({ detail: "x" }));
    });
    expect(seen).toEqual(["outer", "p x"]);
  });
});

describe("rules panel text from the repo is sanitised", () => {
  it("label and basis carry no control characters", () => {
    const lines = (st: Parameters<typeof rulesBody>[0], sel = 0) => rulesBody(st, sel, new Set(), 100, "⠋", false).lines.flat().map((s) => s.text).join("\n");
    const mining = lines({ model: null, mining: true, label: "dismissing policy:\x1b[31mX", progress: null });
    expect(mining).not.toContain("\x1b");
    expect(mining).toContain("\\x1b[31mX");
    const list = lines({ model: { outDir: ".aicek/reconfig", items: [{ id: "policy:a", kind: "proposal", basis: "3/4\x1b[2J", summary: "s", evidence: [] }] }, mining: false, label: "", progress: null });
    expect(list).not.toContain("\x1b");
    expect(list).toContain("3/4\\x1b[2J");
  });
});
