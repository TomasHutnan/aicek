import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { render } from "ink-testing-library";
import { afterEach, describe, expect, it } from "vitest";
import { openInEditor } from "../../src/cli.js";
import { App } from "../../src/tui/app.js";
import { previewBody } from "../../src/tui/screens.js";
import type { Outcome, Preview, UiDeps } from "../../src/tui/types.js";
import { loadGolden } from "../golden/compare.js";

const tick = (ms = 40): Promise<void> => new Promise((r) => setTimeout(r, ms));
const ESC = "\x1b[31mRED\x1b[0m";

describe("openInEditor", () => {
  const dirs: string[] = [];
  const saved = { ...process.env };
  afterEach(() => {
    process.env = { ...saved };
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  function setup(): { repo: string; log: string } {
    const top = mkdtempSync(join(tmpdir(), "aicek-ed-"));
    dirs.push(top);
    const repo = join(top, "repo");
    mkdirSync(join(repo, "src"), { recursive: true });
    writeFileSync(join(repo, "src/a.ts"), "x\n");
    writeFileSync(join(repo, "-opt.ts"), "x\n");
    writeFileSync(join(top, "secret.ts"), "s\n");
    symlinkSync(join(top, "secret.ts"), join(repo, "src/link.ts"));
    const log = join(top, "args.txt");
    const ed = join(top, "ed.sh");
    writeFileSync(ed, `#!/bin/sh\nprintf '%s\\n' "$@" > ${log}\n`);
    chmodSync(ed, 0o755);
    process.env["VISUAL"] = ed;
    return { repo, log };
  }

  it("opens a file inside the repo with -- before the path", () => {
    const { repo, log } = setup();
    expect(openInEditor(repo, "src/a.ts", 3).spawned).toBe(true);
    expect(readFileSync(log, "utf8")).toBe("+3\n--\nsrc/a.ts\n");
  });

  it("refuses ../ and symlinks that leave the repo, and absolute paths", () => {
    const { repo, log } = setup();
    for (const f of ["../secret.ts", "src/link.ts", "/etc/passwd"]) {
      const r = openInEditor(repo, f, 1);
      expect(r.spawned).toBe(false);
      expect(r.message).toMatch(/outside the repo/);
    }
    expect(() => readFileSync(log)).toThrow();
  });

  it("refuses a path that looks like an option", () => {
    const { repo, log } = setup();
    const r = openInEditor(repo, "-opt.ts", 1);
    expect(r).toMatchObject({ spawned: false });
    expect(r.message).toMatch(/starts with "-"/);
    expect(() => readFileSync(log)).toThrow();
  });
});

describe("repo text is sanitised before it reaches the screen", () => {
  it("previewBody neutralises escape sequences in file, reason, rule and diff lines", () => {
    const p: Preview = { method: "edits", files: [{ file: `a${ESC}.ts`, diff: [{ kind: "add", text: `x${ESC}` }, { kind: "ctx", text: "\x07bell" }] }] };
    const none: Preview = { method: "none", files: [], reason: `why${ESC}` };
    for (const body of [previewBody(1, `R${ESC}`, p, 80), previewBody(1, "R", none, 80)]) {
      const text = body.lines.flat().map((s) => s.text).join("\n");
      expect(text).not.toContain("\x1b");
      expect(text).not.toContain("\x07");
    }
    expect(previewBody(1, "R", p, 80).lines.flat().map((s) => s.text).join("\n")).toContain("\\x1b[31mRED");
  });

  it("status messages, error text and stage details are sanitised in the app", async () => {
    const report = loadGolden(new URL("../golden/patch-b.report.json", import.meta.url));
    const out: Outcome = { report, reportSha: "0".repeat(64), reportPath: ".aicek/report.json" };
    const deps: UiDeps = {
      verify: async ({ onProgress }) => { onProgress({ stage: "rules", status: "start", detail: `D${ESC}` }); await tick(200); return out; },
      preview: () => ({ method: "none", files: [] }),
      apply: async () => ({ ok: false, message: `fail${ESC}` }),
      openEditor: () => ({ message: `ed${ESC}`, spawned: false }),
    };
    const t = render(<App opts={{ deps, color: false, target: "x", size: { columns: 100, rows: 40 } }} onDone={() => undefined} />);
    await tick(90);   // events reach the screen through the 50 ms throttle
    expect(t.lastFrame()).not.toContain("\x1b");
    expect(t.lastFrame()).toContain("D\\x1b[31mRED");
    await tick(250);
    t.stdin.write("o");
    await tick();
    expect(t.lastFrame()).toContain("ed\\x1b[31mRED");
    expect(t.lastFrame()).not.toContain("\x1b");
    t.unmount();
  });
});
