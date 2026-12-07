import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { cls, PAGES, useNav, useProject, when, type PageId, type Params, type Viewing } from "../lib";
import GUIDE from "../../../docs/USER-GUIDE.md?raw";
import { headings, Markdown } from "../Markdown";
import { SETTINGS_TABS as SETTINGS_TAB_LIST } from "../../shared/nav";
import { DesignChat } from "../pages/DesignChat";
import { analyzeTarget, COMMANDS, matchNamed, parseInput, parseRun, parseWorkFilter, suggest, workId, type Named, type SlashCommand } from "./slash";
import "./assistant.css";

/**
 * The Assistant: a panel docked on the right (or full screen) that drives the app by typing.
 *
 * Slash commands run engine commands and navigation without any AI. The AI is used only when the
 * owner asks for it: a skill typed by name, or a plain question, which is shown with what will be
 * attached and sent only after "Ask AI". The panel shows no costs: the host writes each call's
 * provider, model, tokens and cost to its log, and AI calls lists them.
 *
 * Every question carries what the owner is looking at: the page, and the pipeline or work item it
 * has open (with that pipeline's settings, live state, recent work and AI calls attached), so
 * "this pipeline" needs no name. /analyze and /explain with nothing after them use it too.
 *
 * With a project chosen in the side menu, /status, /work, /needs and the figures sent with a
 * question or /analyze follow it, and a line under the header says so.
 */

interface EngineCommand {
  name: string;
  access: "read" | "write";
  summary: string;
}
interface Attach {
  cmd: string;
  args?: unknown;
}
interface Skill {
  name: string;
  summary: string;
  usage: string;
  source: "built-in" | "yours";
  kind: "ai" | "opens";
  data: Attach[];
  file?: string;
  problem?: string;
}
interface SkillList {
  folder: string;
  folderExists: boolean;
  skills: Skill[];
  problems: { file: string; error: string }[];
  providers: number;
  task: string;
}
interface Answer {
  text: string;
  provider: string;
  providerName: string;
  model: string | null;
  reason: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
  cacheReadTokens: number | null;
  cacheWriteTokens: number | null;
  costUsd: number | null;
  costSource: string;
  durationMs: number;
  callId: number | null;
  skill: string | null;
  attached: { cmd: string; args?: unknown; chars: number; truncated: boolean }[];
  /** The reference sent with it: the user guide, and the catalog parts for a pipeline question. */
  reference?: string[];
}
interface WorkItem {
  id: number;
  pipeline: string;
  stage: string;
  title: string;
  reason?: string | null;
  running?: boolean;
  updatedAt?: number;
}
interface Action {
  label: string;
  run(): void;
}

type Entry = { id: number } & (
  | { kind: "you"; text: string }
  | { kind: "note"; text: string; tone?: "bad" | "ok"; actions?: Action[]; ai?: boolean }
  | { kind: "result"; title: string; value: unknown; columns?: string[]; actions?: Action[] }
  | { kind: "work"; title: string; items: WorkItem[]; actions?: Action[] }
  | { kind: "help"; skills: Skill[]; one?: { usage: string; summary: string; detail?: string; ai: boolean } }
  | { kind: "skills"; list: SkillList }
  | { kind: "no-provider" }
  | { kind: "thinking"; label: string }
  | { kind: "ai"; answer: Answer }
);
type DistOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
type NewEntry = DistOmit<Entry, "id">;

type Pending = { type: "run"; cmd: string; args: Record<string, unknown>; summary: string } | { type: "ask"; text: string; skill?: string; attach: Attach[]; context?: string };

const SETTINGS_TABS = SETTINGS_TAB_LIST.map((t) => t.id as string);
const SCREENS: { name: string; page: PageId; params?: Params }[] = [
  { name: "Home", page: "overview" },
  { name: "Work", page: "work" },
  { name: "Needs you", page: "needs" },
  { name: "Pipelines", page: "pipelines" },
  { name: "Spend", page: "usage" },
  { name: "AI calls", page: "runs" },
  { name: "Settings", page: "settings" },
  { name: "Help", page: "help" },
];
const DAY = 24 * 3600_000;
const HINT = "Type / for commands, or ask a question. /help lists everything.";

class Failed extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

/** Calls an engine command, keeping the error's code (the page helper drops it). */
async function exec<T = unknown>(cmd: string, args?: unknown): Promise<T> {
  const r = await window.nightShift.call<T>(cmd, args);
  if (!r.ok) throw new Failed(r.error.code, r.error.message);
  return r.result;
}

/** The side panel's width: dragged by its left edge, kept per machine. */
const WIDTH_KEY = "ns.assistantWidth";
const DEFAULT_WIDTH = 380;
const MIN_WIDTH = 300;
const maxWidth = () => Math.max(MIN_WIDTH, window.innerWidth - 320);
const clampWidth = (w: number) => Math.round(Math.min(maxWidth(), Math.max(MIN_WIDTH, w)));
const storedWidth = () => {
  const w = Number(localStorage.getItem(WIDTH_KEY));
  return Number.isFinite(w) && w > 0 ? clampWidth(w) : DEFAULT_WIDTH;
};

/** Width state for the side panel, with handlers for the drag handle on its left edge. */
function usePanelWidth() {
  const [width, setWidth] = useState(storedWidth);
  const drag = useRef<{ x: number; w: number } | null>(null);
  const save = (w: number) => {
    if (w === DEFAULT_WIDTH) localStorage.removeItem(WIDTH_KEY);
    else localStorage.setItem(WIDTH_KEY, String(w));
  };
  // Keep it on screen when the window shrinks.
  useEffect(() => {
    const fit = () => setWidth((w) => clampWidth(w));
    window.addEventListener("resize", fit);
    return () => window.removeEventListener("resize", fit);
  }, []);
  const handle = {
    onPointerDown: (e: PointerEvent<HTMLDivElement>) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.currentTarget.setPointerCapture(e.pointerId);
      drag.current = { x: e.clientX, w: width };
      document.body.classList.add("as-resizing");
    },
    onPointerMove: (e: PointerEvent<HTMLDivElement>) => {
      if (!drag.current) return;
      setWidth(clampWidth(drag.current.w + drag.current.x - e.clientX));
    },
    onPointerUp: (e: PointerEvent<HTMLDivElement>) => {
      if (!drag.current) return;
      drag.current = null;
      e.currentTarget.releasePointerCapture(e.pointerId);
      document.body.classList.remove("as-resizing");
      setWidth((w) => (save(w), w));
    },
    onDoubleClick: () => {
      setWidth(DEFAULT_WIDTH);
      save(DEFAULT_WIDTH);
    },
    onKeyDown: (e: KeyboardEvent<HTMLDivElement>) => {
      const step = e.shiftKey ? 80 : 20;
      const d = e.key === "ArrowLeft" ? step : e.key === "ArrowRight" ? -step : 0;
      if (!d) return;
      e.preventDefault();
      const w = clampWidth(width + d);
      setWidth(w);
      save(w);
    },
  };
  return { width, handle };
}

const showArgs = (args: unknown) => (args && typeof args === "object" && Object.keys(args).length ? ` ${JSON.stringify(args)}` : "");

export function Assistant({ open, onClose, paused, viewing = null }: { open: boolean; onClose: () => void; paused: boolean; viewing?: Viewing | null }) {
  const nav = useNav();
  const project = useProject();
  const [entries, setEntries] = useState<Entry[]>([]);
  const [text, setText] = useState("");
  const [full, setFull] = useState(false);
  const { width, handle } = usePanelWidth();
  const [designing, setDesigning] = useState(false);
  const [pending, setPending] = useState<Pending | null>(null);
  const [skipConfirm, setSkipConfirm] = useState(false);
  const [dontAsk, setDontAsk] = useState(false);
  const [asking, setAsking] = useState(false);
  const [skills, setSkills] = useState<SkillList | null>(null);
  const [commands, setCommands] = useState<EngineCommand[]>([]);
  const [at, setAt] = useState(0);
  const [hidden, setHidden] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const log = useRef<HTMLDivElement>(null);
  const seq = useRef(0);
  /** What the AI is sent as the conversation so far. */
  const history = useRef<{ who: "you" | "ai"; text: string }[]>([]);
  /** What was typed, for the up arrow. */
  const typed = useRef<string[]>([]);
  const recall = useRef(-1);
  /** Bumped by /clear, so an answer on its way doesn't land in the new conversation. */
  const era = useRef(0);

  const add = useCallback((e: NewEntry) => {
    const id = ++seq.current;
    setEntries((xs) => [...xs, { ...e, id } as Entry]);
    return id;
  }, []);
  const drop = useCallback((id: number) => setEntries((xs) => xs.filter((x) => x.id !== id)), []);
  const note = useCallback((t: string, tone?: "bad" | "ok", actions?: Action[]) => void add({ kind: "note", text: t, tone, actions }), [add]);

  const loadSkills = useCallback(async () => {
    const s = await exec<SkillList>("assistant.skills");
    setSkills(s);
    return s;
  }, []);
  const loadCommands = useCallback(async () => {
    const c = await exec<EngineCommand[]>("app.commands");
    setCommands(c);
    return c;
  }, []);

  // Opening loads what completion needs (both are free reads) and puts the cursor in the box.
  useEffect(() => {
    if (!open) return;
    void loadSkills().catch(() => {});
    void loadCommands().catch(() => {});
    input.current?.focus();
  }, [open, loadSkills, loadCommands]);
  useEffect(() => {
    if (open && !designing) input.current?.focus();
  }, [open, designing, full]);
  useEffect(() => {
    const el = log.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [entries, pending, open]);

  const names = useMemo(
    () => [
      ...COMMANDS.map((c) => ({ name: c.name, usage: c.usage, summary: c.summary })),
      ...(skills?.skills ?? []).filter((s) => !COMMANDS.some((c) => c.name === s.name)).map((s) => ({ name: s.name, usage: s.usage, summary: s.summary, ai: s.kind === "ai" })),
    ],
    [skills],
  );
  const options = useMemo(() => (hidden ? [] : suggest(text, names, commands)), [hidden, text, names, commands]);
  useEffect(() => setAt(0), [text]);

  const go = (page: PageId, params?: Params) => nav.go(page, params);
  const openWork = (id: number): Action => ({ label: `Open #${id}`, run: () => go("work", { id: String(id) }) });

  const pipelines = () => exec<Named[]>("pipeline.list");
  /** One pipeline from what was typed; says so when none or several match. */
  const onePipeline = async (q: string, usage: string): Promise<Named | null> => {
    if (!q) {
      note(`Which pipeline? ${usage}`, "bad");
      return null;
    }
    const all = await pipelines();
    const hits = matchNamed(all, q);
    if (hits.length === 1) return hits[0]!;
    note(hits.length ? `"${q}" matches ${hits.map((p) => p.name).join(", ")}. Be more specific.` : all.length ? `No pipeline matches "${q}". There ${all.length === 1 ? "is" : "are"}: ${all.map((p) => p.name).join(", ")}.` : "There are no pipelines yet.", "bad");
    return null;
  };

  /**
   * A line for the AI saying which project the owner is looking at: some attached figures
   * (engine.summary, work.grid…) cover every project and can't be narrowed. Empty for all projects.
   */
  const projectContext = async () => {
    if (!project.id) return "";
    const ids = (await pipelines().catch(() => [] as Named[])).filter((p) => project.has(p.id)).map((p) => p.id);
    return `The owner is looking at the project "${project.name}" (its pipelines: ${ids.join(", ") || "none yet"}). Where the attached data covers every project, answer for these pipelines only.`;
  };

  /**
   * What the owner is looking at, for the AI: a line naming the page and what it has open, and the
   * read commands that describe it (a pipeline's settings, live state, recent work and AI calls; a
   * work item's details).
   */
  const pageContext = async (): Promise<{ attach: Attach[]; context: string }> => {
    const page = PAGES.find((x) => x.id === nav.page)?.label ?? nav.page;
    if (viewing?.pipeline) {
      const id = viewing.pipeline;
      const name = (await pipelines().catch(() => [] as Named[])).find((p) => p.id === id)?.name ?? id;
      const picked = viewing.step ? ` with the step "${viewing.step}" selected` : viewing.trigger ? ` with the trigger "${viewing.trigger}" selected` : "";
      return {
        attach: [{ cmd: "pipeline.show", args: { id } }, { cmd: "pipeline.live", args: { id } }, { cmd: "work.list", args: { pipeline: id, limit: 30 } }, { cmd: "runs.list", args: { pipeline: id, limit: 20 } }],
        context: `The owner is looking at the pipeline "${name}" (id ${id}) on its canvas${picked}. Its settings, live state, newest work items and latest AI calls are attached. "This pipeline", "it" and "here" mean this one unless they say otherwise.`,
      };
    }
    if (viewing?.work) {
      return {
        attach: [{ cmd: "work.show", args: { id: viewing.work } }],
        context: `The owner is looking at work item #${viewing.work} on the ${page} page; its details are attached. "This item" and "it" mean this one unless they say otherwise.`,
      };
    }
    return { attach: [], context: `The owner is on the ${page} page.` };
  };

  /** Sends one question to the AI and shows the answer with what was recorded for the call. */
  const askAi = async (q: { text: string; skill?: string; attach: Attach[]; context?: string }) => {
    if (asking) return note("The AI is still answering the last question.", "bad");
    const mine = era.current;
    const label = q.skill ? `/${q.skill}` : "your question";
    const waitId = add({ kind: "thinking", label: `Asking the AI about ${label}` });
    setAsking(true);
    try {
      const answer = await exec<Answer>("assistant.ask", { text: q.context ? `${q.text}\n\n${q.context}`.trim() : q.text, skill: q.skill, attach: q.attach, history: history.current.slice(-8), project: project.id ?? undefined });
      // The conversation was cleared while this was on its way.
      if (mine !== era.current) return;
      history.current.push({ who: "you", text: q.skill ? `/${q.skill} ${q.text}`.trim() : q.text }, { who: "ai", text: answer.text });
      add({ kind: "ai", answer });
    } catch (e) {
      if (mine !== era.current) return;
      if ((e as Failed).code === "no_provider") add({ kind: "no-provider" });
      else add({ kind: "note", ai: true, tone: "bad", text: (e as Error).message, actions: [{ label: "Open AI calls", run: () => go("runs") }] });
    } finally {
      drop(waitId);
      setAsking(false);
    }
  };

  const runEngine = async (cmd: string, args: Record<string, unknown>) => {
    const value = await exec(cmd, args);
    add({ kind: "result", title: `${cmd}${showArgs(args)}`, value });
  };

  const confirm = () => {
    const p = pending;
    if (!p) return;
    setPending(null);
    if (p.type === "run") void runEngine(p.cmd, p.args).catch((e) => note((e as Error).message, "bad"));
    else {
      if (dontAsk) setSkipConfirm(true);
      void askAi(p);
    }
  };
  const cancel = () => {
    if (!pending) return;
    note(pending.type === "run" ? "Not run." : "Not sent. Nothing was asked.");
    setPending(null);
  };

  const help = async (rest: string) => {
    const list = await loadSkills().catch(() => skills);
    const all = list?.skills ?? [];
    const q = rest.replace(/^\//, "").toLowerCase();
    if (!q) return void add({ kind: "help", skills: all });
    const c: SlashCommand | undefined = COMMANDS.find((x) => x.name === q);
    if (c) return void add({ kind: "help", skills: all, one: { usage: c.usage, summary: c.summary, detail: c.detail, ai: false } });
    const s = all.find((x) => x.name === q);
    if (s) {
      const detail = [
        s.kind === "ai" ? "Uses AI: one call, listed with its cost in AI calls." : "Opens a screen in the app; nothing is asked until you send a message there.",
        s.data.length ? `Attaches: ${s.data.map((d) => d.cmd).join(", ")}.` : "",
        s.file ? `Your skill, from ${s.file}.` : "",
        s.problem ? `It can't run as written: ${s.problem}` : "",
      ]
        .filter(Boolean)
        .join(" ");
      return void add({ kind: "help", skills: all, one: { usage: s.usage, summary: s.summary, detail, ai: s.kind === "ai" } });
    }
    const engine = (commands.length ? commands : await loadCommands()).find((x) => x.name.toLowerCase() === q);
    if (engine) return void add({ kind: "help", skills: all, one: { usage: `/run ${engine.name} [json]`, summary: engine.summary, detail: engine.access === "write" ? "It changes something, so /run asks you to confirm first." : "It only reads, so /run runs it straight away.", ai: false } });
    note(`Nothing is called "${rest}". /help lists the commands and skills.`, "bad");
  };

  const openByName = async (q: string) => {
    if (!q) return note("Open what? /open <name or work id>", "bad");
    const id = workId(q);
    if (id) {
      go("work", { id: String(id) });
      return note(`Opened work item #${id}.`);
    }
    const ok = <T,>(r: PromiseSettledResult<T[]>) => (r.status === "fulfilled" ? r.value : []);
    const [p, c, wk] = await Promise.allSettled([pipelines(), exec<Named[]>("connector.list"), exec<WorkItem[]>("work.list", { limit: 300 })]);
    const things: (Named & { what: string; open(): void })[] = [
      ...SCREENS.map((s) => ({ id: s.name, name: s.name, what: "screen", open: () => go(s.page, s.params) })),
      ...SETTINGS_TABS.map((t) => ({ id: t, name: `Settings: ${t}`, what: "settings", open: () => go("settings", { tab: t }) })),
      ...ok(p).map((x) => ({ id: x.id, name: x.name, what: "pipeline", open: () => go("pipelines", { id: x.id }) })),
      ...ok(c).map((x) => ({ id: x.id, name: x.name, what: "connector", open: () => go("settings", { tab: "connectors", id: x.id }) })),
      ...ok(wk).map((x) => ({ id: `#${x.id}`, name: x.title, what: `work · ${x.stage}`, open: () => go("work", { id: String(x.id) }) })),
    ];
    const hits = matchNamed(things, q);
    if (hits.length === 1) {
      hits[0]!.open();
      return note(`Opened ${hits[0]!.name} (${hits[0]!.what}).`);
    }
    if (!hits.length) return note(`Nothing matches "${q}".`, "bad");
    note(
      `${hits.length} things match "${q}"${hits.length > 12 ? "; here are the first 12" : ""}:`,
      undefined,
      hits.slice(0, 12).map((h) => ({ label: `${h.name} (${h.what})`, run: h.open })),
    );
  };

  const work = async (rest: string) => {
    if (!rest) {
      go("work");
      return note("Opened Work.");
    }
    const id = workId(rest);
    if (id) {
      go("work", { id: String(id) });
      return note(`Opened work item #${id}.`);
    }
    const f = parseWorkFilter(rest);
    let pipeline: Named | null = null;
    if (f.pipeline) {
      pipeline = await onePipeline(f.pipeline, "/work [stage] [active] [pipeline]");
      if (!pipeline) return;
    }
    // A pipeline named outright is listed whatever its project; otherwise the chosen project's work only.
    const scoped = !!project.id && !pipeline;
    const found = await exec<WorkItem[]>("work.list", { stage: f.stage, active: f.active, pipeline: pipeline?.id, limit: scoped ? 500 : 50 });
    const items = scoped ? found.filter((w) => project.has(w.pipeline)).slice(0, 50) : found;
    const what = [f.active ? "active" : "", f.stage ?? "", pipeline ? `in ${pipeline.name}` : scoped ? `in ${project.name}` : ""].filter(Boolean).join(" ");
    add({
      kind: "work",
      title: `${items.length === 50 ? "The newest 50" : items.length} work item${items.length === 1 ? "" : "s"}${what ? `: ${what}` : ""}`,
      items,
      actions: [{ label: "Open in Work", run: () => go("work", { stage: f.stage, pipeline: pipeline?.id, active: f.active ? "1" : undefined }) }],
    });
  };

  const status = async () => {
    const [app, all, problems, needs] = await Promise.all([
      exec<{ version: string; paused: boolean; uptimeSec: number }>("app.status"),
      exec<{ active: { pipeline: string; stage: string; n: number }[]; needsYou: number; paused: boolean }>("engine.summary"),
      exec<{ key: string; text: string }[]>("engine.attention"),
      // The summary's "needs you" is one figure for the whole app; a project's is counted from the list.
      project.id ? exec<{ pipeline?: string }[]>("needs.list") : null,
    ]);
    const summary = needs ? { ...all, active: all.active.filter((r) => project.has(r.pipeline)), needsYou: needs.filter((n) => project.has(n.pipeline)).length } : all;
    // An intake's trouble belongs to its pipeline; the rest (providers, models, budgets) is shared.
    const attention = project.id ? problems.filter((a) => !a.key.startsWith("intake:") || project.has(a.key.split(":")[1])) : problems;
    const active = summary.active.reduce((n, r) => n + r.n, 0);
    add({
      kind: "result",
      title: "Status",
      value: {
        ...(project.id ? { project: project.name } : {}),
        state: summary.paused ? "Paused: no new work starts" : "Running",
        "active work": active,
        "needs you": summary.needsYou,
        problems: attention.length ? attention.map((a) => a.text) : "none",
        version: app.version,
      },
      actions: [...(summary.needsYou ? [{ label: "Open Needs you", run: () => go("needs") }] : []), ...(active ? [{ label: "List active work", run: () => void submit("/work active") }] : [])],
    });
    if (summary.active.length) add({ kind: "result", title: `Active work by pipeline and stage${project.id ? ` in ${project.name}` : ""}`, value: summary.active, columns: ["pipeline", "stage", "n"] });
  };

  /** A built-in or owner skill typed by name. */
  const runSkill = async (s: Skill, rest: string) => {
    if (s.name === "design-pipeline") {
      setDesigning(true);
      setFull(true);
      return note("Opened the pipeline designer. It asks nothing until you send it a message; its AI calls are listed under Spend.");
    }
    if (s.name === "script-connector") {
      go("settings", { tab: "connectors", add: "script" });
      return note("Opened the script connector setup in Settings.");
    }
    if (s.problem) return note(`/${s.name} can't run: ${s.problem}`, "bad", s.file ? [{ label: "Open the skills folder", run: () => void exec("assistant.open-skills").catch(() => {}) }] : undefined);
    if ((await loadSkills().catch(() => skills))?.providers === 0) return void add({ kind: "no-provider" });
    const now = Date.now();
    const tz = -new Date().getTimezoneOffset();
    let attach: Attach[] = [];
    let question = rest;
    let context = "";
    if (s.name === "explain") {
      // No id typed: the work item on screen, and all of what was typed is the question.
      const typedId = workId(rest.split(/\s+/)[0] ?? "");
      const id = typedId ?? viewing?.work ?? null;
      if (!id) return note("Which work item? /explain <work id>", "bad");
      attach = [{ cmd: "work.show", args: { id } }];
      question = typedId ? rest.split(/\s+/).slice(1).join(" ") : rest;
    } else if (s.name === "analyze") {
      const typed = analyzeTarget(rest);
      // Nothing named: the pipeline or work item on screen, if there is one.
      const t = typed.kind === "overview" && viewing?.pipeline ? ({ kind: "pipeline", name: viewing.pipeline } as const) : typed.kind === "overview" && viewing?.work ? ({ kind: "work", id: viewing.work } as const) : typed;
      question = "";
      if (t.kind === "spend") {
        const range = { from: now - 30 * DAY, to: now, tzOffsetMin: tz, project: project.id ?? undefined };
        attach = [{ cmd: "usage.summary", args: { ...range, by: "pipeline", compare: "previous" } }, { cmd: "usage.summary", args: { ...range, by: "model" } }, { cmd: "usage.summary", args: { ...range, by: "worker" } }, { cmd: "budgets.list" }];
        question = "This is the last 30 days of spend, broken down by pipeline, by model and by step, with the budgets.";
        context = await projectContext();
        if (context) context += " The spend figures are already this project's; the budgets are everyone's.";
      } else if (t.kind === "work") {
        attach = [{ cmd: "work.show", args: { id: t.id } }];
        question = `This is work item #${t.id}.`;
      } else if (t.kind === "pipeline") {
        const p = await onePipeline(t.name, '/analyze [pipeline | work id | "spend"]');
        if (!p) return;
        attach = [{ cmd: "pipeline.show", args: { id: p.id } }, { cmd: "pipeline.live", args: { id: p.id } }, { cmd: "work.list", args: { pipeline: p.id, limit: 60 } }, { cmd: "runs.list", args: { pipeline: p.id, limit: 40 } }, { cmd: "engine.attention" }];
        question = `This is the pipeline "${p.name}": its settings, time and cost per stage, its newest work items and its latest AI calls.`;
      } else {
        attach = [{ cmd: "work.grid" }, { cmd: "engine.attention" }, { cmd: "usage.summary", args: { from: now - 7 * DAY, to: now, by: "pipeline", tzOffsetMin: tz, project: project.id ?? undefined } }];
        question = "This is everything at a glance: work by pipeline and stage, current problems, and the last 7 days of spend by pipeline.";
        context = await projectContext();
        if (context) context += " The spend figures are already this project's.";
      }
    }
    await askAi({ text: question, skill: s.name, attach, context: context || undefined });
  };

  /** A plain question: shown with what will be attached, and sent only when confirmed. */
  const question = async (q: string) => {
    const list = await loadSkills().catch(() => skills);
    if (list && list.providers === 0) return void add({ kind: "no-provider" });
    const ids = [...new Set([...q.matchAll(/#(\d{1,9})\b/g)].map((m) => Number(m[1])))].filter((n) => n > 0).slice(0, 2);
    const here = await pageContext();
    const shown = new Set(here.attach.filter((a) => a.cmd === "work.show").map((a) => (a.args as { id: number }).id));
    const attach: Attach[] = [...here.attach, { cmd: "engine.summary" }, { cmd: "engine.attention" }, ...ids.filter((id) => !shown.has(id)).map((id) => ({ cmd: "work.show", args: { id } }))];
    const context = [here.context, await projectContext()].filter(Boolean).join(" ") || undefined;
    if (skipConfirm) return askAi({ text: q, attach, context });
    setDontAsk(false);
    setPending({ type: "ask", text: q, attach, context });
  };

  const slash = async (name: string, rest: string) => {
    switch (name) {
      case "":
      case "help":
        return help(name ? rest : "");
      case "home":
        go("overview");
        return note("Opened Home.");
      case "work":
        return work(rest);
      case "pipelines": {
        if (!rest) {
          go("pipelines");
          return note("Opened Pipelines.");
        }
        const p = await onePipeline(rest, "/pipelines [name]");
        if (!p) return;
        go("pipelines", { id: p.id });
        return note(`Opened the pipeline ${p.name}.`);
      }
      case "spend":
        go("usage");
        return note("Opened Spend.");
      case "guide": {
        if (!rest) {
          go("help");
          return note("Opened Help.");
        }
        const t = rest.toLowerCase();
        const all = headings(GUIDE).filter((h) => h.level > 1);
        const h = all.find((x) => x.text.toLowerCase() === t) ?? all.find((x) => x.text.toLowerCase().startsWith(t)) ?? all.find((x) => x.text.toLowerCase().includes(t));
        if (!h) {
          go("help");
          return note(`The guide has no heading about "${rest}"; opened Help, where you can search it.`);
        }
        go("help", { section: h.id });
        return note(`Opened Help at "${h.text}".`);
      }
      case "settings": {
        const tab = rest ? SETTINGS_TABS.find((t) => t.startsWith(rest.toLowerCase())) : undefined;
        if (rest && !tab) return note(`Settings has no "${rest}" tab. Its tabs: ${SETTINGS_TABS.join(", ")}.`, "bad");
        go("settings", tab ? { tab } : undefined);
        return note(tab ? `Opened Settings: ${tab}.` : "Opened Settings.");
      }
      case "open":
        return openByName(rest);
      case "status":
        return status();
      case "needs": {
        const value = (await exec<{ pipeline?: string }[]>("needs.list")).filter((n) => project.has(n.pipeline));
        const where = project.id ? ` in ${project.name}` : "";
        return void add({ kind: "result", title: value.length ? `${value.length} waiting for you${where}` : `Nothing is waiting for you${where}`, value, columns: ["id", "work_id", "workTitle", "pipeline", "kind", "question"], actions: value.length ? [{ label: "Open Needs you", run: () => go("needs") }] : undefined });
      }
      case "commands": {
        const q = rest.toLowerCase();
        const all = (await loadCommands()).filter((c) => !q || `${c.name} ${c.summary}`.toLowerCase().includes(q));
        return void add({ kind: "result", title: `${all.length} engine command${all.length === 1 ? "" : "s"}${q ? ` matching "${rest}"` : ""} (run one with /run <command> [json])`, value: all.map((c) => ({ command: c.name, changes: c.access === "write" ? "yes" : "", summary: c.summary })) });
      }
      case "pause":
        if (paused) return note("Everything is already paused.");
        await exec("app.pause");
        return note("Paused: no new work starts anywhere. Running steps finish. /resume lifts it.", "ok");
      case "resume":
        if (!paused) return note("Nothing is paused.");
        await exec("app.resume");
        return note("Resumed.", "ok");
      case "start":
      case "stop": {
        const p = await onePipeline(rest, `/${name} <pipeline>`);
        if (!p) return;
        await exec(name === "start" ? "pipeline.start" : "pipeline.stop", { id: p.id });
        return note(name === "start" ? `Started ${p.name}: it now takes in and works by itself.${paused ? " Everything is paused, though, so nothing starts until you /resume." : ""}` : `Stopped ${p.name}: nothing new starts in it. Steps already running finish.`, "ok", [{ label: `Open ${p.name}`, run: () => go("pipelines", { id: p.id }) }]);
      }
      case "check": {
        const p = await onePipeline(rest, "/check <pipeline>");
        if (!p) return;
        const r = await exec<{ new: number }>("pipeline.check-now", { id: p.id });
        return note(`Checked ${p.name}: ${r.new ? `${r.new} new item${r.new === 1 ? "" : "s"}` : "nothing new"}.`, "ok", r.new ? [{ label: "List its work", run: () => void submit(`/work ${p.id}`) }] : undefined);
      }
      case "retry": {
        const id = workId(rest);
        if (!id) return note("Which work item? /retry <work id>", "bad");
        await exec("work.retry", { id });
        return note(`Retrying #${id}.`, "ok", [openWork(id)]);
      }
      case "run": {
        const r = parseRun(rest);
        if ("error" in r) return note(r.error, "bad");
        const known = (commands.length ? commands : await loadCommands()).find((c) => c.name === r.cmd);
        if (!known) return note(`There is no command "${r.cmd}". /commands lists them.`, "bad");
        // Only a command known to read runs without asking.
        if (known.access === "read") return runEngine(r.cmd, r.args);
        return setPending({ type: "run", cmd: r.cmd, args: r.args, summary: known.summary });
      }
      case "skills":
        return void add({ kind: "skills", list: await loadSkills() });
      case "clear":
        era.current++;
        history.current = [];
        setEntries([]);
        setPending(null);
        return;
      default: {
        // Read again, so a skill file saved a moment ago is found.
        const s = (await loadSkills().catch(() => skills))?.skills.find((x) => x.name === name);
        if (s) return runSkill(s, rest);
        return note(`There is no /${name}. /help lists the commands and skills.`, "bad");
      }
    }
  };

  const submit = async (raw: string) => {
    const p = parseInput(raw);
    if (p.kind === "empty") return;
    if (pending) setPending(null);
    if (designing) setDesigning(false);
    if (typed.current.at(-1) !== raw.trim()) typed.current.push(raw.trim());
    recall.current = -1;
    // /clear leaves nothing behind, not even itself.
    if (!(p.kind === "slash" && p.name === "clear")) add({ kind: "you", text: raw.trim() });
    try {
      if (p.kind === "question") await question(p.text);
      else await slash(p.name, p.rest);
    } catch (e) {
      note((e as Error).message, "bad");
    }
  };

  const send = (value: string) => {
    setText("");
    setHidden(false);
    void submit(value);
  };

  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (options.length) {
      const pick = options[Math.min(at, options.length - 1)]!;
      if (e.key === "ArrowDown") return (e.preventDefault(), setAt((a) => (a + 1) % options.length));
      if (e.key === "ArrowUp") return (e.preventDefault(), setAt((a) => (a - 1 + options.length) % options.length));
      if (e.key === "Tab" && !e.shiftKey) return (e.preventDefault(), setText(pick.text));
      if (e.key === "Enter" && pick.text.trim() !== text.trim()) {
        // Enter on a half-typed name only completes it; the next Enter runs it.
        e.preventDefault();
        setText(pick.text);
        return;
      }
    } else if (e.key === "ArrowUp" || e.key === "ArrowDown") {
      const all = typed.current;
      if (!all.length || (text && recall.current < 0)) return;
      e.preventDefault();
      const next = e.key === "ArrowUp" ? (recall.current < 0 ? all.length - 1 : Math.max(0, recall.current - 1)) : recall.current < 0 ? -1 : recall.current + 1;
      recall.current = next >= all.length ? -1 : next;
      setText(recall.current < 0 ? "" : all[recall.current]!);
      setHidden(true);
      return;
    }
    if (e.key === "Enter") {
      e.preventDefault();
      if (!text.trim()) {
        if (pending) confirm();
        return;
      }
      send(text);
    }
  };

  // Escape backs out one step at a time: the completion list, a waiting confirm, then the panel.
  const onEscape = (e: KeyboardEvent) => {
    if (e.key !== "Escape") return;
    e.stopPropagation();
    if (options.length) setHidden(true);
    else if (pending) cancel();
    else onClose();
  };

  if (!open) return null;
  return (
    <aside className={cls("assistant", full && "full")} style={full ? undefined : { width }} data-testid="assistant" aria-label="Assistant" onKeyDown={onEscape}>
      {!full && (
        <div
          className="as-resize"
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize the Assistant"
          aria-valuenow={width}
          aria-valuemin={MIN_WIDTH}
          tabIndex={0}
          title="Drag to resize (double-click for the default width)"
          data-testid="assistant-resize"
          {...handle}
        />
      )}
      <header className="as-head">
        <h2>Assistant</h2>
        <span className="grow" />
        <button className="ghost small" data-testid="assistant-expand" aria-pressed={full} onClick={() => setFull((f) => !f)} title={full ? "Back to the side panel" : "Use the whole window"}>
          {full ? "Side panel" : "Full screen"}
        </button>
        <button className="ghost" data-testid="assistant-close" aria-label="Close the Assistant" title="Close (Esc)" onClick={onClose}>
          ✕
        </button>
      </header>
      {project.id && (
        <p className="as-project small dim" data-testid="assistant-project" title="Chosen in the side menu. /status, /work, /needs and the figures sent with a question follow it; a pipeline you name is used whatever its project.">
          Looking at {project.name}
        </p>
      )}

      {designing ? (
        <div className="as-log as-design" data-testid="assistant-log">
          <DesignChat
            onBack={() => setDesigning(false)}
            onOpen={(id) => {
              setDesigning(false);
              setFull(false);
              go("pipelines", { id });
            }}
          />
        </div>
      ) : (
        <div className="as-log" ref={log} data-testid="assistant-log" role="log" aria-live="polite" aria-label="Conversation">
          {entries.length === 0 && !pending && (
            <p className="dim small as-hint" data-testid="assistant-hint">
              {HINT}
            </p>
          )}
          {entries.map((e) => (
            <EntryView key={e.id} e={e} onType={(t) => (setText(t), setHidden(false), input.current?.focus())} onProviders={() => go("settings", { tab: "providers" })} onCalls={() => go("runs")} onWork={(id) => go("work", { id: String(id) })} onFolder={() => void exec("assistant.open-skills").catch((err) => note((err as Error).message, "bad"))} />
          ))}
          {pending && (
            <div className="as-confirm" data-testid="assistant-confirm" role="group" aria-label={pending.type === "run" ? "Confirm the command" : "Confirm asking the AI"}>
              {pending.type === "run" ? (
                <>
                  <div className="as-meta">this changes something · no AI · waiting for you</div>
                  <div className="mono as-wrap">
                    {pending.cmd}
                    {showArgs(pending.args)}
                  </div>
                  <div className="small dim">{pending.summary}</div>
                </>
              ) : (
                <>
                  <div className="as-meta">a question for the AI · costs one AI call · not sent yet</div>
                  <div className="as-wrap">{pending.text}</div>
                  <div className="small dim">
                    Sent with: <span className="mono">{pending.attach.map((a) => `${a.cmd}${showArgs(a.args)}`).join(", ") || "nothing"}</span>
                    {history.current.length > 0 && " and this conversation so far"}
                    {pending.context && ", and a note of what you're looking at"}, plus the user guide (Help) as its reference. The AI can read these and change nothing.
                  </div>
                </>
              )}
              <div className="row">
                <button className="primary" data-testid="assistant-confirm-yes" onClick={() => (confirm(), input.current?.focus())}>
                  {pending.type === "run" ? "Run it" : "Ask AI"}
                </button>
                <button data-testid="assistant-confirm-no" onClick={() => (cancel(), input.current?.focus())}>
                  Cancel
                </button>
                <span className="small dim">Enter confirms · Esc cancels</span>
                {pending.type === "ask" && (
                  <label className="small as-check">
                    <input type="checkbox" checked={dontAsk} onChange={(e) => setDontAsk(e.target.checked)} data-testid="assistant-dont-ask" /> Don't ask again this session
                  </label>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      <div className="as-compose">
        {options.length > 0 && (
          <ul className="as-options" role="listbox" id="assistant-options" aria-label="Matching commands" data-testid="assistant-options">
            {options.map((o, i) => (
              <li
                key={o.text}
                id={`assistant-option-${i}`}
                role="option"
                aria-selected={i === at}
                className={cls(i === at && "on")}
                onMouseEnter={() => setAt(i)}
                onMouseDown={(ev) => {
                  ev.preventDefault();
                  setText(o.text);
                  input.current?.focus();
                }}
              >
                <span className="mono">{o.label}</span>
                <span className="small dim grow">{o.summary}</span>
                {o.ai && <span className="badge accent">uses AI</span>}
              </li>
            ))}
          </ul>
        )}
        <label htmlFor="assistant-input" className="as-sr">
          Message or /command
        </label>
        <input
          id="assistant-input"
          ref={input}
          className="mono"
          data-testid="assistant-input"
          type="text"
          autoComplete="off"
          spellCheck={false}
          placeholder={designing ? "Type a /command to leave the designer" : pending ? "Enter confirms, Esc cancels" : "Ask a question, or type /"}
          role="combobox"
          aria-expanded={options.length > 0}
          aria-controls="assistant-options"
          aria-autocomplete="list"
          aria-activedescendant={options.length ? `assistant-option-${Math.min(at, options.length - 1)}` : undefined}
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            setHidden(false);
            recall.current = -1;
          }}
          onKeyDown={onKey}
        />
      </div>
    </aside>
  );
}

function Actions({ actions }: { actions?: Action[] }) {
  if (!actions?.length) return null;
  return (
    <div className="row as-actions">
      {actions.map((a, i) => (
        <button key={i} className="small" onClick={a.run}>
          {a.label}
        </button>
      ))}
    </div>
  );
}

const FREE = <div className="as-meta as-free">command · no AI · free</div>;

function EntryView({ e, onType, onProviders, onCalls, onWork, onFolder }: { e: Entry; onType(text: string): void; onProviders(): void; onCalls(): void; onWork(id: number): void; onFolder(): void }) {
  switch (e.kind) {
    case "you":
      return (
        <div className="as-you" data-testid="assistant-you">
          <span className={e.text.startsWith("/") ? "mono" : undefined}>{e.text}</span>
        </div>
      );
    case "note":
      return (
        <div className="as-entry" data-testid="assistant-note">
          {e.ai ? <div className="as-meta">AI · no answer · AI calls shows anything that was recorded</div> : FREE}
          <div className={cls("as-wrap", e.tone === "bad" && "bad", e.tone === "ok" && "ok-text")} role={e.tone === "bad" ? "alert" : undefined}>
            {e.text}
          </div>
          <Actions actions={e.actions} />
        </div>
      );
    case "result":
      return (
        <div className="as-entry" data-testid="assistant-result">
          {FREE}
          <div className="small dim as-wrap">{e.title}</div>
          <Result value={e.value} columns={e.columns} />
          <Actions actions={e.actions} />
        </div>
      );
    case "work":
      return (
        <div className="as-entry" data-testid="assistant-result">
          {FREE}
          <div className="small dim">{e.title}</div>
          {e.items.length > 0 && (
            <div className="as-scroll">
              <table className="list as-table">
                <thead>
                  <tr>
                    <th>#</th>
                    <th>Title</th>
                    <th>Pipeline</th>
                    <th>Stage</th>
                    <th>Updated</th>
                  </tr>
                </thead>
                <tbody>
                  {e.items.map((w) => (
                    <tr key={w.id}>
                      <td className="mono">
                        <button className="link" onClick={() => onWork(w.id)} title="Open this item in Work">
                          #{w.id}
                        </button>
                      </td>
                      <td title={w.reason ?? undefined}>{w.title}</td>
                      <td className="dim">{w.pipeline}</td>
                      <td>
                        <span className={cls("badge", w.stage === "failed" && "bad", w.stage === "needs_you" && "amber", w.stage === "done" && "ok")}>{w.stage.replace("_", " ")}</span>
                        {w.running && <span className="small dim"> running</span>}
                      </td>
                      <td className="dim small">{w.updatedAt ? when(w.updatedAt) : ""}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <Raw value={e.items} />
          <Actions actions={e.actions} />
        </div>
      );
    case "help":
      return (
        <div className="as-entry" data-testid="assistant-help">
          {FREE}
          {e.one ? (
            <div className="as-card">
              <div className="mono">{e.one.usage}</div>
              <div>{e.one.summary}</div>
              {e.one.detail && <div className="small dim">{e.one.detail}</div>}
              {e.one.ai && <div className="small dim">It uses AI only when you run it.</div>}
            </div>
          ) : (
            <div className="as-card as-help">
              {(["Go to", "Look", "Do", "Assistant"] as const).map((g) => (
                <HelpGroup key={g} title={`${g} · no AI`} rows={COMMANDS.filter((c) => c.group === g)} onType={onType} />
              ))}
              <HelpGroup title="Skills · use AI when you run them" rows={e.skills.filter((s) => s.source === "built-in")} onType={onType} />
              {e.skills.some((s) => s.source === "yours") && <HelpGroup title="Your skills · use AI" rows={e.skills.filter((s) => s.source === "yours")} onType={onType} />}
              <div className="small dim">
                Anything else you type is a question for the AI, sent only after you confirm. <span className="mono">/help &lt;name&gt;</span> explains one command.
              </div>
            </div>
          )}
        </div>
      );
    case "skills":
      return (
        <div className="as-entry" data-testid="assistant-skills">
          {FREE}
          <div className="as-card as-help">
            <HelpGroup title="Built-in skills" rows={e.list.skills.filter((s) => s.source === "built-in")} onType={onType} />
            <HelpGroup title="Your skills" rows={e.list.skills.filter((s) => s.source === "yours")} onType={onType} empty="None yet." />
            {e.list.skills
              .filter((s) => s.problem)
              .map((s) => (
                <div key={s.name} className="small bad as-wrap">
                  /{s.name} can't run: {s.problem}
                </div>
              ))}
            {e.list.skills
              .filter((s) => COMMANDS.some((c) => c.name === s.name))
              .map((s) => (
                <div key={s.name} className="small bad as-wrap">
                  /{s.name} is already a command, so your skill of that name can't be typed. Give it another name.
                </div>
              ))}
            {e.list.problems.map((p) => (
              <div key={p.file} className="small bad as-wrap">
                <span className="mono">{p.file}</span> isn't a skill: {p.error}.
              </div>
            ))}
            <div className="small dim as-wrap">
              A skill of yours is a folder in <span className="mono">{e.list.folder}</span> holding a <span className="mono">SKILL.md</span>, the standard skill format, so the same folder also works in Claude Code or Codex: front matter with <span className="mono">name</span> and <span className="mono">description</span>, then the instructions. Optionally, <span className="mono">metadata.night-shift-data</span> lists read commands whose results go with the question (with <span className="mono">name=value</span> arguments). Here it runs as{" "}
              <span className="mono">/name [question]</span>, makes one AI call, and can change nothing.
            </div>
            <pre className="code as-code">{SKILL_EXAMPLE}</pre>
            <div className="row">
              <button data-testid="assistant-open-skills" onClick={onFolder}>
                Open the skills folder
              </button>
            </div>
          </div>
        </div>
      );
    case "no-provider":
      return (
        <div className="as-entry" data-testid="assistant-no-provider" role="alert">
          <div className="as-meta">not sent · nothing was asked</div>
          <div>No AI provider is set up, so there is nothing to ask. Slash commands work without one.</div>
          <div className="row as-actions">
            <button className="link" onClick={onProviders}>
              Settings → AI Providers
            </button>
          </div>
        </div>
      );
    case "thinking":
      return (
        <div className="as-entry dim small" role="status" data-testid="assistant-thinking">
          <span className="spinner" aria-hidden="true" /> {e.label}…
        </div>
      );
    case "ai": {
      const a = e.answer;
      return (
        <div className="as-entry" data-testid="assistant-answer">
          <Markdown className="as-answer as-md" text={a.text} breaks />
          <div className="small dim as-wrap">
            Sent with: <span className="mono">{[...a.attached.map((x) => `${x.cmd}${x.truncated ? " (cut short)" : ""}`), ...(a.reference ?? [])].join(", ") || "nothing"}</span> ·{" "}
            <button className="link small" onClick={onCalls}>
              AI calls
            </button>
          </div>
        </div>
      );
    }
  }
}

const SKILL_EXAMPLE = `weekly-report/SKILL.md

---
name: weekly-report
description: A summary of the week for the team
metadata:
  night-shift-data: engine.summary; usage.summary; work.list stage=failed
---
Write a short summary of this week for the team: what was
done, what failed and why, and what it cost.`;

function HelpGroup({ title, rows, onType, empty }: { title: string; rows: { name: string; usage: string; summary: string }[]; onType(text: string): void; empty?: string }) {
  if (!rows.length && !empty) return null;
  return (
    <div className="as-group">
      <div className="cap">{title}</div>
      {rows.length === 0 && <div className="small dim">{empty}</div>}
      {rows.map((r) => (
        <button key={r.name} className="ghost as-help-row" title="Put it in the box" onClick={() => onType(`/${r.name}${/[<[]/.test(r.usage) ? " " : ""}`)}>
          <span className="mono">{r.usage}</span>
          <span className="small dim">{r.summary}</span>
        </button>
      ))}
    </div>
  );
}

const MAX_ROWS = 50;
const MAX_COLS = 7;
const isPlain = (v: unknown) => v === null || ["string", "number", "boolean"].includes(typeof v);
const isTime = (k: string, v: unknown) => typeof v === "number" && v > 1e11 && v < 1e13 && /(^at$|At$|_at$|Since$|^until$|^from$|^to$)/.test(k);

function cell(k: string, v: unknown): ReactNode {
  if (v === null || v === undefined || v === "") return <span className="dim">–</span>;
  if (isTime(k, v)) return when(v as number);
  if (typeof v === "boolean") return v ? "yes" : "no";
  if (typeof v === "object") {
    const s = JSON.stringify(v);
    return (
      <span className="mono small" title={s.length > 160 ? s.slice(0, 2000) : undefined}>
        {s.length > 160 ? `${s.slice(0, 160)}…` : s}
      </span>
    );
  }
  const s = String(v);
  return s.length > 240 ? <span title={s.slice(0, 2000)}>{s.slice(0, 240)}…</span> : s;
}

/** A command's result, readably: a table for a list, name and value lines for an object. */
function Result({ value, columns }: { value: unknown; columns?: string[] }) {
  let body: ReactNode;
  if (value === null || value === undefined) body = <div>Done.</div>;
  else if (Array.isArray(value)) {
    if (!value.length) body = <div className="dim">Nothing to list.</div>;
    else if (value.every((r) => r && typeof r === "object" && !Array.isArray(r))) {
      const rows = value as Record<string, unknown>[];
      const seen = [...new Set(rows.slice(0, 20).flatMap((r) => Object.keys(r)))];
      const wanted = columns?.filter((c) => seen.includes(c)) ?? [];
      const cols = (wanted.length ? wanted : seen.filter((k) => rows.slice(0, 20).some((r) => r[k] !== null && r[k] !== undefined && isPlain(r[k])))).slice(0, MAX_COLS);
      const shown = cols.length ? cols : seen.slice(0, MAX_COLS);
      body = (
        <>
          <div className="as-scroll">
            <table className="list as-table">
              <thead>
                <tr>
                  {shown.map((c) => (
                    <th key={c}>{c}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.slice(0, MAX_ROWS).map((r, i) => (
                  <tr key={i}>
                    {shown.map((c) => (
                      <td key={c}>{cell(c, r[c])}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {(rows.length > MAX_ROWS || shown.length < seen.length) && (
            <div className="small dim">
              {rows.length > MAX_ROWS ? `The first ${MAX_ROWS} of ${rows.length} rows. ` : ""}
              {shown.length < seen.length ? "More fields are in the raw JSON." : ""}
            </div>
          )}
        </>
      );
    } else
      body = (
        <ul className="as-list">
          {value.slice(0, MAX_ROWS).map((v, i) => (
            <li key={i}>{cell("", v)}</li>
          ))}
        </ul>
      );
  } else if (typeof value === "object") {
    const pairs = Object.entries(value as Record<string, unknown>);
    body = pairs.length ? (
      <dl className="kv as-kv">
        {pairs.map(([k, v]) => (
          <div key={k} className="as-pair">
            <dt className="dim">{k}</dt>
            <dd>
              {Array.isArray(v) && v.length > 0 && v.every(isPlain) ? (
                <ul className="as-list">
                  {v.slice(0, 20).map((x, i) => (
                    <li key={i}>{cell(k, x)}</li>
                  ))}
                </ul>
              ) : (
                cell(k, v)
              )}
            </dd>
          </div>
        ))}
      </dl>
    ) : (
      <div>Done.</div>
    );
  } else body = <div className="as-wrap">{String(value)}</div>;
  return (
    <>
      {body}
      <Raw value={value} />
    </>
  );
}

/** The raw JSON, one click away. */
function Raw({ value }: { value: unknown }) {
  const [open, setOpen] = useState(false);
  if (value === null || value === undefined) return null;
  const json = open ? JSON.stringify(value, null, 2) : "";
  return (
    <div>
      <button className="link small" aria-expanded={open} onClick={() => setOpen((o) => !o)} data-testid="assistant-raw">
        {open ? "Hide raw JSON" : "Raw JSON"}
      </button>
      {open && <pre className="code as-code">{json.length > 200_000 ? `${json.slice(0, 200_000)}\n… (cut)` : json}</pre>}
    </div>
  );
}
