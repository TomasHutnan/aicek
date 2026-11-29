import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parseCli } from "../../src/cli.js";
import { listSkills } from "../../src/skills/index.js";

/** Keeps the skills from rotting: every `aicek ...` command line and flag they show must exist in the CLI's help. */
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", ".agents", "skills");
const COMMANDS = ["verify", "ui", "config", "probe", "perturb", "patch", "reconfig", "skills", "mcp"];

function help(...args: string[]): string {
  const p = parseCli([...args, "--help"]);
  if (p.cmd !== "help") throw new Error(`no help for ${args.join(" ")}`);
  return p.output;
}

/** Inline code spans and fenced block lines of a markdown file. */
function codeSegments(md: string): string[] {
  const out: string[] = [];
  let fenced = false;
  for (const line of md.split("\n")) {
    if (line.startsWith("```")) { fenced = !fenced; continue; }
    if (fenced) out.push(line.replace(/^\$ /, ""));
    else for (const m of line.matchAll(/`([^`]+)`/g)) out.push(m[1]!);
  }
  return out;
}

const files = listSkills(root).flatMap((s) => s.files.filter((f) => f.endsWith(".md")).map((f) => ({ name: `${s.name}/${f}`, text: readFileSync(join(root, s.name, f), "utf8") })));
const globalHelp = parseCli(["--help"]).cmd === "help" ? (parseCli(["--help"]) as { output: string }).output : "";

describe("skills mention only real commands and flags", () => {
  for (const f of files) {
    it(f.name, () => {
      let seen = 0;
      for (const seg of codeSegments(f.text)) {
        // an `aicek` command: start of the segment or after a pipe/&&/;, not a path like `.aicek/report.json`
        for (const m of seg.matchAll(/(?:^|[|;&(]\s*|\s)aicek\s+((?:--?[\w-]+(?:\s+(?!verify|ui|config|probe|perturb|patch|reconfig|skills\b)[^\s-][^\s]*)?\s+)*)(verify|ui|config|probe|perturb|patch|reconfig|skills|[a-z-]+)\b([^|;&\n]*)/g)) {
          const cmd = m[2]!;
          if (!COMMANDS.includes(cmd)) {
            // prose such as `aicek.yml` never matches (no space); anything else after "aicek " must be a command
            if (/^(then|is|runs|does|reports|to|and|or|can|must|never|will|reads)$/.test(cmd)) continue;
            throw new Error(`${f.name}: unknown aicek command "${cmd}" in: ${seg}`);
          }
          seen++;
          let rest = m[3]!;
          let h = help(cmd);
          if (cmd === "skills") {
            const sub = /^\s+(install|list)\b/.exec(rest)?.[1];
            if (sub) h = help("skills", sub);
            if (sub) rest = rest.replace(/^\s+\w+/, "");
          }
          const flags = [...(m[1] + rest).matchAll(/(?:^|\s)(--[a-z][\w-]*|-[A-Za-z])(?=[\s=\d]|$)/g)].map((x) => x[1]!);
          for (const flag of flags) {
            const ok = h.includes(flag) || globalHelp.includes(flag) || (flag === "--no-probe" && h.includes("--no-probe"));
            expect(ok, `${f.name}: flag ${flag} is not in \`aicek ${cmd} --help\` (segment: ${seg})`).toBe(true);
          }
        }
      }
      if (f.name.endsWith("SKILL.md")) expect(seen).toBeGreaterThan(0);
    });
  }

  it("every SKILL.md has name and description frontmatter matching its folder, and stays under 150 lines", () => {
    for (const s of listSkills(root)) {
      const text = readFileSync(join(root, s.name, "SKILL.md"), "utf8");
      expect(text).toMatch(new RegExp(`^---\\nname: ${s.name}\\ndescription: .{40,}\\n---\\n`));
      expect(text.split("\n").length).toBeLessThan(150);
    }
    expect(readdirSync(root).filter((n) => n.startsWith("aicek-")).length).toBe(3);
  });
});
