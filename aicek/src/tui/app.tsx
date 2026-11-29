/**
 * The interactive session: progress while verify runs, then findings / probe / not checked / score panels with
 * actions on the selected finding. State lives here; what is shown is built by screens.ts from the view model.
 */
import { Box, Text, useApp, useInput, useStdin, useStdout, type Key } from "ink";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from "react";
import { describeRange } from "../source/refs.js";
import { GLYPHS } from "../ui/glyphs.js";
import { sanitize } from "../ui/sanitize.js";
import { headerParts, type Line } from "../ui/render-pretty.js";
import { plainFinding } from "../ui/render-plain.js";
import type { Span } from "../ui/theme.js";
import { buildViewModel, type VerifyViewModel } from "../ui/view-model.js";
import { Lines, LineView } from "./components.js";
import { RangePicker } from "./picker.js";
import { fitHints, HELP, previewBody, ProgressBuffer, progressLines, rulesBody, shrinkLabel, startHeader, TABS, tabBody, tabCount, windowLines, type RulesPanelState, type StageState, type Tab } from "./screens.js";
import type { Outcome, Preview, RulesModel, RulesResult, StageName, UiOptions, UiResult, UiTarget } from "./types.js";

const TICK_MS = 50;
const SPINNER = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"] as const;
const muted = (text: string): Span => ({ text, tone: "muted" });

type Mode = "list" | "preview" | "help";
/** A one-line prompt on the Rules panel: dismiss needs a reason, draft needs the prose; accept asks y/n. */
type Prompt = { kind: "dismiss"; id: string; text: string } | { kind: "draft"; text: string } | { kind: "accept"; id: string };
type Phase = "running" | "ready" | "busy" | "error";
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

/** What the header says is being checked, before the shas are known. */
export function targetLabel(t: UiTarget): string {
  return t.mode === "diff" ? `${t.base}..${t.head}` : t.mode === "at" ? `at ${t.commit}` : "working tree";
}
const noop = (): void => {};
const sameTarget = (a: UiTarget, b: UiTarget): boolean => JSON.stringify(a) === JSON.stringify(b);

/** `text` broken at spaces into lines of at most `width` columns (long words are cut). */
function wrapText(text: string, width: number): string[] {
  const out: string[] = [];
  let cur = "";
  for (let word of text.split(" ")) {
    while (word.length > width) {
      if (cur) (out.push(cur), (cur = ""));
      out.push(word.slice(0, width));
      word = word.slice(width);
    }
    if (cur && cur.length + 1 + word.length > width) (out.push(cur), (cur = word));
    else cur = cur ? `${cur} ${word}` : word;
  }
  return [...out, cur];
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
  const [stages, setStages] = useState<Partial<Record<StageName, StageState>>>({});
  const buf = useRef(new ProgressBuffer());
  const rulesBuf = useRef<{ progress: RulesPanelState["progress"]; dirty: boolean }>({ progress: null, dirty: false });
  const [rules, setRules] = useState<RulesPanelState>({ model: null, mining: false, label: "mining", progress: null });
  const [rulesSel, setRulesSel] = useState(0);
  const [rulesOpen, setRulesOpen] = useState<ReadonlySet<number>>(new Set());
  const [prompt, setPrompt] = useState<Prompt | null>(null);
  /** An engine error during a run: shown on its own screen (r / u / q), never printed after the UI is gone. */
  const [errorMsg, setErrorMsg] = useState("");
  const [cancelling, setCancelling] = useState(false);
  const [target, setTarget] = useState<UiTarget | undefined>(opts.startTarget);
  const [label, setLabel] = useState(opts.target);
  const [picking, setPicking] = useState(opts.pick === true && opts.repoRoot !== undefined);
  const [recent, setRecent] = useState<readonly UiTarget[]>([]);
  const inflight = useRef<Promise<void> | null>(null);
  const targetRef = useRef<UiTarget | undefined>(opts.startTarget);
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

  // Spinner, elapsed time and the throttled copy of the engine's events: UI only, never reaches the report.
  // One timer, 50 ms: at most 20 repaints a second however many events the engine sends.
  useEffect(() => {
    if ((phase === "ready" || phase === "error") && !rules.mining) return;
    const t = setInterval(() => {
      setTick((n) => n + 1);
      if (buf.current.dirty) setStages(buf.current.snapshot());
      if (rulesBuf.current.dirty) {
        rulesBuf.current.dirty = false;
        const progress = rulesBuf.current.progress;
        setRules((r) => ({ ...r, progress }));
      }
    }, TICK_MS);
    return () => clearInterval(t);
  }, [phase, rules.mining]);

  /** Starts a run on `t` (default: the current target). A run in flight is aborted first and has to finish cancelling (kill, remove its temp copies) before the new one starts. */
  const run = useCallback(
    (t: UiTarget | undefined = targetRef.current) => {
      const prev = inflight.current;
      ctrl.current?.abort();
      const c = new AbortController();
      ctrl.current = c;
      targetRef.current = t;
      setTarget(t);
      if (t) setLabel(targetLabel(t));
      setPhase("running");
      setCancelling(false);
      buf.current = new ProgressBuffer();
      setStages({});
      setStatus(null);
      setTick(0);
      const go = async (): Promise<Outcome | undefined> => {
        if (prev) await prev;
        if (ctrl.current !== c || c.signal.aborted) return undefined;
        return opts.deps.verify({
          signal: c.signal,
          onProgress: (p) => {
            if (ctrl.current === c) buf.current.apply(p);
          },
          ...(t ? { target: t } : {}),
        });
      };
      const p = go();
      inflight.current = p.then(noop, noop);
      p.then(
        (o) => {
          if (!o || ctrl.current !== c || finished.current) return;
          setOutcome(o);
          setSelected(0);
          setExpanded(new Set());
          setMode("list");
          setPhase("ready");
        },
        (e: unknown) => {
          if (ctrl.current !== c) return;
          if (c.signal.aborted || isCancel(e)) finish(130);
          else {
            setErrorMsg(sanitize(e instanceof Error ? e.message : String(e)));
            setPhase("error");
          }
        },
      );
    },
    [opts.deps, finish],
  );

  useEffect(() => {
    if (!picking) run();
    return () => ctrl.current?.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [run]);

  // The header names the range with the short shas of what is actually compared (the merge base and the head).
  useEffect(() => {
    if (!target || !opts.repoRoot) return;
    let live = true;
    const text = targetLabel(target);
    if (target.mode === "diff") {
      describeRange(opts.repoRoot, target.base, target.head).then(
        (r) => live && setLabel(`${text} (${r.baseSha}..${r.headSha})`),
        noop,
      );
    }
    return () => void (live = false);
  }, [target, opts.repoRoot, phase === "ready"]);

  /** Picker result: remember the range, then switch (an equal range just reruns). */
  const startProblemUsed = useRef(false);
  const switchTo = (t: UiTarget): void => {
    startProblemUsed.current = true;
    setRecent((r) => [t, ...r.filter((x) => !sameTarget(x, t))].slice(0, 5));
    setPicking(false);
    run(t);
  };
  const openPicker = (): void => {
    if (!opts.repoRoot) return flash("the range picker needs a git repository", "warn");
    setPicking(true);
  };

  const vm: VerifyViewModel | null = useMemo(
    () => (outcome ? buildViewModel(outcome.report, { evidence: true, fix: true, notChecked: true, reportSha: outcome.reportSha, reportPath: outcome.reportPath }) : null),
    [outcome],
  );

  const flash = (text: string, tone: Status["tone"] = "muted"): void => setStatus({ text: sanitize(text), tone });

  // ----- Rules panel: reconfig through the injected deps (the TUI imports no reconfig code) -----
  const rd = opts.deps.rules;
  const items = rules.model?.items ?? [];
  const runRules = (label: string, op: (run: { onProgress: (p: NonNullable<RulesPanelState["progress"]>) => void }) => Promise<RulesResult>): void => {
    rulesBuf.current = { progress: null, dirty: false };
    setRules((r) => ({ ...r, mining: true, label, progress: null }));
    op({ onProgress: (p) => void (rulesBuf.current = { progress: p, dirty: true }) }).then(
      (res) => {
        setRules((r) => ({ ...r, mining: false, progress: null, model: res.model ?? r.model, error: undefined }));
        if (res.model) {
          setRulesSel((i) => Math.min(i, Math.max(0, res.model!.items.length - 1)));
          setRulesOpen(new Set());
        }
        flash(res.message, res.ok ? "ok" : "danger");
      },
      (e: unknown) => {
        const msg = e instanceof Error ? e.message.split("\n")[0] ?? "reconfig failed" : String(e);
        setRules((r) => ({ ...r, mining: false, progress: null, error: msg }));
        flash(msg, "danger");
      },
    );
  };
  const mine = (): void => {
    if (!rd) return flash("reconfig is not available in this session", "warn");
    setTab("Rules");
    runRules("mining", async (run) => {
      const model = await rd.mine(run);
      const n = model.items.filter((i) => i.kind === "proposal").length;
      return { ok: true, message: `${n} proposal${n === 1 ? "" : "s"} mined`, model };
    });
  };

  /** Keys of the Rules panel; true when handled (the rest, Tab / digits / ? / q, fall through to the common ones). */
  const rulesKey = (input: string, key: Key): boolean => {
    const it = items[rulesSel];
    if (key.downArrow || input === "j") setRulesSel((i) => Math.max(0, Math.min(items.length - 1, i + 1)));
    else if (key.upArrow || input === "k") setRulesSel((i) => Math.max(0, i - 1));
    else if (key.return && !rules.model) mine();
    else if ((key.return || key.rightArrow || input === "l") && it) {
      setRulesOpen((e) => {
        const next = new Set(e);
        if (key.return && next.has(rulesSel)) next.delete(rulesSel);
        else next.add(rulesSel);
        return next;
      });
    } else if ((key.leftArrow || input === "h") && it) setRulesOpen((e) => new Set([...e].filter((i) => i !== rulesSel)));
    else if (input === "a") {
      if (!it) flash("nothing selected", "warn");
      else if (it.kind !== "proposal") flash(it.kind === "near-miss" ? "a near-miss is not a proposal: d dismisses it" : "only a proposal can be accepted", "warn");
      else (setStatus(null), setPrompt({ kind: "accept", id: it.id }));
    } else if (input === "d") {
      if (!it) flash("nothing selected", "warn");
      else if (it.kind === "dismissed" || it.kind === "stale") flash(`${it.id} is already dismissed (reason in aicek.yml; remove the entry there to undo)`, "warn");
      else if (it.id === "") flash("a rejected draft has no id and cannot be dismissed", "warn");
      else (setStatus(null), setPrompt({ kind: "dismiss", id: it.id, text: "" }));
    } else if (input === "D") {
      if (!rd?.canDraft) flash(rd?.draftHint ?? "reconfig is not available in this session", "warn");
      else (setStatus(null), setPrompt({ kind: "draft", text: "" }));
    } else return false;
    return true;
  };

  useInput((input, key) => {
    if (finished.current || picking) return;
    const ctrlC = key.ctrl && input === "c";
    if (phase === "running") {
      if (input === "r" && opts.repoRoot) return setPicking(true);
      if (ctrlC || key.escape || input === "q") {
        if (cancelling) return finish(130);
        setCancelling(true);
        ctrl.current?.abort();
      }
      return;
    }
    if (phase === "error") {
      if (input === "r" && opts.repoRoot) return setPicking(true);
      if (input === "u") return run();
      if (ctrlC || key.escape || input === "q") finish(2, errorMsg);
      return;
    }
    if (phase === "busy") {
      if (ctrlC) flash("applying a fix: wait for it to finish", "warn");
      return;
    }
    if (!vm || !outcome) return;
    if (rules.mining) {
      if (ctrlC) flash("reconfig is running: wait for it to finish", "warn");
      return;
    }
    if (prompt && rd) {
      if (ctrlC || key.escape) {
        setPrompt(null);
        flash(prompt.kind === "accept" ? "not accepted" : prompt.kind === "dismiss" ? "dismissal cancelled" : "draft cancelled", "muted");
      } else if (prompt.kind === "accept") {
        if (input === "n") {
          setPrompt(null);
          flash("not accepted", "muted");
        } else if (input === "y") {
          setPrompt(null);
          runRules(`accepting ${prompt.id}`, (run) => rd.accept(prompt.id, run));
        }
      } else if (key.return) {
        const text = prompt.text.trim();
        if (text === "") return flash(prompt.kind === "dismiss" ? "a reason is required" : "type the rule in prose", "warn");
        setPrompt(null);
        if (prompt.kind === "dismiss") runRules(`dismissing ${prompt.id}`, (run) => rd.dismiss(prompt.id, text, run));
        else runRules("drafting with the LLM (network)", (run) => rd.draft(text, run));
      } else if (key.backspace || key.delete) {
        setStatus(null);
        setPrompt({ ...prompt, text: prompt.text.slice(0, -1) });
      } else if (input && !key.ctrl && !key.meta && !key.tab) {
        setStatus(null);
        setPrompt({ ...prompt, text: prompt.text + input.replace(/[\u0000-\u001f\u007f-\u009f]/g, "") });
      }
      return;
    }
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
    if (input === "R") return mine();
    if (tab === "Rules" && rulesKey(input, key)) return;
    const count = vm.findings.length;
    const onFindings = tab === "Findings";
    const f = onFindings ? vm.findings[selected] : undefined;
    if (key.tab) {
      const i = TABS.indexOf(tab);
      setTab(TABS[(i + (key.shift ? TABS.length - 1 : 1)) % TABS.length]!);
    } else if (input >= "1" && input <= "5") setTab(TABS[Number(input) - 1]!);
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
    else if (input === "r") openPicker();
    else if (input === "u") run();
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

  // ----- range picker (over the session; Esc returns to it unchanged) -----
  if (picking && opts.repoRoot) {
    return (
      <RangePicker
        repoRoot={opts.repoRoot}
        color={opts.color}
        columns={columns}
        rows={rows}
        initial={target ?? null}
        recent={recent}
        {...(opts.startProblem && !startProblemUsed.current ? { problem: opts.startProblem } : {})}
        {...(opts.version ? { version: opts.version } : {})}
        onRun={switchTo}
        onCancel={() => (inflight.current === null && opts.pick ? finish(130) : setPicking(false))}
      />
    );
  }

  // ----- engine error -----
  if (phase === "error") {
    const lines: Line[] = [
      [{ text: "aicek", bold: true }, muted(`  ${sanitize(shrinkLabel(label, columns - 10))}`)],
      [],
      ...wrapText(errorMsg, width - 2).map((t, i): Line => [{ text: i === 0 ? `${GLYPHS.fail} ` : "  ", tone: "danger" }, { text: t, tone: "danger" }]),
      [],
      [muted(`${opts.repoRoot ? "r change range · " : ""}u retry · q quit`)],
    ];
    return <Lines lines={lines} color={opts.color} />;
  }

  // ----- running -----
  if (phase === "running" || !vm || !outcome) {
    const frame = SPINNER[Math.floor(tick / 2) % SPINNER.length]!;
    const secs = Math.floor(tick / 20);
    const lines: Line[] = [
      ...startHeader({ columns, rows }, opts.version ?? "", shrinkLabel(label, columns - 16), secs, !opts.color),
      [],
      ...progressLines(stages, frame, width),
      [],
      [muted(cancelling ? "cancelling: stopping tools, removing temp files (press again to leave now)" : `Esc / q / Ctrl-C cancels${opts.repoRoot ? "   r chooses another range" : ""}`)],
    ];
    return <Lines lines={lines} color={opts.color} />;
  }

  // ----- ready / busy -----
  const parts = headerParts(vm);
  const tabLabels = TABS.map((t) => {
    const n = tabCount(vm, t, rules.model);
    return n === undefined ? t : `${t} ${n}`;
  });
  // Too narrow for every name: the inactive panels shrink to their number (1-5 switch to them).
  const full = tabLabels.reduce((w, l, i) => w + l.length + (i > 0 ? 4 : 2), 0) + 2;
  const tabLine: Line = TABS.flatMap((t, i): Span[] => {
    const label = tabLabels[i]!;
    const shown = t === tab || full <= columns ? label : String(i + 1);
    return [...(i > 0 ? [muted("  ")] : []), t === tab ? { text: `[${shown}]`, bold: true, tone: "accent" as const } : muted(` ${shown} `)];
  });

  const chrome = 7;
  const bodyHeight = Math.max(3, rows - chrome);
  let body: { lines: Line[]; focus: number };
  if (mode === "help") {
    body = { lines: [[{ text: "Keys", bold: true }], ...HELP.map((h): Line => [{ text: h.key.padEnd(10), tone: "code" }, { text: h.label }])], focus: 0 };
  } else if (mode === "preview" && preview) {
    const b = previewBody(preview.n, preview.rule, preview.preview, width);
    body = { lines: b.lines, focus: preview.scroll + 1 };
  } else if (tab === "Rules") body = rulesBody(rules, rulesSel, rulesOpen, width, SPINNER[Math.floor(tick / 2) % SPINNER.length]!, rd?.canDraft === true);
  else body = tabBody(vm, tab, selected, expanded, width);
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
          : prompt
            ? prompt.kind === "accept" ? "y accept   n / Esc cancel" : "Enter submit   Esc cancel"
            : tab === "Rules"
              ? fitHints(["↑↓ move", "Enter expand", "a accept", "d dismiss", "D draft", "R mine again", "Tab panel"], ["? help", "q quit"], columns)
              : fitHints(["↑↓ move", "Enter expand", "Tab panel", "p preview", "r range", "u rerun", "R rules", "o open", "c copy"], ["? help", "q quit"], columns);

  return (
    <Box flexDirection="column" width={columns}>
      <LineView line={parts.main} color={opts.color} />
      <LineView line={target ? [muted(`${sanitize(shrinkLabel(label, columns - ` · ${vm.config} · aicek ${vm.version}`.length))} · ${vm.config} · aicek ${vm.version}`)] : parts.meta} color={opts.color} />
      <LineView line={[...tabLine, muted(more)]} color={opts.color} />
      <Lines lines={win.shown} color={opts.color} />
      <Text> </Text>
      {phase === "busy" ? (
        <Text {...(opts.color ? { color: "cyan" } : {})}>
          {SPINNER[Math.floor(tick / 2) % SPINNER.length]} {busyLabel}
        </Text>
      ) : prompt ? (
        <LineView line={promptLine(prompt, columns, status?.tone === "warn" ? status.text : undefined)} color={opts.color} />
      ) : status ? (
        <LineView line={[{ text: status.text, ...(status.tone !== "muted" ? { tone: status.tone } : { tone: "muted" as const }) }]} color={opts.color} />
      ) : (
        <Text> </Text>
      )}
      <LineView line={[muted(hints)]} color={opts.color} />
    </Box>
  );
}

/** The one-line prompt under the Rules panel. */
function promptLine(p: Prompt, columns: number, warn?: string): Line {
  if (p.kind === "accept") {
    const head = `Accept ${sanitize(p.id)} into aicek.yml? y/n`;
    const note = "  (a human approves it afterwards: GATE-001)";
    return [{ text: `Accept ${sanitize(p.id)} into aicek.yml? `, bold: true }, { text: "y/n", tone: "code" }, ...(head.length + note.length <= columns ? [muted(note)] : [])];
  }
  const w: Span[] = warn ? [{ text: `  ${warn}`, tone: "warn" }] : [];
  if (p.kind === "dismiss") return [{ text: `Dismiss ${sanitize(p.id)}, reason: `, bold: true }, { text: p.text }, { text: "▏", tone: "code" }, ...w];
  return [{ text: "Draft a rule (LLM, network), describe it: ", bold: true }, { text: p.text }, { text: "▏", tone: "code" }, ...w];
}
