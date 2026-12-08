import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { cls, fingerprint, offerChange, PAGES, pipelineEditor, useNav, useProject, when, type PageId, type Params, type Viewing } from "../lib";
import GUIDE from "../../../docs/USER-GUIDE.md?raw";
import { headings, Markdown } from "../Markdown";
import { SETTINGS_TABS as SETTINGS_TAB_LIST } from "../../shared/nav";
import { DesignChat } from "../pages/DesignChat";
import { analyzeTarget, COMMANDS, matchNamed, parseInput, parseRun, parseWorkFilter, suggest, workId, type Named, type SlashCommand } from "./slash";
import "./assistant.css";

/**
 * The Assistant: a panel docked on the right (or full screen) that drives the app by typing.
 *
 * Slash commands run engine commands and navigation without any AI. Anything else typed is a
 * question for the AI, sent straight away (one AI call); a skill typed by name is one too. The panel
 * shows no costs: the host writes each call's provider, model, tokens and cost to its log, and AI
 * calls lists them.
 *
 * Every conversation is saved as it goes (assistant.session-save), so History can reopen, archive
 * or delete it. /clear and New start a new one; the old one stays in History.
 *
 * Ctrl+Enter sends, Shift+Enter starts a new line, and Enter alone does nothing. Tab completes a
 * /command.
 *
 * Every question carries what the owner is looking at: the page, and the pipeline or work item it
 * has open (with that pipeline's settings, live state, recent work and AI calls attached), so
 * "this pipeline" needs no name. /analyze and /explain with nothing after them use it too.
 *
 * With a pipeline open in its editor, a question also carries the pipeline as it is there (unsaved
 * changes included), and the answer may offer changes to it as buttons. A button puts its change in
 * the editor as unsaved changes; nothing is saved until the owner clicks Save there.
 *
 * What the owner types is shown as markdown, like the answers.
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
  /** Changes offered to the pipeline that was in the editor. */
  changes?: { label: string; config: unknown; problems: { level: string; message: string }[] }[];
  /** Changes the AI offered that weren't valid, with why. */
  dropped?: string[];
  /** The pipeline the changes are for, and its fingerprint when asked (set here, not by the host). */
  editing?: { pipeline: string; base: string };
}
/** A change to put in a pipeline's editor. */
interface ChangeOffer {
  pipeline: string;
  label: string;
  config: unknown;
  /** The fingerprint of the pipeline it was made from. */
  base: string;
  /** Put it in even though the pipeline has changed since. */
  force?: boolean;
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
/** A button under an entry. Plain data, so a saved conversation keeps its buttons. */
interface Action {
  label: string;
  /** Opens a page. */
  go?: { page: PageId; params?: Params };
  /** Runs this as if typed. */
  type?: string;
  /** Runs this engine command (one that needs no confirming, such as opening the skills folder). */
  exec?: string;
  /** Puts a change in the pipeline's editor, unsaved. */
  change?: ChangeOffer;
}
interface SessionInfo {
  id: number;
  title: string;
  createdAt: number;
  updatedAt: number;
  archivedAt: number | null;
  messages: number;
}
type Turn = { who: "you" | "ai"; text: string };
/** The conversation open in the panel (or one an answer is still on its way to). */
interface Session {
  id: number | null;
  entries: Entry[];
  history: Turn[];
  /** Saves run one after another, so the first one's id is known to the next. */
  saving: Promise<void>;
}
const newSession = (): Session => ({ id: null, entries: [], history: [], saving: Promise.resolve() });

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

type Pending = { type: "run"; cmd: string; args: Record<string, unknown>; summary: string };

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
const HINT = "Ask a question, or type / for commands. /help lists everything.";
/** Shown under the box. */
const KEYS = "Ctrl+Enter sends · Shift+Enter new line";
/** How tall the box grows before it scrolls. */
const MAX_INPUT_PX = 260;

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
  const [asking, setAsking] = useState(false);
  const [skills, setSkills] = useState<SkillList | null>(null);
  const [commands, setCommands] = useState<EngineCommand[]>([]);
  const [at, setAt] = useState(0);
  const [hidden, setHidden] = useState(false);
  /** The History view: which list it shows, or null when the conversation is shown. */
  const [browsing, setBrowsing] = useState<"recent" | "archived" | null>(null);
  const [sessionId, setSessionId] = useState<number | null>(null);
  /** Why the open conversation couldn't be saved (shown under the box, not as an entry, which would save again). */
  const [saveError, setSaveError] = useState<string | null>(null);
  /** The conversation an AI answer is on its way to, so reopening it from History picks up that answer. */
  const asked = useRef<Session | null>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const log = useRef<HTMLDivElement>(null);
  const seq = useRef(0);
  /** The conversation on screen: its saved id, its entries and what the AI is sent as the conversation so far. */
  const session = useRef<Session>(newSession());
  /** What was typed, for the up arrow. */
  const typed = useRef<string[]>([]);
  const recall = useRef(-1);
  /** The change last put in an editor: which pipeline, the fingerprint it was made from, and its own. */
  const lastApplied = useRef<{ pipeline: string; base: string; fp: string } | null>(null);

  const add = useCallback((e: NewEntry) => {
    const id = ++seq.current;
    setEntries((xs) => [...xs, { ...e, id } as Entry]);
    return id;
  }, []);
  const drop = useCallback((id: number) => setEntries((xs) => xs.filter((x) => x.id !== id)), []);
  const note = useCallback((t: string, tone?: "bad" | "ok", actions?: Action[]) => void add({ kind: "note", text: t, tone, actions }), [add]);

  /** Saves a conversation once it has something typed in it (after any save still running for it). */
  const save = useCallback((s: Session) => {
    const entries = s.entries.filter((x) => x.kind !== "thinking");
    if (!entries.some((x) => x.kind === "you")) return;
    s.saving = s.saving
      .then(async () => {
        const r = await exec<{ id: number }>("assistant.session-save", { id: s.id ?? undefined, entries, history: s.history });
        s.id = r.id;
        if (session.current === s) (setSessionId(r.id), setSaveError(null));
      })
      .catch((err) => {
        if (session.current === s) setSaveError((err as Error).message);
      });
  }, []);
  // What's on screen is the open conversation's; each change is saved.
  useEffect(() => {
    const s = session.current;
    if (s.entries === entries) return;
    s.entries = entries;
    save(s);
  }, [entries, save]);

  /** Shows a conversation: a new, empty one, or one from History. */
  const show = useCallback((s: Session) => {
    session.current = s;
    seq.current = s.entries.reduce((n, x) => Math.max(n, x.id), 0);
    setSessionId(s.id);
    setEntries(s.entries);
    setPending(null);
    setDesigning(false);
    setBrowsing(null);
    setSaveError(null);
  }, []);
  const startNew = useCallback(() => show(newSession()), [show]);
  const openSaved = useCallback(
    async (id: number) => {
      if (session.current.id === id) return setBrowsing(null);
      if (asked.current?.id === id) return show(asked.current);
      const r = await exec<{ id: number; entries: Entry[]; history: Turn[] }>("assistant.session", { id });
      show({ id: r.id, entries: r.entries.filter((x) => x && x.kind !== "thinking"), history: r.history, saving: Promise.resolve() });
    },
    [show],
  );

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
  const openWork = (id: number): Action => ({ label: `Open #${id}`, go: { page: "work", params: { id: String(id) } } });
  const runAction = (a: Action) => {
    if (a.go) go(a.go.page, a.go.params);
    else if (a.type) void submit(a.type);
    else if (a.exec) void exec(a.exec).catch((err) => note((err as Error).message, "bad"));
    else if (a.change) void applyChange(a.change).catch((err) => note((err as Error).message, "bad"));
  };

  /**
   * Puts a change the AI offered in its pipeline's editor as unsaved changes, opening the canvas
   * if it isn't open. Saves nothing. If the pipeline has changed since the change was offered, it
   * asks first, since the change would undo what changed.
   */
  const applyChange = async (c: ChangeOffer) => {
    // Trying another option from the same answer replaces the one put in before; that isn't a change by the owner.
    const after = lastApplied.current;
    const ed = pipelineEditor();
    const here = ed?.pipeline === c.pipeline;
    if (!here && ed?.dirty()) return note("Another pipeline is open with unsaved changes. Save or discard them first, then click the change again.", "bad");
    const now = here ? ed!.current() : await exec("pipeline.show", { id: c.pipeline });
    if (!now) return note("That pipeline doesn't exist any more.", "bad");
    const fp = fingerprint(now);
    const fresh = fp === c.base || (after?.pipeline === c.pipeline && after.base === c.base && after.fp === fp);
    if (!c.force && !fresh)
      return note(`The pipeline has changed since this was suggested, so "${c.label}" would undo those changes. Ask again, or put it in anyway.`, "bad", [{ label: "Put it in anyway", change: { ...c, force: true } }]);
    lastApplied.current = { pipeline: c.pipeline, base: c.base, fp: fingerprint(c.config) };
    setFull(false);
    if (here) ed!.apply(c.config);
    else {
      offerChange(c.pipeline, c.config);
      go("pipelines", { id: c.pipeline, mode: "edit" });
    }
    note(`Put "${c.label}" in the editor. It isn't saved: check it, then Save to keep it or Discard to drop it.`, "ok");
  };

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
  const askAi = async (q: { text: string; skill?: string; attach: Attach[]; context?: string; editor?: { pipeline: string; config: unknown } }) => {
    if (asking) return note("The AI is still answering the last question.", "bad");
    // The answer goes to the conversation it was asked in, even if another one is open by then.
    const mine = session.current;
    asked.current = mine;
    const label = q.skill ? `/${q.skill}` : "your question";
    const waitId = add({ kind: "thinking", label: `Asking the AI about ${label}` });
    const land = (e: NewEntry) => {
      if (session.current === mine) return void add(e);
      mine.entries = [...mine.entries.filter((x) => x.kind !== "thinking"), { ...e, id: mine.entries.reduce((n, x) => Math.max(n, x.id), 0) + 1 } as Entry];
      save(mine);
    };
    setAsking(true);
    try {
      const answer = await exec<Answer>("assistant.ask", { text: q.context ? `${q.text}\n\n${q.context}`.trim() : q.text, skill: q.skill, attach: q.attach, history: mine.history.slice(-8), project: project.id ?? undefined, editor: q.editor });
      if (q.editor && answer.changes?.length) answer.editing = { pipeline: q.editor.pipeline, base: fingerprint(q.editor.config) };
      const offered = answer.changes?.length ? `\n\n(Offered as buttons: ${answer.changes.map((c) => c.label).join("; ")}.)` : "";
      mine.history = [...mine.history, { who: "you", text: q.skill ? `/${q.skill} ${q.text}`.trim() : q.text }, { who: "ai", text: answer.text + offered }];
      land({ kind: "ai", answer });
    } catch (e) {
      if ((e as Failed).code === "no_provider") land({ kind: "no-provider" });
      else land({ kind: "note", ai: true, tone: "bad", text: (e as Error).message, actions: [{ label: "Open AI calls", go: { page: "runs" } }] });
    } finally {
      if (session.current === mine) drop(waitId);
      asked.current = null;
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
    void runEngine(p.cmd, p.args).catch((e) => note((e as Error).message, "bad"));
  };
  const cancel = () => {
    if (!pending) return;
    note("Not run.");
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
    const things: (Named & { what: string; to: { page: PageId; params?: Params } })[] = [
      ...SCREENS.map((s) => ({ id: s.name, name: s.name, what: "screen", to: { page: s.page, params: s.params } })),
      ...SETTINGS_TABS.map((t) => ({ id: t, name: `Settings: ${t}`, what: "settings", to: { page: "settings" as const, params: { tab: t } } })),
      ...ok(p).map((x) => ({ id: x.id, name: x.name, what: "pipeline", to: { page: "pipelines" as const, params: { id: x.id } } })),
      ...ok(c).map((x) => ({ id: x.id, name: x.name, what: "connector", to: { page: "settings" as const, params: { tab: "connectors", id: x.id } } })),
      ...ok(wk).map((x) => ({ id: `#${x.id}`, name: x.title, what: `work · ${x.stage}`, to: { page: "work" as const, params: { id: String(x.id) } } })),
    ];
    const hits = matchNamed(things, q);
    if (hits.length === 1) {
      go(hits[0]!.to.page, hits[0]!.to.params);
      return note(`Opened ${hits[0]!.name} (${hits[0]!.what}).`);
    }
    if (!hits.length) return note(`Nothing matches "${q}".`, "bad");
    note(
      `${hits.length} things match "${q}"${hits.length > 12 ? "; here are the first 12" : ""}:`,
      undefined,
      hits.slice(0, 12).map((h) => ({ label: `${h.name} (${h.what})`, go: h.to })),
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
      actions: [{ label: "Open in Work", go: { page: "work", params: { stage: f.stage, pipeline: pipeline?.id, active: f.active ? "1" : undefined } } }],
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
      actions: [...(summary.needsYou ? [{ label: "Open Needs you", go: { page: "needs" as PageId } }] : []), ...(active ? [{ label: "List active work", type: "/work active" }] : [])],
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
    if (s.problem) return note(`/${s.name} can't run: ${s.problem}`, "bad", s.file ? [{ label: "Open the skills folder", exec: "assistant.open-skills" }] : undefined);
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

  /** A plain question: sent straight to the AI with what the owner is looking at. */
  const question = async (q: string) => {
    const list = await loadSkills().catch(() => skills);
    if (list && list.providers === 0) return void add({ kind: "no-provider" });
    const ids = [...new Set([...q.matchAll(/#(\d{1,9})\b/g)].map((m) => Number(m[1])))].filter((n) => n > 0).slice(0, 2);
    const here = await pageContext();
    // The pipeline open in its editor goes as it is there, unsaved changes included, instead of as saved.
    const ed = pipelineEditor();
    const editor = ed && ed.pipeline === viewing?.pipeline && ed.current() ? { pipeline: ed.pipeline, config: ed.current() } : undefined;
    const shown = new Set(here.attach.filter((a) => a.cmd === "work.show").map((a) => (a.args as { id: number }).id));
    const attach: Attach[] = [...here.attach.filter((a) => !(editor && a.cmd === "pipeline.show")), { cmd: "engine.summary" }, { cmd: "engine.attention" }, ...ids.filter((id) => !shown.has(id)).map((id) => ({ cmd: "work.show", args: { id } }))];
    const context = [here.context, editor ? "It is open in the editor; its config there, with any unsaved changes, is attached as editor.pipeline." : "", await projectContext()].filter(Boolean).join(" ") || undefined;
    return askAi({ text: q, attach, context, editor });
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
        // The old AI Providers and Models tabs are views of the AI tab now (Settings maps them).
        const old = /^providers?$/i.test(rest) ? "providers" : /^models?$/i.test(rest) ? "models" : undefined;
        const tab = old ? "ai" : rest ? SETTINGS_TABS.find((t) => t.startsWith(rest.toLowerCase())) : undefined;
        if (rest && !tab) return note(`Settings has no "${rest}" tab. Its tabs: ${SETTINGS_TABS.join(", ")}.`, "bad");
        go("settings", old ? { tab: old } : tab ? { tab } : undefined);
        return note(tab ? `Opened Settings: ${tab}.` : "Opened Settings.");
      }
      case "open":
        return openByName(rest);
      case "status":
        return status();
      case "needs": {
        const value = (await exec<{ pipeline?: string }[]>("needs.list")).filter((n) => project.has(n.pipeline));
        const where = project.id ? ` in ${project.name}` : "";
        return void add({ kind: "result", title: value.length ? `${value.length} waiting for you${where}` : `Nothing is waiting for you${where}`, value, columns: ["id", "work_id", "workTitle", "pipeline", "kind", "question"], actions: value.length ? [{ label: "Open Needs you", go: { page: "needs" } }] : undefined });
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
        return note(name === "start" ? `Started ${p.name}: it now takes in and works by itself.${paused ? " Everything is paused, though, so nothing starts until you /resume." : ""}` : `Stopped ${p.name}: nothing new starts in it. Steps already running finish.`, "ok", [{ label: `Open ${p.name}`, go: { page: "pipelines", params: { id: p.id } } }]);
      }
      case "check": {
        const p = await onePipeline(rest, "/check <pipeline>");
        if (!p) return;
        const r = await exec<{ new: number }>("pipeline.check-now", { id: p.id });
        return note(`Checked ${p.name}: ${r.new ? `${r.new} new item${r.new === 1 ? "" : "s"}` : "nothing new"}.`, "ok", r.new ? [{ label: "List its work", type: `/work ${p.id}` }] : undefined);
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
        return startNew();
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
    // /clear starts a new conversation; it isn't part of the old one.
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

  // The box grows with what's typed, up to MAX_INPUT_PX, then scrolls.
  useLayoutEffect(() => {
    const el = input.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight + 2, MAX_INPUT_PX)}px`;
    el.style.overflowY = el.scrollHeight + 2 > MAX_INPUT_PX ? "auto" : "hidden";
  }, [text, width, full, open, browsing, designing]);

  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    // Ctrl+Enter (Cmd+Enter on a Mac) sends what's typed, or confirms a waiting command when the box is empty.
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      if (text.trim()) send(text);
      else if (pending) confirm();
      return;
    }
    if (options.length) {
      const pick = options[Math.min(at, options.length - 1)]!;
      if (e.key === "ArrowDown") return (e.preventDefault(), setAt((a) => (a + 1) % options.length));
      if (e.key === "ArrowUp") return (e.preventDefault(), setAt((a) => (a - 1 + options.length) % options.length));
      if (e.key === "Tab" && !e.shiftKey) return (e.preventDefault(), setText(pick.text), setHidden(pick.text.trim() === text.trim()));
    } else if ((e.key === "ArrowUp" || e.key === "ArrowDown") && !text.includes("\n")) {
      const all = typed.current;
      if (!all.length || (text && recall.current < 0)) return;
      e.preventDefault();
      const next = e.key === "ArrowUp" ? (recall.current < 0 ? all.length - 1 : Math.max(0, recall.current - 1)) : recall.current < 0 ? -1 : recall.current + 1;
      recall.current = next >= all.length ? -1 : next;
      setText(recall.current < 0 ? "" : all[recall.current]!);
      setHidden(true);
      return;
    }
    // Enter alone does nothing; Shift+Enter starts a new line.
    if (e.key === "Enter" && !e.shiftKey) e.preventDefault();
  };

  // Escape backs out one step at a time: the completion list, a waiting confirm, History, then the panel.
  const onEscape = (e: KeyboardEvent) => {
    if (e.key !== "Escape") return;
    e.stopPropagation();
    if (options.length) setHidden(true);
    else if (pending) cancel();
    else if (browsing) setBrowsing(null);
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
        <button className="ghost small" data-testid="assistant-new" onClick={() => (startNew(), input.current?.focus())} title="Start a new conversation (/clear). This one stays in History.">
          New
        </button>
        <button className={cls("ghost small", browsing && "on")} data-testid="assistant-history-toggle" aria-pressed={!!browsing} onClick={() => setBrowsing((b) => (b ? null : "recent"))} title="Your earlier conversations">
          History
        </button>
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

      {browsing ? (
        <History
          list={browsing}
          current={sessionId}
          onList={setBrowsing}
          onOpen={(id) => void openSaved(id).catch((err) => (setBrowsing(null), note((err as Error).message, "bad")))}
          onGone={(id) => {
            // Archiving or deleting the conversation on screen starts a new one.
            if (session.current.id === id) {
              session.current = newSession();
              setSessionId(null);
              seq.current = 0;
              setEntries([]);
              setPending(null);
            }
          }}
        />
      ) : designing ? (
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
            <EntryView key={e.id} e={e} onAction={runAction} onType={(t) => (setText(t), setHidden(false), input.current?.focus())} onProviders={() => go("settings", { tab: "ai", view: "accounts" })} onCalls={() => go("runs")} onWork={(id) => go("work", { id: String(id) })} onFolder={() => void exec("assistant.open-skills").catch((err) => note((err as Error).message, "bad"))} />
          ))}
          {pending && (
            <div className="as-confirm" data-testid="assistant-confirm" role="group" aria-label="Confirm the command">
              <div className="as-meta">this changes something · no AI · waiting for you</div>
              <div className="mono as-wrap">
                {pending.cmd}
                {showArgs(pending.args)}
              </div>
              <div className="small dim">{pending.summary}</div>
              <div className="row">
                <button className="primary" data-testid="assistant-confirm-yes" onClick={() => (confirm(), input.current?.focus())}>
                  Run it
                </button>
                <button data-testid="assistant-confirm-no" onClick={() => (cancel(), input.current?.focus())}>
                  Cancel
                </button>
                <span className="small dim">Ctrl+Enter runs it · Esc cancels</span>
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
        <textarea
          id="assistant-input"
          ref={input}
          className="as-input"
          data-testid="assistant-input"
          rows={2}
          autoComplete="off"
          spellCheck={false}
          placeholder={designing ? "Type a /command to leave the designer" : pending ? "Ctrl+Enter runs it, Esc cancels" : "Ask a question, or type /"}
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
        {saveError && (
          <div className="small bad as-wrap" role="alert" data-testid="assistant-save-error">
            Not saved to History: {saveError}
          </div>
        )}
        <div className="as-keys small dim" data-testid="assistant-keys">
          <span>{KEYS}</span>
          <button className="primary small" data-testid="assistant-send" disabled={!text.trim() || (asking && parseInput(text).kind === "question")} onClick={() => (send(text), input.current?.focus())} title="Send (Ctrl+Enter)">
            Send
          </button>
        </div>
      </div>
    </aside>
  );
}

/** The saved conversations: open one, archive or bring it back, or delete it for good. */
function History({ list, current, onList, onOpen, onGone }: { list: "recent" | "archived"; current: number | null; onList(l: "recent" | "archived"): void; onOpen(id: number): void; onGone(id: number): void }) {
  const [rows, setRows] = useState<SessionInfo[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<number | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const load = useCallback(() => {
    exec<SessionInfo[]>("assistant.sessions", list === "archived" ? { archived: true } : {})
      .then((r) => (setRows(r), setError(null)))
      .catch((e) => setError((e as Error).message));
  }, [list]);
  useEffect(() => {
    setRows(null);
    setDeleting(null);
    load();
  }, [load]);
  const act = (cmd: string, args: object, id: number) =>
    void exec(cmd, args)
      // The row's buttons are gone, so keep focus in History (Esc then closes it, not the panel).
      .then(() => (onGone(id), setDeleting(null), load(), box.current?.focus()))
      .catch((e) => setError((e as Error).message));
  return (
    <div className="as-log as-history" data-testid="assistant-history" ref={box} tabIndex={-1}>
      <div className="row as-tabs" role="tablist" aria-label="Which conversations">
        {(["recent", "archived"] as const).map((l) => (
          <button key={l} role="tab" aria-selected={list === l} className={cls("ghost small", list === l && "on")} data-testid={`assistant-history-${l}`} onClick={() => onList(l)}>
            {l === "recent" ? "Recent" : "Archived"}
          </button>
        ))}
      </div>
      {error && (
        <div className="small bad" role="alert">
          {error}
        </div>
      )}
      {rows === null && !error && <div className="small dim">Loading…</div>}
      {rows?.length === 0 && <div className="small dim">{list === "recent" ? "No saved conversations yet. Each conversation is saved here as you go." : "Nothing is archived."}</div>}
      {rows?.map((r) => (
        <div key={r.id} className={cls("as-session", r.id === current && "on")} data-testid="assistant-session">
          <button className="ghost as-session-open" onClick={() => onOpen(r.id)} title="Open this conversation">
            <span className="as-session-title">{r.title}</span>
            <span className="small dim">
              {when(r.updatedAt)} · {r.messages} message{r.messages === 1 ? "" : "s"}
              {r.id === current ? " · open now" : ""}
            </span>
          </button>
          {deleting === r.id ? (
            <div className="row as-actions">
              <span className="small">Delete it for good?</span>
              <button className="small danger" data-testid="assistant-session-delete-yes" onClick={() => act("assistant.session-delete", { id: r.id }, r.id)}>
                Delete
              </button>
              <button className="small" onClick={() => setDeleting(null)}>
                Keep
              </button>
            </div>
          ) : (
            <div className="row as-actions">
              <button className="small" data-testid="assistant-session-archive" onClick={() => act("assistant.session-archive", { id: r.id, archived: list !== "archived" }, list === "archived" ? -1 : r.id)}>
                {list === "archived" ? "Unarchive" : "Archive"}
              </button>
              <button className="small" data-testid="assistant-session-delete" onClick={() => setDeleting(r.id)}>
                Delete
              </button>
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

function Actions({ actions, onAction }: { actions?: Action[]; onAction(a: Action): void }) {
  if (!actions?.length) return null;
  return (
    <div className="row as-actions">
      {actions.map((a, i) => (
        <button key={i} className="small" onClick={() => onAction(a)}>
          {a.label}
        </button>
      ))}
    </div>
  );
}

const FREE = <div className="as-meta as-free">command · no AI · free</div>;

function EntryView({ e, onAction, onType, onProviders, onCalls, onWork, onFolder }: { e: Entry; onAction(a: Action): void; onType(text: string): void; onProviders(): void; onCalls(): void; onWork(id: number): void; onFolder(): void }) {
  switch (e.kind) {
    case "you":
      return (
        <div className={cls("as-you", !e.text.startsWith("/") && "as-you-md")} data-testid="assistant-you">
          {e.text.startsWith("/") ? <span className="mono">{e.text}</span> : <Markdown className="as-md" text={e.text} breaks />}
        </div>
      );
    case "note":
      return (
        <div className="as-entry" data-testid="assistant-note">
          {e.ai ? <div className="as-meta">AI · no answer · AI calls shows anything that was recorded</div> : FREE}
          <div className={cls("as-wrap", e.tone === "bad" && "bad", e.tone === "ok" && "ok-text")} role={e.tone === "bad" ? "alert" : undefined}>
            {e.text}
          </div>
          <Actions actions={e.actions} onAction={onAction} />
        </div>
      );
    case "result":
      return (
        <div className="as-entry" data-testid="assistant-result">
          {FREE}
          <div className="small dim as-wrap">{e.title}</div>
          <Result value={e.value} columns={e.columns} />
          <Actions actions={e.actions} onAction={onAction} />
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
          <Actions actions={e.actions} onAction={onAction} />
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
                Anything else you type is a question for the AI (one AI call); Ctrl+Enter sends it. <span className="mono">/help &lt;name&gt;</span> explains one command.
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
              Settings → AI → Accounts & models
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
          {a.editing && a.changes?.length ? (
            <div className="as-changes" data-testid="assistant-changes" role="group" aria-label="Changes the Assistant can make">
              <div className="row as-actions">
                {a.changes.map((c, i) => {
                  const errors = c.problems.filter((x) => x.level === "error").length;
                  return (
                    <button
                      key={i}
                      className={cls("small", i === 0 && "primary")}
                      data-testid="assistant-change"
                      title={errors ? `It has ${errors} problem${errors === 1 ? "" : "s"} to fix after: ${c.problems.filter((x) => x.level === "error").map((x) => x.message).join(" ")}` : "Puts this change in the pipeline's editor. Nothing is saved until you click Save there."}
                      onClick={() => onAction({ label: c.label, change: { pipeline: a.editing!.pipeline, label: c.label, config: c.config, base: a.editing!.base } })}
                    >
                      {c.label}
                      {errors ? ` (${errors} problem${errors === 1 ? "" : "s"})` : ""}
                    </button>
                  );
                })}
              </div>
              <div className="small dim">Puts the change in the editor, unsaved: Save keeps it, Discard drops it.</div>
            </div>
          ) : null}
          {a.dropped?.length ? <div className="small dim as-wrap">The AI also suggested a change that isn't a valid pipeline, so it isn't offered ({a.dropped.join("; ")}).</div> : null}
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
