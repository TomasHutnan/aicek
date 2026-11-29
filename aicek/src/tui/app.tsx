/**
 * The interactive session: progress while verify runs, then findings / probe / not checked / score panels with
 * actions on the selected finding. State lives here; what is shown is built by screens.ts from the view model.
 */
import { Box, Text, useApp, useInput, useStdin, useStdout } from "ink";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from "react";
import { GLYPHS } from "../ui/glyphs.js";
import { sanitize } from "../ui/sanitize.js";
import { headerParts, type Line } from "../ui/render-pretty.js";
import { plainFinding } from "../ui/render-plain.js";
import type { Span } from "../ui/theme.js";
import { buildViewModel, type VerifyViewModel } from "../ui/view-model.js";
import { Lines, LineView } from "./components.js";
import { HELP, previewBody, STAGE_LABEL, STAGE_ORDER, TABS, tabBody, tabCount, windowLines, type Tab } from "./screens.js";
import type { Outcome, Preview, StageName, UiOptions, UiResult } from "./types.js";

const SPINNER = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"] as const;
const muted = (text: string): Span => ({ text, tone: "muted" });

type Mode = "list" | "preview" | "help";
type Phase = "running" | "ready" | "busy";
interface Status {
  text: string;
  tone: "ok" | "warn" | "danger" | "muted";
}
interface PreviewState {
  n: number;
  rule: string;
  preview: Preview;
  scroll: number;
}

const isCancel = (e: unknown): boolean => e instanceof Error && e.name === "CancelledError";
const verdictCode = (o: Outcome): 0 | 1 => (o.report.verdict === "PASS" ? 0 : 1);

function useSize(fixed: UiOptions["size"]): { columns: number; rows: number } {
  const { stdout } = useStdout();
  const tty = stdout as Partial<NodeJS.WriteStream>;
  const read = (): { columns: number; rows: number } => fixed ?? { columns: tty.columns || 100, rows: tty.rows || 30 };
  const [size, setSize] = useState(read);
  useEffect(() => {
    if (fixed) return;
    const on = (): void => setSize(read());
    stdout.on("resize", on);
    return () => void stdout.off("resize", on);
  }, [stdout, fixed]);
  return size;
}

export function App({ opts, onDone }: { opts: UiOptions; onDone: (r: UiResult) => void }): ReactElement {
  const { exit } = useApp();
  const { setRawMode, isRawModeSupported } = useStdin();
  const { columns, rows } = useSize(opts.size);
  const width = Math.max(20, Math.min(columns, 100));

  const [phase, setPhase] = useState<Phase>("running");
  const [mode, setMode] = useState<Mode>("list");
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [stages, setStages] = useState<Partial<Record<StageName, "running" | "done">>>({});
  const [detail, setDetail] = useState<Partial<Record<StageName, string>>>({});
  const [cancelling, setCancelling] = useState(false);
  const [tab, setTab] = useState<Tab>("Findings");
  const [selected, setSelected] = useState(0);
  const [expanded, setExpanded] = useState<ReadonlySet<number>>(new Set());
  const [preview, setPreview] = useState<PreviewState | null>(null);
  const [status, setStatus] = useState<Status | null>(null);
  const [busyLabel, setBusyLabel] = useState("");
  const [tick, setTick] = useState(0);
  const queued = useRef(new Map<string, string>());
  const ctrl = useRef<AbortController | null>(null);
  const finished = useRef(false);

  const finish = useCallback(
    (exitCode: UiResult["exitCode"], error?: string) => {
      if (finished.current) return;
      finished.current = true;
      const blocks = [...queued.current.values()];
      onDone({ exitCode, printAfter: blocks.length > 0 ? blocks.join("\n") + "\n" : "", ...(error !== undefined ? { error } : {}) });
      exit();
    },
    [exit, onDone],
  );

  // Spinner and elapsed time: UI only, never reaches the report.
  useEffect(() => {
    if (phase === "ready") return;
    const t = setInterval(() => setTick((n) => n + 1), 100);
    return () => clearInterval(t);
  }, [phase]);

  const run = useCallback(() => {
    const c = new AbortController();
    ctrl.current = c;
    setPhase("running");
    setCancelling(false);
    setStages({});
    setDetail({});
    setStatus(null);
    setTick(0);
    opts.deps
      .verify({
        signal: c.signal,
        onProgress: (p) => {
          setStages((s) => ({ ...s, [p.stage]: p.status === "start" ? "running" : "done" }));
          if (p.detail !== undefined) setDetail((d) => ({ ...d, [p.stage]: sanitize(p.detail!) }));
        },
      })
      .then(
        (o) => {
          if (ctrl.current !== c || finished.current) return;
          setOutcome(o);
          setSelected(0);
          setExpanded(new Set());
          setMode("list");
          setPhase("ready");
        },
        (e: unknown) => {
          if (ctrl.current !== c) return;
          if (c.signal.aborted || isCancel(e)) finish(130);
          else finish(2, sanitize(e instanceof Error ? e.message : String(e)));
        },
      );
  }, [opts.deps, finish]);

  useEffect(() => {
    run();
    return () => ctrl.current?.abort();
  }, [run]);

  const vm: VerifyViewModel | null = useMemo(
    () => (outcome ? buildViewModel(outcome.report, { evidence: true, fix: true, notChecked: true, reportSha: outcome.reportSha, reportPath: outcome.reportPath }) : null),
    [outcome],
  );

  const flash = (text: string, tone: Status["tone"] = "muted"): void => setStatus({ text: sanitize(text), tone });

  useInput((input, key) => {
    if (finished.current) return;
    const ctrlC = key.ctrl && input === "c";
    if (phase === "running") {
      if (ctrlC || key.escape || input === "q") {
        if (cancelling) return finish(130);
        setCancelling(true);
        ctrl.current?.abort();
      }
      return;
    }
    if (phase === "busy") {
      if (ctrlC) flash("applying a fix: wait for it to finish", "warn");
      return;
    }
    if (!vm || !outcome) return;
    if (ctrlC || (mode === "list" && input === "q")) return finish(verdictCode(outcome));
    if (mode === "help") {
      setMode("list");
      return;
    }
    if (mode === "preview" && preview) {
      if (input === "n" || key.escape || input === "q") {
        setMode("list");
        flash("fix not applied", "muted");
      } else if (input === "y") {
        const n = preview.n;
        if (preview.preview.method !== "edits" || preview.preview.files.length === 0) return flash("nothing to apply", "warn");
        setMode("list");
        setPhase("busy");
        setBusyLabel(`applying the fix for #${n}, committing and verifying again`);
        opts.deps.apply(n).then(
          (r) => {
            if (r.outcome) {
              setOutcome(r.outcome);
              setSelected((s) => Math.min(s, Math.max(0, r.outcome!.report.findings.length - 1)));
              setExpanded(new Set());
            }
            flash(r.message, r.ok ? "ok" : "danger");
            setPhase("ready");
          },
          (e: unknown) => {
            flash(e instanceof Error ? e.message : String(e), "danger");
            setPhase("ready");
          },
        );
      } else if (key.downArrow || input === "j") setPreview({ ...preview, scroll: preview.scroll + 1 });
      else if (key.upArrow || input === "k") setPreview({ ...preview, scroll: Math.max(0, preview.scroll - 1) });
      return;
    }

    // mode === "list"
    const count = vm.findings.length;
    const onFindings = tab === "Findings";
    const f = onFindings ? vm.findings[selected] : undefined;
    if (key.tab) {
      const i = TABS.indexOf(tab);
      setTab(TABS[(i + (key.shift ? TABS.length - 1 : 1)) % TABS.length]!);
    } else if (input >= "1" && input <= "4") setTab(TABS[Number(input) - 1]!);
    else if (key.downArrow || input === "j") setSelected((s) => Math.min(count - 1, s + 1));
    else if (key.upArrow || input === "k") setSelected((s) => Math.max(0, s - 1));
    else if ((key.return || key.rightArrow || input === "l") && onFindings && f) {
      setExpanded((e) => {
        const next = new Set(e);
        if (key.return && next.has(selected)) next.delete(selected);
        else next.add(selected);
        return next;
      });
    } else if (key.leftArrow || input === "h") setExpanded((e) => new Set([...e].filter((i) => i !== selected)));
    else if (input === "?") setMode("help");
    else if (input === "r") run();
    else if (input === "p" && onFindings && f) {
      setPreview({ n: f.n, rule: f.rule, preview: opts.deps.preview(outcome.report, f.n), scroll: 0 });
      setMode("preview");
    } else if (input === "o" && onFindings && f) {
      if (isRawModeSupported) setRawMode(false);
      const r = opts.deps.openEditor(f.file, f.line);
      if (isRawModeSupported) setRawMode(true);
      flash(r.message, "muted");
    } else if (input === "c" && onFindings && f) {
      queued.current.set(`${f.rule}:${f.fp}`, plainFinding(f).join("\n"));
      flash(`#${f.n} queued: its plain block is printed to stdout when you quit (${queued.current.size} queued)`, "ok");
    } else if (["p", "o", "c"].includes(input)) flash("select a finding on the Findings panel first", "warn");
  });

  // ----- running -----
  if (phase === "running" || !vm || !outcome) {
    const frame = SPINNER[tick % SPINNER.length]!;
    const secs = Math.floor(tick / 10);
    const lines: Line[] = [
      [{ text: "aicek", bold: true }, muted(`  checking ${opts.target}`), muted(`  ${secs}s`)],
      [],
      ...STAGE_ORDER.map((s): Line => {
        const st = stages[s];
        const mark: Span = st === "done" ? { text: GLYPHS.ok, tone: "ok" } : st === "running" ? { text: frame, tone: "code" } : muted(GLYPHS.minor);
        return [{ text: "  " }, mark, { text: " " }, st ? { text: STAGE_LABEL[s].padEnd(9), bold: st === "running" } : muted(STAGE_LABEL[s].padEnd(9)), ...(st === "running" && detail[s] ? [muted(detail[s]!)] : [])];
      }),
      [],
      [muted(cancelling ? "cancelling: stopping child processes and removing temp files (press again to leave at once)" : "Esc / q / Ctrl-C cancels")],
    ];
    return <Lines lines={lines} color={opts.color} />;
  }

  // ----- ready / busy -----
  const parts = headerParts(vm);
  const tabLine: Line = TABS.flatMap((t, i): Span[] => {
    const n = tabCount(vm, t);
    const label = n === undefined ? t : `${t} ${n}`;
    return [...(i > 0 ? [muted("  ")] : []), t === tab ? { text: `[${label}]`, bold: true, tone: "accent" as const } : muted(` ${label} `)];
  });

  const chrome = 7;
  const bodyHeight = Math.max(3, rows - chrome);
  let body: { lines: Line[]; focus: number };
  if (mode === "help") {
    body = { lines: [[{ text: "Keys", bold: true }], [], ...HELP.map((h): Line => [{ text: h.key.padEnd(10), tone: "code" }, { text: h.label }])], focus: 0 };
  } else if (mode === "preview" && preview) {
    const b = previewBody(preview.n, preview.rule, preview.preview, width);
    body = { lines: b.lines, focus: preview.scroll + 1 };
  } else body = tabBody(vm, tab, selected, expanded, width);
  const win = windowLines(body.lines, bodyHeight, body.focus);
  const more = body.lines.length > win.shown.length ? `  ${win.first + 1}-${win.first + win.shown.length}/${body.lines.length}` : "";

  const hints =
    phase === "busy"
      ? ""
      : mode === "preview"
        ? preview?.preview.method === "edits" && preview.preview.files.length > 0
          ? "y apply and commit   n cancel   ↑↓ scroll"
          : "n / Esc back"
        : mode === "help"
          ? "any key to close"
          : "↑↓ move  Enter expand  Tab panel  p preview fix  o open  r rerun  c copy  ? help  q quit";

  return (
    <Box flexDirection="column" width={columns}>
      <LineView line={parts.main} color={opts.color} />
      <LineView line={parts.meta} color={opts.color} />
      <LineView line={[...tabLine, muted(more)]} color={opts.color} />
      <Lines lines={win.shown} color={opts.color} />
      <Text> </Text>
      {phase === "busy" ? (
        <Text {...(opts.color ? { color: "cyan" } : {})}>
          {SPINNER[tick % SPINNER.length]} {busyLabel}
        </Text>
      ) : status ? (
        <LineView line={[{ text: status.text, ...(status.tone !== "muted" ? { tone: status.tone } : { tone: "muted" as const }) }]} color={opts.color} />
      ) : (
        <Text> </Text>
      )}
      <LineView line={[muted(hints)]} color={opts.color} />
    </Box>
  );
}
