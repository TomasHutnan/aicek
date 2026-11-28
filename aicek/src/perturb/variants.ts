/** The perturb variants: what each does to the tree of one side (merge base or head) before it is committed. */
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { reformat, renameLocals, reorderFunctions } from "./transforms.js";

export const SIDE_BASE = "base";
export const SIDE_HEAD = "head";
export type Side = typeof SIDE_BASE | typeof SIDE_HEAD;

export interface Variant {
  id: string;
  label: string;
  /** Commit date; differing dates change the SHAs even for identical trees. */
  date?: string;
  /** Rewrite the extracted tree in `dir`; `changed` = TS files touched by the range. */
  apply(dir: string, changed: readonly string[], side: Side): void;
}

function rewrite(dir: string, changed: readonly string[], f: (text: string, file: string) => string): void {
  for (const file of changed) {
    const p = join(dir, file);
    if (!existsSync(p)) continue;
    const text = readFileSync(p, "utf8");
    const next = f(text, file);
    if (next !== text) writeFileSync(p, next);
  }
}

/** Unrelated, non-code files whose names sort before everything else, at the root and in each top-level directory. */
function addSortFirstFiles(dir: string): void {
  const dirs = ["", ...readdirSync(dir).filter((n) => n !== ".git" && statSync(join(dir, n)).isDirectory())];
  for (const d of dirs) {
    mkdirSync(join(dir, d), { recursive: true });
    writeFileSync(join(dir, d, "!perturb-unrelated.txt"), "unrelated file added by aicek perturb\n");
  }
}

export const VARIANTS: readonly Variant[] = [
  { id: "exact", label: "exact rerun", apply: () => {} },
  { id: "reformat", label: "reformatted", apply: (dir, changed) => rewrite(dir, changed, reformat) },
  {
    id: "rebase",
    label: "rebased onto a newer base",
    date: "2026-12-01T09:30:00Z",
    apply: (dir) => writeFileSync(join(dir, "UNRELATED-NEWER-MAIN.md"), "A change that landed on main after the branch was cut.\n"),
  },
  {
    id: "reorder",
    label: "files and functions reordered",
    apply: (dir, changed) => {
      addSortFirstFiles(dir);
      rewrite(dir, changed, reorderFunctions);
    },
  },
  { id: "rename", label: "local variables renamed", apply: (dir, changed) => rewrite(dir, changed, renameLocals) },
];
