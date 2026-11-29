/**
 * The range picker: base and head (or one commit) chosen from local branches, remote branches, tags, recent commits
 * and the working tree, or typed and checked with `git rev-parse`. It only produces a UiTarget; running it is the
 * session's job. Every name, subject and path is sanitised before it is painted (repo text is untrusted).
 */
import { Box, Text, useInput } from "ink";
import { useEffect, useRef, useState, type ReactElement } from "react";
import { resolveCommit } from "../source/git.js";
import { defaultRange, describeRange, listRefs, shortSha, type RefListing } from "../source/refs.js";
import { GLYPHS } from "../ui/glyphs.js";
import { sanitize } from "../ui/sanitize.js";
import type { Line } from "../ui/render-pretty.js";
import type { Span } from "../ui/theme.js";
import { LineView, Lines } from "./components.js";
import { brandBlock, windowLines } from "./screens.js";
import type { UiTarget } from "./types.js";

const muted = (text: string): Span => ({ text, tone: "muted" });

export type Field = "base" | "head" | "at";
export type Group = "recent" | "local" | "remote" | "tag" | "commit" | "worktree" | "typed";
export interface Choice {
  group: Group;
  /** The ref to use; "" for the working tree. */
  ref: string;
  detail?: string;
}
const GROUP_TITLE: Record<Group, string> = { recent: "recent", local: "local branches", remote: "remote branches", tag: "tags", commit: "recent commits", worktree: "working tree", typed: "typed" };

/** Rows of a field's list, filtered by `filter` (case-insensitive substring of the name and its detail), grouped in display order. */
export function buildChoices(listing: RefListing, field: Field, recent: readonly string[], filter: string): Choice[] {
  const all: Choice[] = [
    ...recent.map((ref): Choice => ({ group: "recent", ref })),
    ...(field === "head" ? [{ group: "worktree", ref: "", detail: "uncommitted changes, scanned in full" } as Choice] : []),
    ...listing.local.map((ref): Choice => ({ group: "local", ref, ...(ref === listing.current ? { detail: "current" } : {}) })),
    ...listing.remote.map((ref): Choice => ({ group: "remote", ref })),
    ...listing.tags.map((ref): Choice => ({ group: "tag", ref })),
    ...listing.commits.map((c): Choice => ({ group: "commit", ref: c.sha, detail: c.subject })),
  ];
  const f = filter.toLowerCase();
  return f === "" ? all : all.filter((c) => `${c.ref || "working tree"} ${c.detail ?? ""}`.toLowerCase().includes(f));
}

const suggestText = (t: UiTarget): string => (t.mode === "diff" ? `${t.base}..${t.head}` : t.mode === "at" ? `at ${t.commit}` : "the working tree");
const refText = (c: Choice): string => (c.group === "worktree" ? "working tree" : c.ref);

/** The rows of the open list: group headers, the choices, and the "use what I typed" row when something is typed. */
export function choiceLines(choices: readonly Choice[], sel: number, filter: string, width: number): { lines: Line[]; focus: number } {
  const lines: Line[] = [];
  let focus = 0;
  let last: Group | null = null;
  choices.forEach((c, i) => {
    if (c.group !== last) {
      if (last !== null) lines.push([]);
      lines.push([{ text: GROUP_TITLE[c.group], bold: true }]);
      last = c.group;
    }
    if (i === sel) focus = lines.length;
    const text = sanitize(refText(c));
    const room = Math.max(8, width - 6 - text.length);
    const detail = c.detail === undefined ? "" : sanitize(c.detail);
    lines.push([i === sel ? { text: `${GLYPHS.pointer} `, bold: true } : { text: "  " }, { text, repo: true, ...(i === sel ? { bold: true } : {}) }, ...(detail ? [muted(`  ${detail.length > room ? `${detail.slice(0, room - 1)}…` : detail}`)] : [])]);
  });
  if (filter.trim() !== "") {
    if (last !== null) lines.push([]);
    const i = choices.length;
    if (i === sel) focus = lines.length;
    lines.push([i === sel ? { text: `${GLYPHS.pointer} `, bold: true } : { text: "  " }, muted("use "), { text: sanitize(filter), tone: "code" }, muted(" as a ref (checked with git rev-parse)")]);
  }
  if (lines.length === 0) lines.push([muted("nothing to choose from; type a ref or commit")]);
  return { lines, focus };
}

interface Fields {
  mode: "range" | "at";
  base: string;
  /** null = the working tree. */
  head: string | null;
  at: string;
}

const recentOf = (recent: readonly UiTarget[], field: Field): string[] => {
  const out: string[] = [];
  for (const t of recent) {
    const v = t.mode === "diff" ? (field === "base" ? t.base : field === "head" ? t.head : undefined) : t.mode === "at" && field === "at" ? t.commit : undefined;
    if (v !== undefined && !out.includes(v)) out.push(v);
  }
  return out;
};

export interface PickerProps {
  repoRoot: string;
  color: boolean;
  columns: number;
  rows: number;
  /** What the session shows now: the fields start from it. Null: the defaults. */
  initial: UiTarget | null;
  /** Targets run in this session, newest first. */
  recent: readonly UiTarget[];
  /** The session's start range did not resolve: shown as the error, with the corrected range ready for Enter. */
  problem?: { message: string; suggestion?: UiTarget };
  /** aicek's version; with it (and room) the start screen shows the logo. */
  version?: string;
  onRun: (t: UiTarget) => void;
  onCancel: () => void;
}

export function RangePicker({ repoRoot, color, columns, rows, initial, recent, problem, version, onRun, onCancel }: PickerProps): ReactElement {
  const [listing, setListing] = useState<RefListing | null>(null);
  const [fields, setFields] = useState<Fields>({ mode: "range", base: "", head: null, at: "" });
  const [list, setList] = useState<{ field: Field; filter: string; sel: number } | null>(null);
  const [error, setError] = useState<string | null>(problem?.message ?? null);
  /** Until a field changes: the suggested fix of an unresolved start range (Enter uses it). */
  const [suggest, setSuggest] = useState<UiTarget | null>(problem?.suggestion ?? null);
  const [summary, setSummary] = useState<{ text: string; tone: "muted" | "ok" | "danger"; baseSha?: string; headSha?: string }>({ text: "reading git…", tone: "muted" });
  const busy = useRef(false);
  const width = Math.max(20, Math.min(columns, 100));

  useEffect(() => {
    let live = true;
    (async () => {
      const l = await listRefs(repoRoot);
      const d = await defaultRange(repoRoot, l);
      if (!live) return;
      setListing(l);
      setFields(
        initial?.mode === "diff"
          ? { mode: "range", base: initial.base, head: initial.head, at: l.commits[0]?.sha ?? "HEAD" }
          : initial?.mode === "at"
            ? { mode: "at", base: d.base ?? "", head: d.head, at: initial.commit }
            : { mode: "range", base: d.base ?? "", head: d.head, at: l.commits[0]?.sha ?? "HEAD" },
      );
    })().catch((e: unknown) => live && setError(sanitize(e instanceof Error ? e.message : String(e))));
    return () => void (live = false);
  }, [repoRoot, initial]);

  // What the chosen range covers (shas, commits, files); recomputed when a field changes.
  useEffect(() => {
    if (!listing) return;
    let live = true;
    const done = (s: typeof summary): void => void (live && setSummary(s));
    (async () => {
      if (fields.mode === "at") {
        const sha = fields.at === "" ? null : await shortSha(repoRoot, fields.at);
        return done(sha ? { text: `at ${sha}: the whole tree of that commit is checked, no base`, tone: "muted", headSha: sha } : { text: "choose a commit", tone: "danger" });
      }
      if (fields.head === null) return done({ text: "working tree: uncommitted changes, scanned in full (the base is not used)", tone: "muted" });
      if (fields.base === "") return done({ text: "choose a base", tone: "danger" });
      try {
        const r = await describeRange(repoRoot, fields.base, fields.head);
        done({ text: `${r.commits} commit${r.commits === 1 ? "" : "s"}, ${r.files} file${r.files === 1 ? "" : "s"} differ (from the merge base)`, tone: r.files === 0 ? "muted" : "ok", baseSha: r.baseSha, headSha: r.headSha });
      } catch (e) {
        done({ text: e instanceof Error ? e.message.split("\n")[0] ?? "" : String(e), tone: "danger" });
      }
    })();
    return () => void (live = false);
  }, [repoRoot, listing, fields]);

  const choices = list && listing ? buildChoices(listing, list.field, recentOf(recent, list.field), list.filter) : [];
  const total = choices.length + (list && list.filter.trim() !== "" ? 1 : 0);

  const accept = async (field: Field, ref: string): Promise<void> => {
    if (ref !== "") {
      try {
        await resolveCommit(repoRoot, ref);
      } catch (e) {
        return setError(e instanceof Error ? e.message.split("\n")[0] ?? "" : String(e));
      }
    }
    setError(null);
    setSuggest(null);
    setList(null);
    setFields((f) => (field === "base" ? { ...f, base: ref } : field === "at" ? { ...f, at: ref } : { ...f, head: ref === "" ? null : ref }));
  };

  const run = async (): Promise<void> => {
    if (busy.current) return;
    busy.current = true;
    try {
      if (suggest) {
        try {
          if (suggest.mode === "diff") await describeRange(repoRoot, suggest.base, suggest.head);
          else if (suggest.mode === "at" && (await shortSha(repoRoot, suggest.commit)) === null) throw new Error(`unknown git ref: ${suggest.commit}`);
        } catch (e) {
          setSuggest(null);
          return setError(e instanceof Error ? e.message.split("\n")[0] ?? "" : String(e));
        }
        return onRun(suggest);
      }
      if (fields.mode === "at") {
        if ((await shortSha(repoRoot, fields.at)) === null) return setError(`unknown git ref: ${fields.at}`);
        return onRun({ mode: "at", commit: fields.at });
      }
      if (fields.head === null) return onRun({ mode: "tree" });
      if (fields.base === "") return setError("choose a base first (b)");
      try {
        await describeRange(repoRoot, fields.base, fields.head);
      } catch (e) {
        return setError(e instanceof Error ? e.message.split("\n")[0] ?? "" : String(e));
      }
      onRun({ mode: "diff", base: fields.base, head: fields.head });
    } finally {
      busy.current = false;
    }
  };

  useInput((input, key) => {
    if (!listing) {
      if (key.escape || (key.ctrl && input === "c")) onCancel();
      return;
    }
    if (list) {
      if (key.escape || (key.ctrl && input === "c")) {
        setList(null);
        setError(null);
      } else if (key.return) {
        const c = choices[list.sel];
        const typed = list.filter.trim();
        if (c) void accept(list.field, c.ref);
        else if (typed !== "") void accept(list.field, typed);
      } else if (key.downArrow) setList({ ...list, sel: Math.min(total - 1, list.sel + 1) });
      else if (key.upArrow) setList({ ...list, sel: Math.max(0, list.sel - 1) });
      else if (key.backspace || key.delete) (setError(null), setList({ ...list, filter: list.filter.slice(0, -1), sel: 0 }));
      else if (input && !key.ctrl && !key.meta && !key.tab) (setError(null), setList({ ...list, filter: list.filter + input.replace(/[\u0000-\u001f\u007f-\u009f]/g, ""), sel: 0 }));
      return;
    }
    if (key.escape || (key.ctrl && input === "c")) onCancel();
    else if (key.return) void run();
    else if (input === "m") (setError(null), setSuggest(null), setFields((f) => ({ ...f, mode: f.mode === "range" ? "at" : "range" })));
    else if (input === "s" && fields.mode === "range") {
      if (fields.head === null) setError("the working tree can only be the head: pick a branch for it first (h)");
      else (setError(null), setSuggest(null), setFields((f) => ({ ...f, base: f.head ?? f.base, head: f.base })));
    } else if (input === "b" && fields.mode === "range") (setError(null), setList({ field: "base", filter: "", sel: 0 }));
    else if (input === "h" && fields.mode === "range") (setError(null), setList({ field: "head", filter: "", sel: 0 }));
    else if ((input === "c" || input === "b" || input === "h") && fields.mode === "at") (setError(null), setList({ field: "at", filter: "", sel: 0 }));
  });

  const modeLine: Line = [
    muted("mode  "),
    fields.mode === "range" ? { text: "[range base..head]", bold: true, tone: "accent" } : muted(" range base..head "),
    { text: "  " },
    fields.mode === "at" ? { text: "[at <commit>]", bold: true, tone: "accent" } : muted(" at <commit> "),
    muted("    m switches"),
  ];
  const field = (label: string, key: string, value: string, sha?: string): Line => [
    { text: `${label}  `, bold: true },
    { text: sanitize(value === "" ? "(none)" : value), repo: true, ...(value === "" ? { tone: "muted" as const } : {}) },
    ...(sha && !value.startsWith(sha) ? [muted(`  ${sha}`)] : []),
    muted(`   ${key}`),
  ];

  // The start screen (not the open list) carries the logo when the terminal has room for it.
  const brand = !list && version !== undefined ? brandBlock({ columns, rows: rows + 1 }, version, !color) : null;
  const header: Line[] = brand ? [...brand, [{ text: "choose what to check", bold: true }], []] : [[{ text: "aicek", bold: true }, muted("  choose what to check")], []];
  let body: Line[];
  if (!listing) body = [[muted("reading git…")], ...(error ? [[{ text: sanitize(error), tone: "danger" as const }] as Line] : [])];
  else if (list) {
    const title = list.field === "base" ? "Base (the diff starts at its merge base with head)" : list.field === "head" ? "Head (the commits to check)" : "Commit";
    const { lines, focus } = choiceLines(choices, Math.min(list.sel, Math.max(0, total - 1)), list.filter, width);
    const win = windowLines(lines, Math.max(3, rows - 8), focus);
    body = [[{ text: title, bold: true }], [muted("filter ")  , { text: sanitize(list.filter) }, { text: "▏", tone: "code" }], [], ...win.shown];
  } else {
    body = [
      modeLine,
      [],
      ...(fields.mode === "range"
        ? [field("base", "b", fields.base, summary.baseSha), field("head", "h", fields.head === null ? "working tree" : fields.head, summary.headSha)]
        : [field("commit", "c", fields.at, summary.headSha)]),
      [],
      suggest
        ? [{ text: `did you mean ${sanitize(suggestText(suggest))}? Enter to use it`, tone: "ok" }]
        : error === summary.text
          ? []
          : [{ text: sanitize(summary.text), tone: summary.tone }],
    ];
  }
  const hints = list ? "type to filter  ↑↓ move  Enter choose  Esc back" : fields.mode === "at" ? "c commit  m mode  Enter run  Esc back" : "b base  h head  s swap  m mode  Enter run  Esc back";
  return (
    <Box flexDirection="column" width={columns}>
      <Lines lines={header} color={color} />
      <Lines lines={body} color={color} />
      <Text> </Text>
      {error && listing ? <LineView line={[{ text: sanitize(error), tone: "danger" }]} color={color} /> : <Text> </Text>}
      <LineView line={[muted(hints)]} color={color} />
    </Box>
  );
}
