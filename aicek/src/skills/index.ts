/**
 * `aicek skills`: ship the agent skills with the tool. Never on the verify path (dependency-cruiser rule
 * `skills-cli-only`): it copies files and makes symlinks, nothing else.
 *
 * Source of truth is `.agents/skills/aicek-*` in the aicek repo; `scripts/bundle-skills.mjs` copies them to
 * `dist/bundled-skills` at build time. Output is deterministic: sorted names, sorted files, no clock.
 */
import { existsSync, lstatSync, mkdirSync, realpathSync, readdirSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join, posix, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { ConfigError } from "../errors.js";

export const SKILL_PREFIX = "aicek-";

/** Agents that get a symlink folder. Codex reads `.agents/skills` itself, so it needs none (see cli.md#skills). */
export const AGENT_LINK_DIRS = { claude: ".claude/skills", opencode: ".opencode/skills" } as const;
export const AGENTS = ["claude", "codex", "opencode"] as const;
export type SkillAgent = (typeof AGENTS)[number];

export interface Skill {
  name: string;
  description: string;
  /** Repo-relative-to-skill file paths (posix), sorted. */
  files: string[];
}

/** `dist/bundled-skills` when built, else the repo checkout's `.agents/skills` (running from src with tsx). */
export function bundledSkillsRoot(): string {
  const here = dirname(fileURLToPath(import.meta.url));          // <pkg>/{src|dist}/skills
  const bundled = join(here, "..", "..", "dist", "bundled-skills");
  if (existsSync(bundled)) return bundled;
  const checkout = join(here, "..", "..", "..", ".agents", "skills");
  if (existsSync(checkout)) return checkout;
  throw new ConfigError("the bundled skills are missing (run `npm run build` in aicek/)");
}

function walk(dir: string, base = dir): string[] {
  const out: string[] = [];
  for (const e of readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...walk(p, base));
    else if (e.isFile()) out.push(relative(base, p).split("\\").join("/"));
  }
  return out.sort();
}

function descriptionOf(skillMd: string): string {
  const fm = /^---\n([\s\S]*?)\n---/.exec(skillMd);
  const m = fm ? /^description:\s*(.+)$/m.exec(fm[1]!) : null;
  return m ? m[1]!.trim().replace(/^["']|["']$/g, "") : "";
}

export function listSkills(root = bundledSkillsRoot()): Skill[] {
  return readdirSync(root, { withFileTypes: true })
    .filter((e) => e.isDirectory() && e.name.startsWith(SKILL_PREFIX))
    .map((e) => e.name)
    .sort()
    .map((name) => {
      const dir = join(root, name);
      const files = walk(dir);
      if (!files.includes("SKILL.md")) throw new ConfigError(`bundled skill ${name} has no SKILL.md`);
      return { name, description: descriptionOf(readFileSync(join(dir, "SKILL.md"), "utf8")), files };
    });
}

export type Action = "wrote" | "replaced" | "same" | "linked" | "conflict" | "note";
export interface Step { action: Action; path: string; detail?: string }

export interface InstallOptions {
  dir: string;
  agents: SkillAgent[];
  force: boolean;
  /** Where the skills come from; default the bundled copy. */
  root?: string;
}

export interface InstallResult { steps: Step[]; ok: boolean }

/** Parse `claude,codex` into a sorted unique list; unknown names are a usage error. */
export function parseAgents(v: string): SkillAgent[] {
  const items = v.split(",").map((s) => s.trim()).filter((s) => s !== "");
  if (items.length === 0) throw new ConfigError("--agents needs at least one of " + AGENTS.join(", "));
  for (const a of items) if (!(AGENTS as readonly string[]).includes(a)) throw new ConfigError(`unknown agent ${a} (expected ${AGENTS.join(", ")})`);
  return [...new Set(items)].sort() as SkillAgent[];
}

function lstatOrNull(p: string) {
  try { return lstatSync(p); } catch { return null; }
}

/**
 * Walks every directory between `root` and the parent of `rel` with lstat. An existing component that is a
 * symlink or not a directory is a problem (never overridden by --force): mkdir/write would follow it out of the repo.
 */
function badParent(root: string, rel: string): string | null {
  const parts = rel.split("/").slice(0, -1);
  let cur = root;
  let realRoot: string;
  try { realRoot = realpathSync(root); } catch { return `cannot resolve ${root}`; }
  for (const part of parts) {
    cur = join(cur, part);
    const st = lstatOrNull(cur);
    if (!st) break;
    if (st.isSymbolicLink()) return `${relative(root, cur).split("\\").join("/")} is a symlink`;
    if (!st.isDirectory()) return `${relative(root, cur).split("\\").join("/")} is not a directory`;
    const real = realpathSync(cur);
    if (real !== realRoot && !real.startsWith(realRoot + "/")) return `${relative(root, cur).split("\\").join("/")} resolves outside the target`;
  }
  return null;
}

/** Plan every step, then apply only when nothing conflicts (or --force resolves the conflicts). */
export function installSkills(opts: InstallOptions): InstallResult {
  const root = opts.root ?? bundledSkillsRoot();
  const skills = listSkills(root);
  if (!lstatOrNull(opts.dir)?.isDirectory()) throw new ConfigError(`not a directory: ${opts.dir}`);

  type Plan = Step & { apply?: () => void };
  const plan: Plan[] = [];
  const skillsDir = join(opts.dir, ".agents", "skills");

  for (const s of skills) {
    for (const f of s.files) {
      const src = readFileSync(join(root, s.name, f));
      const rel = posix.join(".agents/skills", s.name, f);
      const dest = join(skillsDir, s.name, f);
      const st = lstatOrNull(dest);
      const write = () => { mkdirSync(dirname(dest), { recursive: true }); if (st) rmSync(dest, { recursive: true, force: true }); writeFileSync(dest, src); };
      if (!st) plan.push({ action: "wrote", path: rel, apply: write });
      else if (st.isFile() && readFileSync(dest).equals(src)) plan.push({ action: "same", path: rel });
      else if (opts.force && !st.isDirectory()) plan.push({ action: "replaced", path: rel, apply: write });
      else plan.push({ action: "conflict", path: rel, detail: st.isDirectory() ? "is a directory" : "differs (use --force to overwrite)" });
    }
  }

  for (const agent of opts.agents) {
    if (agent === "codex") {
      plan.push({ action: "note", path: "codex", detail: "reads .agents/skills directly, no link made" });
      continue;
    }
    const linkRoot = AGENT_LINK_DIRS[agent];
    const up = linkRoot.split("/").map(() => "..").join("/");        // .claude/skills -> ../..
    for (const s of skills) {
      const rel = posix.join(linkRoot, s.name);
      const link = join(opts.dir, linkRoot, s.name);
      const target = posix.join(up, ".agents/skills", s.name);
      const st = lstatOrNull(link);
      const make = () => { mkdirSync(dirname(link), { recursive: true }); if (st) rmSync(link, { force: true }); symlinkSync(target, link); };
      if (!st) plan.push({ action: "linked", path: rel, detail: `-> ${target}`, apply: make });
      else if (st.isSymbolicLink() && readlinkSync(link) === target) plan.push({ action: "same", path: rel, detail: `-> ${target}` });
      else if (st.isDirectory()) plan.push({ action: "conflict", path: rel, detail: "is a real directory: move its content into .agents/skills and replace it with a symlink" });
      else if (opts.force) plan.push({ action: "replaced", path: rel, detail: `-> ${target}`, apply: make });
      else plan.push({ action: "conflict", path: rel, detail: "exists and is not the expected symlink (use --force to replace)" });
    }
  }

  for (const p of plan) {
    if (p.action === "note") continue;
    const bad = badParent(opts.dir, p.path);
    if (bad) { p.action = "conflict"; p.detail = `${bad}; refusing to write through it`; delete p.apply; }
  }

  const ok = !plan.some((p) => p.action === "conflict");
  if (ok) for (const p of plan) p.apply?.();
  return { ok, steps: plan.map(({ action, path, detail }) => ({ action, path, ...(detail ? { detail } : {}) })) };
}

export function renderInstall(res: InstallResult): string {
  const lines = res.steps.map((s) => `${s.action.padEnd(8)} ${s.path}${s.detail ? `  ${s.detail}` : ""}`);
  const count = (a: Action) => res.steps.filter((s) => s.action === a).length;
  lines.push(res.ok
    ? `installed: ${count("wrote")} written, ${count("replaced")} replaced, ${count("linked")} linked, ${count("same")} unchanged`
    : `refused: ${count("conflict")} conflict(s), nothing written`);
  return lines.join("\n") + "\n";
}

export function renderList(skills: Skill[]): string {
  return skills.map((s) => `${s.name}  ${s.description}\n`).join("");
}
