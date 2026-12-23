import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { cls, fingerprint, offerChange, onAskInAssistant, onDesignInAssistant, onRunInAssistant, PAGES, pipelineEditor, useCall, useNav, useProject, when, type AskAbout, type PageId, type Params, type Viewing } from "../lib";
import GUIDE from "../../../docs/USER-GUIDE.md?raw";
import { headings, Markdown } from "../Markdown";
import { tidyAnswer } from "../../shared/markdown";
import { AssistantIcon } from "../icons";
import { SETTINGS_TABS as SETTINGS_TAB_LIST } from "../../shared/nav";
import { STAGE_LABELS } from "../../shared/ui";
import { ALLOWED_LABELS, newIssueUrl, REPORT_REPO, reportBody, reportLabels, reportMissing, type ReportContext, type ReportDraft } from "../../shared/report";
import { ProjectChoiceField, projectFor, useProjectChoice, type ProjectChoice } from "../pages/pipeline/parts";
import { analysisReady, analyzeTarget, cancelBlocked, cancelTarget, COMMANDS, matchNamed, parseInput, parseRun, parseWorkFilter, researchTarget, suggest, workId, type AnalysisData, type Named, type SlashCommand } from "./slash";
import { diffMarks } from "../pages/pipeline/diagram-model";
import { errorMarks, PipelineDiagram } from "./PipelineDiagram";
import { SKETCH_LANG, sketchBlock } from "./PipelineSketch";
import { researchSummary, ResearchSummary, type ResearchInfo, type ResearchItem } from "./ResearchSummary";
import { discussedPipelines, mentionedPipelines, planComparison, versionTokens, type Comparison, type VersionRow } from "./context";
import { CANCEL_QUESTION, cancelChoices, sourceLabel, type CancelChoice } from "../cancel-choices";
import "./assistant.css";

/** Fenced blocks the Assistant draws itself: a pipeline sketch becomes a diagram. */
const BLOCKS = { [SKETCH_LANG]: sketchBlock };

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
 * /research [work id] asks the AI to look into a work item (the open one without an id) and the
 * problems it ran into; its fixes come back as buttons (checked by the host) that go through /run's
 * confirmation. A card above the answer (ResearchSummary, from stored data, not the AI) says which
 * item it is about and links to it and its source. Work → an item → Research opens the panel and starts it (runInAssistant),
 * as the title bar's report button does with /report.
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
 *
 * /design-pipeline turns the open conversation into a pipeline design; Pipelines → New pipeline →
 * Describe it to the Assistant starts a new conversation designing (or uses the open one if nothing's been typed in it);
 * and when the owner asks the Assistant for a new pipeline, its answer carries a brief, and the
 * conversation turns into a design started with that brief. Designing: from then on what's typed goes to the designer's AI (the host's design chat, given the
 * conversation so far), and its draft shows as a card with Import. Slash commands still work; Stop
 * designing goes back to plain questions. It's all one conversation, saved in History like any
 * other; reopened after the designer's chat is gone (a restart), the next message starts a new one
 * with the conversation and the draft so far.
 */

interface EngineCommand {
  name: string;
  access: "read" | "write";
  summary: string;
}
/** What the host attaches to one question at most (assistant.ts MAX_ATTACH). */
const MAX_ATTACH = 8;
/** Pipelines from earlier in a conversation sent again with a follow-up question. */
const MAX_EARLIER_PIPELINES = 2;
interface Attach {
  cmd: string;
  args?: unknown;
  /** If it can't be gathered, the ask goes on without it. */
  optional?: boolean;
}
interface Skill {
  name: string;
  summary: string;
  usage: string;
  source: "built-in" | "yours";
  kind: "ai" | "opens" | "design" | "report";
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
  changesOff?: string;
  /** The pipeline the changes are for, and its fingerprint when asked (set here, not by the host). */
  editing?: { pipeline: string; base: string; /** The editor's config when asked, to mark what a change adds or alters. */ config?: unknown };
  /** The owner asked for a new pipeline: the brief the designer is started with. */
  design?: string;
  /** /research: fixes the host checked for the item, offered as buttons. */
  fixes?: Fix[];
  /** Fixes the AI offered that don't apply to the item, with why. */
  droppedFixes?: string[];
  /** The item the fixes are for (set here, not by the host). */
  item?: { id: number; pipeline: string };
}
interface Fix {
  kind: "retry" | "retry-from" | "start-now" | "release" | "run-again" | "cancel" | "open-ask" | "open-pipeline";
  label: string;
  why: string;
  step?: string;
  branch?: number;
}
/** The button for a fix the host checked: plain data (a command typed as if by the owner, which asks to confirm), never a command from the AI. */
function fixAction(f: Fix, item?: { id: number; pipeline: string }): Action {
  const base = { label: f.label, title: f.why };
  if (!item) return base;
  const id = item.id;
  switch (f.kind) {
    case "retry":
      return { ...base, type: `/run work.retry ${JSON.stringify({ id })}` };
    case "retry-from":
      return { ...base, type: `/run work.retry-from ${JSON.stringify({ id, step: f.step })}` };
    case "start-now":
      return { ...base, type: `/run work.start-now ${JSON.stringify({ id })}` };
    case "release":
      return { ...base, type: `/run work.release ${JSON.stringify({ branch: f.branch })}` };
    case "run-again":
      return { ...base, type: `/run work.run-again ${JSON.stringify({ id })}` };
    case "cancel":
      return { ...base, type: `/cancel ${id}` };
    case "open-ask":
      return { ...base, go: { page: "work", params: { id: String(id) } } };
    case "open-pipeline":
      return { ...base, go: { page: "pipelines", params: { id: item.pipeline } } };
  }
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
  /** Tooltip. */
  title?: string;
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
/** What the designer would make from its draft (design.show). */
interface DraftSummary {
  pipelines: { id: string; name: string; steps: number; errors: string[]; warnings: string[]; graph?: { triggers: any[]; steps: any[]; edges: { from: string; to: string; output?: string }[] } }[];
  connectors: { id: string; name: string; type: string }[];
  presets: string[];
  secrets: { scope: string; id: string; name: string }[];
}
interface Draft {
  id: string;
  path: string;
  ok: boolean;
  error?: string;
  summary?: DraftSummary;
  checkedAt: number;
}
/** A design chat on the host (design.show). */
interface DesignChat {
  id: string;
  messages: { who: "you" | "ai" | "note"; text: string; at: number }[];
  replying: boolean;
  draft: Draft | null;
  imported: { pipelines: string[]; secrets: DraftSummary["secrets"] } | null;
}
/** The conversation open in the panel (or one an answer is still on its way to). */
interface Session {
  id: number | null;
  entries: Entry[];
  history: Turn[];
  /** Saves run one after another, so the first one's id is known to the next. */
  saving: Promise<void>;
  /** The designer's chat on the host for this conversation, once it has one (not saved: chats end with the app). */
  chat?: string;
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
  | { kind: "thinking"; label: string; design?: boolean }
  | { kind: "ai"; answer: Answer }
  /** /research: the item it is about, as it was then; its answer follows. */
  | { kind: "research"; info: ResearchInfo }
  /** From here on the conversation is designing a pipeline (on), or back to questions (off). */
  | { kind: "design"; on: boolean; chat?: string }
  /** The designer's reply. */
  | { kind: "designer"; text: string }
  /** From here on the conversation is an issue report (on), or back to questions (off). `shot` is the screenshot taken when it started. */
  | { kind: "report"; on: boolean; shot?: string; shotNote?: string }
  /** The report's AI reply. */
  | { kind: "reporter"; text: string }
  /** The report as drafted so far; with `ready` it shows the whole card with File issue. `body` is the owner's own edit. */
  | { kind: "report-draft"; draft: ReportDraft; ready: boolean; body?: string; edited?: boolean; filed?: { ref: string; url: string; shot?: string; shotError?: string } }
  /** The designer's draft as last checked, and what was imported from it. */
  | { kind: "draft"; chat: string; draft: Draft; imported?: { pipelines: string[]; secrets: DraftSummary["secrets"]; project?: string } }
);
type DistOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
type NewEntry = DistOmit<Entry, "id">;

type PlanLink = { role?: string; ref: string; url?: string; summary?: string; title?: string };
type Pending =
  | { type: "run"; cmd: string; args: Record<string, unknown>; summary: string }
  | { type: "cancel"; id: number; title: string; stage: string; pipeline: string; source: string | null; after: CancelChoice["id"]; plan: { undo: PlanLink[]; manual: PlanLink[]; whenCancelled?: { name: string; steps: { name: string }[] } | null; pipelineGone: boolean } };

const SETTINGS_TABS = SETTINGS_TAB_LIST.map((t) => t.id as string);
const SCREENS: { name: string; page: PageId; params?: Params }[] = [
  { name: "Home", page: "overview" },
  { name: "Projects", page: "projects" },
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
  /** The design chat replying now, and what it's doing (from the tools it calls). */
  const [replying, setReplying] = useState<string | null>(null);
  const [doing, setDoing] = useState<string | null>(null);
  /** A draft card's Check again or Import is running: its buttons wait. */
  const [drafting, setDrafting] = useState(false);
  /** Whether the conversation on screen is designing a pipeline: its last design marker says so. */
  const designing = useMemo(() => {
    for (let i = entries.length - 1; i >= 0; i--) {
      const e = entries[i]!;
      if (e.kind === "design") return e.on;
    }
    return false;
  }, [entries]);

  /** Whether the conversation on screen is an issue report, and the screenshot it started with. */
  const reportMark = useMemo(() => {
    for (let i = entries.length - 1; i >= 0; i--) {
      const e = entries[i]!;
      if (e.kind === "report") return e;
    }
    return null;
  }, [entries]);
  const reporting = !!reportMark?.on;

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
    setBrowsing(null);
    setSaveError(null);
  }, []);
  const startNew = useCallback(() => show(newSession()), [show]);
  const openSaved = useCallback(
    async (id: number) => {
      if (session.current.id === id) return setBrowsing(null);
      if (asked.current?.id === id) return show(asked.current);
      const r = await exec<{ id: number; entries: Entry[]; history: Turn[] }>("assistant.session", { id });
      const entries = r.entries.filter((x) => x && x.kind !== "thinking");
      // The designer's chat it had, if it's still running (it's checked before use).
      const chat = [...entries].reverse().find((x): x is Extract<Entry, { kind: "design" }> => x.kind === "design" && !!x.chat)?.chat;
      show({ id: r.id, entries, history: r.history, saving: Promise.resolve(), ...(chat ? { chat } : {}) });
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
    if (open) input.current?.focus();
  }, [open, full]);
  useEffect(() => {
    const el = log.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [entries, pending, open]);

  const names = useMemo(
    () => [
      ...COMMANDS.map((c) => ({ name: c.name, usage: c.usage, summary: c.summary })),
      ...(skills?.skills ?? []).filter((s) => !COMMANDS.some((c) => c.name === s.name)).map((s) => ({ name: s.name, usage: s.usage, summary: s.summary, ai: s.kind !== "opens" })),
    ],
    [skills],
  );
  const options = useMemo(() => (hidden ? [] : suggest(text, names, commands)), [hidden, text, names, commands]);
  useEffect(() => setAt(0), [text]);

  const go = (page: PageId, params?: Params) => nav.go(page, params);
  const openWork = (id: number): Action => ({ label: `Open #${id}`, go: { page: "work", params: { id: String(id) } } });
  const runAction = (a: Action) => {
    if (a.go) (setFull(false), go(a.go.page, a.go.params));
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

  /** Sends one question to the AI and shows the answer with what was recorded for the call. `about` shows as a card above it. */
  const askAi = async (q: { text: string; skill?: string; attach: Attach[]; context?: string; editor?: { pipeline: string; config: unknown; since?: string }; item?: { id: number; pipeline: string }; about?: ResearchInfo }) => {
    if (asking) return note("The AI is still answering the last question.", "bad");
    // The answer goes to the conversation it was asked in, even if another one is open by then.
    const mine = session.current;
    asked.current = mine;
    const label = q.skill ? `/${q.skill}` : "your question";
    // Added here, with nothing awaited since `mine`, so the card and the answer share a conversation and a failed call keeps the card.
    if (q.about) add({ kind: "research", info: q.about });
    const waitId = add({ kind: "thinking", label: `Asking the AI about ${label}` });
    const land = (e: NewEntry) => {
      if (session.current === mine) return void add(e);
      mine.entries = [...mine.entries.filter((x) => x.kind !== "thinking"), { ...e, id: mine.entries.reduce((n, x) => Math.max(n, x.id), 0) + 1 } as Entry];
      save(mine);
    };
    setAsking(true);
    let design: string | undefined;
    try {
      const answer = await exec<Answer>("assistant.ask", { text: q.context ? `${q.text}\n\n${q.context}`.trim() : q.text, skill: q.skill, attach: q.attach, history: mine.history.slice(-8), project: project.id ?? undefined, editor: q.editor });
      if (q.editor && answer.changes?.length) answer.editing = { pipeline: q.editor.pipeline, base: fingerprint(q.editor.config), config: q.editor.config };
      if (q.item && answer.fixes?.length) answer.item = q.item;
      const labels = [...(answer.changes ?? []), ...(answer.fixes ?? [])].map((c) => c.label);
      const offered = labels.length ? `\n\n(Offered as buttons: ${labels.join("; ")}.)` : "";
      mine.history = [...mine.history, { who: "you", text: q.skill ? `/${q.skill} ${q.text}`.trim() : q.text }, { who: "ai", text: answer.text + offered }];
      land({ kind: "ai", answer });
      design = answer.design?.trim() || undefined;
    } catch (e) {
      if ((e as Failed).code === "no_provider") land({ kind: "no-provider" });
      else land({ kind: "note", ai: true, tone: "bad", text: (e as Error).message, actions: [{ label: "Open AI calls", go: { page: "runs" } }] });
    } finally {
      if (session.current === mine) drop(waitId);
      asked.current = null;
      setAsking(false);
    }
    return design ? { design, session: mine } : null;
  };

  // ── designing a pipeline ──

  /** Changes a conversation's entries, whether it's on screen or not (an answer may land after the owner moved on). */
  const change = (s: Session, f: (xs: Entry[]) => Entry[]) => {
    if (session.current === s) return setEntries(f);
    s.entries = f(s.entries);
    save(s);
  };
  const nextId = (s: Session) => (session.current === s ? ++seq.current : s.entries.reduce((n, x) => Math.max(n, x.id), 0) + 1);
  const addTo = (s: Session, e: NewEntry) => {
    const id = nextId(s);
    change(s, (xs) => [...xs, { ...e, id } as Entry]);
  };
  /** Shows the draft as last checked: the card moves to the end when it changes. */
  const showDraft = (s: Session, chat: string, d: Draft) =>
    change(s, (xs) => {
      const old = xs.find((x): x is Extract<Entry, { kind: "draft" }> => x.kind === "draft" && x.draft.id === d.id);
      if (old && old.draft.checkedAt === d.checkedAt && old.chat === chat) return xs;
      const id = session.current === s ? ++seq.current : xs.reduce((n, x) => Math.max(n, x.id), 0) + 1;
      return [...xs.filter((x) => x !== old), { id, kind: "draft", chat, draft: d } as Entry];
    });

  /** Turns the open conversation into a pipeline design (/design-pipeline, or the Assistant handing over). */
  const startDesign = useCallback(() => {
    setBrowsing(null);
    setPending(null);
    if (reporting) add({ kind: "report", on: false });
    if (!designing) add({ kind: "design", on: true });
    input.current?.focus();
  }, [add, designing, reporting]);
  /**
   * The owner asked the Assistant for a new pipeline: the conversation the answer landed in turns
   * into a design, started with the AI's brief. If the owner has moved to another conversation by
   * then, that one gets a button instead.
   */
  const handOff = async (h: { design: string; session: Session } | null | undefined) => {
    if (!h) return;
    if (session.current !== h.session) {
      addTo(h.session, { kind: "note", text: `The Assistant was going to start designing this pipeline:\n\n${h.design}`, actions: [{ label: "Design it", type: `/design-pipeline ${h.design}` }] });
      return;
    }
    if (designing) return;
    startDesign();
    note(`Started designing a pipeline, with this brief:\n\n${h.design}`);
    await designSay(h.design);
  };
  /** The latest designSay, for callers memoised before it exists. */
  const say = useRef<(msg: string) => Promise<void>>(async () => {});
  /**
   * Pipelines → New pipeline → Describe it to the Assistant: a new conversation, designing, full screen
   * (unless the open one is still empty). A brief written in the wizard is sent once, as the first message.
   */
  const designAnew = useCallback(
    (brief?: string) => {
      setFull(true);
      const s = session.current;
      if (s.entries.some((x) => x.kind === "you") || asked.current === s) {
        show(newSession());
        add({ kind: "design", on: true });
        input.current?.focus();
      } else startDesign();
      if (brief?.trim()) {
        add({ kind: "you", text: brief.trim() });
        void say.current(brief.trim());
      }
    },
    [show, add, startDesign],
  );
  useEffect(() => onDesignInAssistant(designAnew), [designAnew]);

  /** This conversation's design chat on the host: the one it has if that's still running, or a new one given the conversation and draft so far. */
  const designChat = async (s: Session): Promise<string> => {
    if (s.chat) {
      try {
        await exec("design.show", { id: s.chat });
        return s.chat;
      } catch (err) {
        if ((err as Failed).code !== "not_found") throw err;
      }
    }
    const drafts = s.entries.filter((x): x is Extract<Entry, { kind: "draft" }> => x.kind === "draft");
    const last = drafts.at(-1);
    // A draft whose import was deleted since can be imported again, so the new chat takes it up.
    const have = last?.imported ? new Set((await pipelines().catch(() => [] as Named[])).map((p) => p.id)) : null;
    const open = last && (!last.imported || !last.imported.pipelines.some((id) => have!.has(id)));
    // The pipeline on screen and the ones the conversation was about: the designer gets their whole files.
    const ed = pipelineEditor();
    const all = await pipelines().catch(() => [] as Named[]);
    const named = mentionedPipelines(s.history.filter((h) => h.who === "you").map((h) => h.text).join("\n"), all);
    const about = [...new Set([...discussedPipelines(s.entries), ...named])].filter((id) => all.some((p) => p.id === id));
    const onScreen = viewing?.pipeline && all.some((p) => p.id === viewing.pipeline) ? viewing.pipeline : undefined;
    const editing = ed && (ed.pipeline === onScreen || about.includes(ed.pipeline)) && ed.dirty() ? ed.pipeline : undefined;
    const c = await exec<DesignChat>("design.start", { project: project.id ?? undefined, history: s.history, draft: open ? last.draft.id : undefined, pipelines: about, onScreen, editing });
    s.chat = c.id;
    // Kept on the conversation's latest design marker, so reopening it from History goes back to this chat.
    change(s, (xs) => {
      const i = xs.map((x) => x.kind).lastIndexOf("design");
      return i < 0 ? xs : xs.map((x, j) => (j === i ? ({ ...x, chat: c.id } as Entry) : x));
    });
    if (c.draft) showDraft(s, c.id, c.draft);
    return c.id;
  };

  /** Waits for the design chat's reply to end, showing its draft as it's checked. */
  const designReply = (s: Session, chat: string) =>
    new Promise<DesignChat>((resolve, reject) => {
      let done = false;
      const look = () =>
        exec<{ chat: DesignChat }>("design.show", { id: chat })
          .then(({ chat: c }) => {
            if (done) return;
            if (c.draft) showDraft(s, chat, c.draft);
            if (!c.replying) (done = true, off(), resolve(c));
          })
          .catch((err) => {
            if (!done) (done = true, off(), reject(err));
          });
      const off = window.nightShift.on("design.changed", (d) => {
        if ((d as { id?: string })?.id === chat) void look();
      });
      void look();
    });

  /** What's typed while designing: sent to the designer, whose reply lands in the conversation it was sent from. */
  const designSay = async (msg: string) => {
    if (asking) return note("The AI is still answering.", "bad");
    const list = await loadSkills().catch(() => skills);
    if (list && list.providers === 0) return void add({ kind: "no-provider" });
    const mine = session.current;
    asked.current = mine;
    const waitId = add({ kind: "thinking", label: "The designer is thinking", design: true });
    setAsking(true);
    setDoing(null);
    try {
      const chat = await designChat(mine);
      const was = (await exec<{ chat: DesignChat }>("design.show", { id: chat })).chat;
      const before = was.messages.length;
      await exec("design.say", { id: chat, text: msg });
      setReplying(chat);
      const c = await designReply(mine, chat);
      const said = c.messages.slice(before).filter((m) => m.who !== "you");
      const reply = said.filter((m) => m.who === "ai").map((m) => m.text).join("\n\n");
      mine.history = [...mine.history, { who: "you", text: msg }, ...(reply ? [{ who: "ai" as const, text: reply }] : [])];
      for (const m of said) addTo(mine, m.who === "ai" ? { kind: "designer", text: m.text } : { kind: "note", ai: true, text: m.text, tone: /failed/.test(m.text) ? "bad" : undefined });
      // A draft checked during this reply goes under it, since the reply talks about it.
      const d = c.draft;
      if (d && (d.id !== was.draft?.id || d.checkedAt !== was.draft?.checkedAt))
        change(mine, (xs) => {
          const card = xs.find((x) => x.kind === "draft" && x.draft.id === d.id);
          return card ? [...xs.filter((x) => x !== card), card] : xs;
        });
    } catch (e) {
      if ((e as Failed).code === "no_provider") addTo(mine, { kind: "no-provider" });
      else addTo(mine, { kind: "note", ai: true, tone: "bad", text: (e as Error).message, actions: [{ label: "Open AI calls", go: { page: "runs" } }] });
    } finally {
      if (session.current === mine) drop(waitId);
      else change(mine, (xs) => xs.filter((x) => x.kind !== "thinking"));
      asked.current = null;
      setReplying(null);
      setAsking(false);
    }
  };
  say.current = designSay;
  // A plain word on what the designer is doing, from the tool it called.
  useEffect(() => {
    if (!replying) return;
    return window.nightShift.on("design.event", (ev) => {
      const e = ev as { chat?: string; type?: string; text?: string };
      if (e.chat !== replying || e.type !== "tool" || !e.text) return;
      const next = activity(e.text);
      if (next) setDoing(next);
    });
  }, [replying]);

  /** The draft card's Check again: checks the file again (in a new design chat if this one is gone). */
  const checkDraft = async (d: Extract<Entry, { kind: "draft" }>) => {
    const mine = session.current;
    const chat = await designChat(mine);
    if (chat === d.chat) showDraft(mine, chat, await exec<Draft>("design.check", { id: chat }));
  };
  /** The draft card's Import: imports exactly what the card shows, stopped, into the project being looked at, then docks the panel and opens the pipeline's canvas. */
  const importDraft = async (d: Extract<Entry, { kind: "draft" }>, into: ProjectChoice) => {
    const mine = session.current;
    const chat = await designChat(mine);
    const now = (await exec<{ chat: DesignChat }>("design.show", { id: chat })).chat.draft;
    if (chat !== d.chat || !now || now.id !== d.draft.id || now.checkedAt !== d.draft.checkedAt) {
      if (now) showDraft(mine, chat, now);
      return note("The draft was checked again. Look over the card, then click Import again.");
    }
    let r: { pipelines: string[]; secrets: DraftSummary["secrets"] };
    try {
      r = await exec("design.import", { id: chat, project: await projectFor(into) });
    } catch (err) {
      // The file changed since the card was shown: show the new check.
      const c = (await exec<{ chat: DesignChat }>("design.show", { id: chat }).catch(() => null))?.chat;
      if (c?.draft) showDraft(mine, chat, c.draft);
      throw err;
    }
    const where = "id" in into ? (project.projects.find((x) => x.id === into.id)?.name ?? into.id) : into.name;
    change(mine, (xs) => xs.map((x) => (x.kind === "draft" && x.draft.id === d.draft.id ? ({ ...x, imported: { ...r, project: where } } as Entry) : x)));
    note(
      `Imported into ${where}, stopped. Open it to try a test item, then Start it.`,
      "ok",
      [
        ...r.pipelines.map((p): Action => ({ label: `Open ${p}`, go: { page: "pipelines", params: { id: p } } })),
        ...(r.secrets.length ? [{ label: "Set secrets…", go: { page: "settings" as PageId, params: { tab: r.secrets[0]!.scope === "provider" ? "ai" : "connectors", id: r.secrets[0]!.id } } }] : []),
      ],
    );
    // Dock the panel and show the new pipeline's canvas.
    setFull(false);
    if (r.pipelines[0]) go("pipelines", { id: r.pipelines[0] });
  };

  // ── reporting an issue ──

  /** What the owner is looking at, named in the report's details: the page, and whether a pipeline or item was open (never which). */
  const pageName = PAGES.find((x) => x.id === nav.page)?.label ?? String(nav.page);
  const reportDetails = { page: pageName, ...(viewing?.pipeline ? { open: "A pipeline was open" } : viewing?.work ? { open: "A work item was open" } : {}) };

  /** A screenshot of the page beside the panel, or why there isn't one. */
  const takeShot = async (): Promise<{ shot?: string; shotNote?: string }> => {
    if (full) return { shotNote: "No screenshot: the Assistant is full screen. Dock the Assistant to include a screenshot." };
    const el = document.querySelector("main.main");
    if (!el) return { shotNote: "No screenshot: the page area wasn't found." };
    const r = el.getBoundingClientRect();
    try {
      const c = await exec<{ shot: string }>("desktop.capture", { rect: { x: r.left, y: r.top, width: r.width, height: r.height } });
      return { shot: c.shot };
    } catch (err) {
      return { shotNote: `No screenshot: ${(err as Error).message}` };
    }
  };
  /** Takes the screenshot again (the Take screenshot button) and keeps it on the report marker. */
  const retakeShot = async () => {
    const mine = session.current;
    const got = await takeShot();
    change(mine, (xs) => {
      const i = xs.map((x) => x.kind).lastIndexOf("report");
      return i < 0 ? xs : xs.map((x, j) => (j === i ? ({ ...x, shot: got.shot, shotNote: got.shotNote } as Entry) : x));
    });
  };
  const patchReport = (id: number, patch: Partial<Extract<Entry, { kind: "report-draft" }>>) => change(session.current, (xs) => xs.map((x) => (x.id === id && x.kind === "report-draft" ? { ...x, ...patch } : x)));
  const stopReporting = () => {
    add({ kind: "report", on: false });
    input.current?.focus();
  };

  /** Turns the open conversation into an issue report (/report): the screenshot first, before anything changes. */
  const startReport = async (first: string) => {
    if (reporting) return note("This conversation is already an issue report: say what happened.");
    const got = await takeShot();
    setBrowsing(null);
    setPending(null);
    if (designing) add({ kind: "design", on: false });
    add({ kind: "report", on: true, ...got });
    input.current?.focus();
    if (first.trim()) await reportSay(first.trim());
  };

  /** What's typed while reporting: one AI call that updates the draft, whose card shows when it's ready. */
  const reportSay = async (msg: string) => {
    if (asking) return note("The AI is still answering.", "bad");
    const list = await loadSkills().catch(() => skills);
    if (list && list.providers === 0) return void add({ kind: "no-provider" });
    const mine = session.current;
    asked.current = mine;
    const waitId = add({ kind: "thinking", label: "The AI is working on your report" });
    setAsking(true);
    try {
      const old = [...mine.entries].reverse().find((x): x is Extract<Entry, { kind: "report-draft" }> => x.kind === "report-draft" && !x.filed);
      const r = await exec<{ text: string; draft: ReportDraft; ready: boolean }>("assistant.report-draft", {
        text: msg,
        draft: old?.draft,
        history: mine.history.slice(-8),
        context: `The owner is on the ${pageName} page.`,
      });
      mine.history = [...mine.history, { who: "you", text: msg }, { who: "ai", text: r.text }];
      addTo(mine, { kind: "reporter", text: r.text });
      const includeShot = old?.draft.includeShot ?? true;
      change(mine, (xs) => {
        const id = session.current === mine ? ++seq.current : xs.reduce((n, x) => Math.max(n, x.id), 0) + 1;
        const keep = old?.edited ? { body: old.body, edited: true } : {};
        return [...xs.filter((x) => x !== old && !(x.kind === "report-draft" && !x.filed)), { id, kind: "report-draft", draft: { ...r.draft, includeShot }, ready: r.ready, ...keep } as Entry];
      });
    } catch (e) {
      if ((e as Failed).code === "no_provider") addTo(mine, { kind: "no-provider" });
      else addTo(mine, { kind: "note", ai: true, tone: "bad", text: (e as Error).message, actions: [{ label: "Open AI calls", go: { page: "runs" } }] });
    } finally {
      if (session.current === mine) drop(waitId);
      else change(mine, (xs) => xs.filter((x) => x.kind !== "thinking"));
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
    if (!p || p.type !== "run") return;
    setPending(null);
    void runEngine(p.cmd, p.args).catch((e) => note((e as Error).message, "bad"));
  };
  const cancel = () => {
    if (!pending) return;
    note(pending.type === "cancel" ? `Kept #${pending.id}; nothing was cancelled.` : "Not run.");
    setPending(null);
  };
  const chooseCancel = () => {
    const p = pending;
    if (!p || p.type !== "cancel") return;
    setPending(null);
    exec<{ manual?: PlanLink[] }>("work.cancel", { id: p.id, [p.after]: true })
      .then((r) => {
        const manual = r?.manual ?? [];
        const head =
          p.after === "retry"
            ? `Cancelled #${p.id}. Undoing what was done for it; then ${p.pipeline} can take it in again at its next check, if its source still matches.`
            : `Cancelled #${p.id}. Undoing what was done for it; ${p.pipeline} won't take its source in again.`;
        const rest = manual.length ? `\n\nCheck these by hand: ${manual.map((m) => `${m.role ?? "link"} ${m.title ?? m.ref}`).join("; ")}.` : "";
        note(head + rest, "ok", [openWork(p.id)]);
      })
      .catch((e) => note((e as Error).message, "bad"));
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
        s.kind === "ai"
          ? "Uses AI: one call, listed with its cost in AI calls."
          : s.kind === "design"
            ? "Carries on this conversation as a pipeline design: each message you send then is one call to the designer's AI, listed with its cost in AI calls."
            : s.kind === "report"
              ? "Carries on this conversation as an issue report: each message is one AI call; nothing is posted until you click File issue."
              : "Opens a screen in the app; nothing is asked until you send a message there.",
        s.data.length ? `Attaches: ${s.data.map((d) => d.cmd).join(", ")}.` : "",
        s.file ? `Your skill, from ${s.file}.` : "",
        s.problem ? `It can't run as written: ${s.problem}` : "",
      ]
        .filter(Boolean)
        .join(" ");
      return void add({ kind: "help", skills: all, one: { usage: s.usage, summary: s.summary, detail, ai: s.kind !== "opens" } });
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
    const [p, c, wk, pj] = await Promise.allSettled([pipelines(), exec<Named[]>("connector.list"), exec<WorkItem[]>("work.list", { limit: 300 }), exec<Named[]>("project.list")]);
    const things: (Named & { what: string; to: { page: PageId; params?: Params } })[] = [
      ...SCREENS.map((s) => ({ id: s.name, name: s.name, what: "screen", to: { page: s.page, params: s.params } })),
      ...SETTINGS_TABS.map((t) => ({ id: t, name: `Settings: ${t}`, what: "settings", to: { page: "settings" as const, params: { tab: t } } })),
      ...ok(pj).map((x) => ({ id: x.id, name: x.name, what: "project", to: { page: "projects" as const, params: { id: x.id } } })),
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
      if (designing) return note("This conversation is already designing a pipeline: say what you want.");
      startDesign();
      // What was typed after it is the first thing said to the designer.
      if (rest.trim()) await designSay(rest.trim());
      return;
    }
    if (s.name === "script-connector") {
      go("settings", { tab: "connectors", add: "script" });
      return note("Opened the script connector setup in Settings.");
    }
    if (s.problem) return note(`/${s.name} can't run: ${s.problem}`, "bad", s.file ? [{ label: "Open the skills folder", exec: "assistant.open-skills" }] : undefined);
    if ((await loadSkills().catch(() => skills))?.providers === 0) return void add({ kind: "no-provider" });
    if (s.name === "report") return startReport(rest);
    if (s.name === "ai-analysis") {
      let id = viewing?.pipeline ?? "";
      let name = id;
      if (rest.trim() || !id) {
        const p = await onePipeline(rest.trim(), "/ai-analysis <pipeline>");
        if (!p) return;
        id = p.id;
        name = p.name;
      }
      const ed = pipelineEditor();
      if (!ed || ed.pipeline !== id || !ed.current()) {
        // Not the open canvas: open it, and run this again once its editor is there.
        if (ed?.dirty()) return note("Another pipeline is open with unsaved changes. Save or discard them first, then run /ai-analysis again.", "bad");
        go("pipelines", { id });
        setAskAbout({ pipeline: id, text: "/ai-analysis", until: Date.now() + 30_000 });
        return;
      }
      if (ed.dirty()) return note("Save or discard your changes first: the analysis is of the saved pipeline.", "bad");
      const d = await exec<AnalysisData>("pipeline.analysis-data", { id });
      const ready = analysisReady(d);
      if (!ready.ok) return note(ready.reason, "bad");
      await handOff(
        await askAi({
          text: "",
          skill: s.name,
          attach: [{ cmd: "pipeline.analysis-data", args: { id } }, { cmd: "models.prices" }, { cmd: "models.routing" }],
          context: `The owner is looking at the pipeline "${name}" (id ${id}) on its canvas. It is open in the editor; its config there is attached as editor.pipeline. The attached pipeline.analysis-data covers only this version of it.${await projectContext().then((c) => (c ? ` ${c}` : ""))}`,
          editor: { pipeline: id, config: ed.current() },
        }),
      );
      return;
    }
    const now = Date.now();
    const tz = -new Date().getTimezoneOffset();
    let attach: Attach[] = [];
    let question = rest;
    let context = "";
    let item: { id: number; pipeline: string } | undefined;
    let about: ResearchInfo | undefined;
    if (s.name === "explain") {
      // No id typed: the work item on screen, and all of what was typed is the question.
      const typedId = workId(rest.split(/\s+/)[0] ?? "");
      const id = typedId ?? viewing?.work ?? null;
      if (!id) return note("Which work item? /explain <work id>", "bad");
      attach = [{ cmd: "work.show", args: { id } }];
      question = typedId ? rest.split(/\s+/).slice(1).join(" ") : rest;
    } else if (s.name === "research") {
      const t = researchTarget(rest, viewing?.work ?? null);
      if ("error" in t) return note(t.error, "bad");
      let w: ResearchItem & { pipeline: string; graphVersionLabel?: string | null };
      try {
        w = (await exec<{ item: typeof w }>("work.research-data", { id: t.id })).item;
      } catch (e) {
        return note((e as Error).message, "bad");
      }
      const name = (await pipelines().catch(() => [] as Named[])).find((p) => p.id === w.pipeline)?.name ?? w.pipeline;
      attach = [{ cmd: "work.research-data", args: { id: t.id } }, w.graphVersionLabel ? { cmd: "pipeline.version", args: { id: w.pipeline, version: w.graphVersionLabel } } : { cmd: "pipeline.show", args: { id: w.pipeline } }];
      // The source issue or PR and its comments, when the origin connection can read them (best effort).
      const conn = w.origin?.connector;
      if (conn && w.origin?.ref) {
        const tools = await exec<{ name: string }[]>("connector.tools", { id: conn }).catch(() => null);
        for (const tool of ["get_issue", "list_comments"])
          if (tools?.some((x) => x.name === tool)) attach.push({ cmd: "connector.read", args: { id: conn, tool, input: { ref: w.origin.ref }, pipeline: w.pipeline }, optional: true });
      }
      question = t.words;
      item = { id: t.id, pipeline: w.pipeline };
      about = researchSummary(t.id, w, name, Date.now());
      context = `The owner is researching work item #${t.id} ("${w.title}") in the pipeline "${name}"; it is ${STAGE_LABELS[w.stage] ?? w.stage}.${await projectContext().then((c) => (c ? ` ${c}` : ""))}`;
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
    await handOff(await askAi({ text: question, skill: s.name, attach, context: context || undefined, item, about }));
  };

  /** A plain question: sent straight to the AI with what the owner is looking at. */
  const question = async (q: string) => {
    const list = await loadSkills().catch(() => skills);
    if (list && list.providers === 0) return void add({ kind: "no-provider" });
    const ids = [...new Set([...q.matchAll(/#(\d{1,9})\b/g)].map((m) => Number(m[1])))].filter((n) => n > 0).slice(0, 2);
    const here = await pageContext();
    // The pipeline open in its editor goes as it is there, unsaved changes included, instead of as saved.
    const ed = pipelineEditor();
    const editor: { pipeline: string; config: unknown; since?: string } | undefined = ed && ed.pipeline === viewing?.pipeline && ed.current() ? { pipeline: ed.pipeline, config: ed.current() } : undefined;
    const shown =new Set(here.attach.filter((a) => a.cmd === "work.show").map((a) => (a.args as { id: number }).id));
    const attach: Attach[] = [...here.attach.filter((a) => !(editor && a.cmd === "pipeline.show")), { cmd: "engine.summary" }, { cmd: "engine.attention" }, ...ids.filter((id) => !shown.has(id)).map((id) => ({ cmd: "work.show", args: { id } }))];
    // Pipelines named in the question, then ones this conversation was about, that aren't on screen
    // go too, whole, so "it" still has its settings from another page. Only ones that still exist.
    const all = await pipelines().catch(() => [] as Named[]);
    const named = mentionedPipelines(q, all);
    const discussed = discussedPipelines(session.current.entries);
    const exists = (id: string) => all.some((p) => p.id === id);
    // Versions named in the question: their differences go along, worked out by the host.
    const tokens = versionTokens(q);
    let comparison: Comparison = { attach: [], context: "" };
    if (tokens.length) {
      const ids = [...new Set([...named, ...(viewing?.pipeline ? [viewing.pipeline] : []), ...discussed])].filter(exists).slice(0, 4);
      const candidates = await Promise.all(
        ids.map(async (id) => {
          const versions = await exec<VersionRow[]>("pipeline.versions", { id }).catch(() => null);
          return versions ? { id, name: all.find((p) => p.id === id)!.name, versions } : null;
        }),
      );
      comparison = planComparison({
        tokens,
        candidates: candidates.filter((c) => c !== null),
        editor: editor ? { pipeline: editor.pipeline, dirty: ed!.dirty() } : undefined,
        room: MAX_ATTACH - attach.length,
      });
      if (editor && comparison.since) editor.since = comparison.since;
    }
    const earlier = [...new Set([...named, ...discussed])]
      .filter((id) => id !== viewing?.pipeline && exists(id))
      .slice(0, Math.max(0, Math.min(MAX_EARLIER_PIPELINES, MAX_ATTACH - attach.length - comparison.attach.length)));
    attach.splice(here.attach.length ? 1 : 0, 0, ...earlier.map((id) => ({ cmd: "pipeline.show", args: { id }, optional: true })));
    // First, so the question's size limit doesn't squeeze them.
    attach.unshift(...comparison.attach);
    const label =(id: string) => `"${all.find((p) => p.id === id)?.name ?? id}" (id ${id})`;
    const earlierLine = earlier.length ? `The settings of ${earlier.map(label).join(" and ")}, ${earlier.every((id) => named.includes(id)) ? "named in the question" : "named in the question or discussed earlier in this conversation"}, are attached as pipeline.show.` : "";
    const editorLine = editor ? "It is open in the editor. What its unsaved changes are, if any, is attached as editor.changes; its config there is attached as editor.pipeline unless editor.changes says it was withheld." : "";
    const context = [here.context, editorLine, comparison.context, earlierLine, await projectContext()].filter(Boolean).join(" ") || undefined;
    await handOff(await askAi({ text: q, attach, context, editor }));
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
      case "projects": {
        if (!rest) {
          go("projects");
          return note("Opened Projects.");
        }
        const all = await exec<Named[]>("project.list");
        const hits = matchNamed(all, rest);
        if (hits.length !== 1) return note(hits.length ? `"${rest}" matches ${hits.map((p) => p.name).join(", ")}. Be more specific.` : all.length ? `No project matches "${rest}". There ${all.length === 1 ? "is" : "are"}: ${all.map((p) => p.name).join(", ")}.` : "There are no projects yet.", "bad");
        go("projects", { id: hits[0]!.id });
        return note(`Opened the project ${hits[0]!.name}.`);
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
        if (/^projects?$/i.test(rest)) {
          go("projects");
          return note("Projects has its own page now; opened it.");
        }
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
      case "resume":
        if (rest.trim()) {
          const p = await onePipeline(rest, `/${name} [pipeline]`);
          if (!p) return;
          const open = [{ label: `Open ${p.name}`, go: { page: "pipelines" as const, params: { id: p.id } } }];
          if (name === "pause") {
            await exec("pipeline.pause", { id: p.id });
            return note(`Paused ${p.name}: it takes in nothing new; items already in it run through to the end. /resume ${p.name} lifts it. To hold its items too, /stop ${p.name}.`, "ok", open);
          }
          await exec("pipeline.resume", { id: p.id });
          return note(`Resumed ${p.name}.`, "ok", open);
        }
        if (name === "resume") {
          if (!paused) return note("Nothing is paused.");
          await exec("app.resume");
          return note("Resumed.", "ok");
        }
        if (paused) return note("Everything is already paused.");
        await exec("app.pause");
        return note("Paused: no new work starts anywhere. Running steps finish. /resume lifts it.", "ok");
      case "start":
      case "stop": {
        const p = await onePipeline(rest, `/${name} <pipeline>`);
        if (!p) return;
        const res = await exec<{ resumed?: boolean }>(name === "start" ? "pipeline.start" : "pipeline.stop", { id: p.id });
        const st = name === "start" ? await exec<{ pausedPipelines?: string[]; focus?: string[] | null }>("app.status") : null;
        const own = st?.pausedPipelines?.includes(p.id);
        const focusHeld = !!st?.focus && !st.focus.includes(p.id);
        return note(name === "start" ? `Started ${p.name}: it now takes in and works by itself.${paused ? " Everything is paused, though, so nothing starts until you /resume." : own ? ` It's paused, though: it takes nothing in until you /resume ${p.name}.` : focusHeld ? " It's held, though: Night Shift is running only some pipelines (ns run --only). Run all (the banner) or `ns pipeline focus --clear` lifts it." : ""}` : `Stopped ${p.name}: nothing new starts in it. Steps already running finish.${res?.resumed ? " Its pause is lifted too, so Start runs it." : ""}`, "ok", [{ label: `Open ${p.name}`, go: { page: "pipelines", params: { id: p.id } } }]);
      }
      case "check": {
        const p = await onePipeline(rest, "/check <pipeline>");
        if (!p) return;
        const r = await exec<{ new: number }>("pipeline.check-now", { id: p.id });
        return note(`Checked ${p.name}: ${r.new ? `${r.new} new item${r.new === 1 ? "" : "s"}` : "nothing new"}.`, "ok", r.new ? [{ label: "List its work", type: `/work ${p.id}` }] : undefined);
      }
      case "retry": {
        const [first = "", step] = rest.trim().split(/\s+/);
        const id = workId(first);
        if (!id) return note("Which work item? /retry <work id> [step]", "bad");
        if (step) {
          const r = await exec<{ version: number }>("work.retry-from", { id, step });
          return note(`Running #${id} again from ${step} on version ${r.version}.`, "ok", [openWork(id)]);
        }
        await exec("work.retry", { id });
        return note(`Retrying #${id}.`, "ok", [openWork(id)]);
      }
      case "cancel": {
        const t = cancelTarget(rest, viewing?.work ?? null);
        if ("error" in t) return note(t.error, "bad");
        const { id } = t;
        const [w, plan] = await Promise.all([
          exec<{ title?: string; stage: string; pipeline: string; origin?: { ref: string; data?: unknown } }>("work.show", { id }),
          exec<{ undo: PlanLink[]; manual: PlanLink[]; whenCancelled?: { name: string; steps: { name: string }[] } | null; pipelineGone?: boolean }>("work.undo-plan", { id }),
        ]);
        const blocked = cancelBlocked(w.stage);
        if (blocked) return note(`#${id} ${blocked}`, undefined, [openWork(id), { label: "Run it again", type: `/run work.run-again id=${id}` }]);
        return setPending({ type: "cancel", id, title: w.title ?? "", stage: w.stage, pipeline: w.pipeline, source: sourceLabel(w.origin), after: "retry", plan: { undo: plan?.undo ?? [], manual: plan?.manual ?? [], whenCancelled: plan?.whenCancelled ?? null, pipelineGone: !!plan?.pipelineGone } });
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
    if (typed.current.at(-1) !== raw.trim()) typed.current.push(raw.trim());
    recall.current = -1;
    // /clear starts a new conversation; it isn't part of the old one.
    if (!(p.kind === "slash" && p.name === "clear")) add({ kind: "you", text: raw.trim() });
    try {
      if (p.kind === "question") await (reporting ? reportSay(p.text) : designing ? designSay(p.text) : question(p.text));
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

  // Work → an item → Research, and the title bar's report button (runInAssistant): a new conversation (or the
  // open one if nothing was typed in it), with History closed so it shows. The line is sent on the next render
  // so it goes with what the app shows now.
  const [runLine, setRunLine] = useState<string | null>(null);
  useEffect(
    () =>
      onRunInAssistant((line) => {
        const s = session.current;
        if (s.entries.some((x) => x.kind === "you") || asked.current === s) show(newSession());
        setBrowsing(null);
        setRunLine(line);
      }),
    [show],
  );
  useEffect(() => {
    if (runLine === null) return;
    setRunLine(null);
    void submit(runLine);
  });

  // Pipelines → New pipeline → Copy a pipeline: a new conversation, asked once that pipeline's canvas is open (so the
  // answer sees it in the editor and can offer changes to it). Dropped if the canvas doesn't open soon.
  const [askAbout, setAskAbout] = useState<(AskAbout & { until: number }) | null>(null);
  useEffect(
    () =>
      onAskInAssistant((a) => {
        show(newSession());
        setAskAbout({ ...a, until: Date.now() + 30_000 });
      }),
    [show],
  );
  // Runs after every render, so what it sends with is current. The canvas loads its pipeline without
  // re-rendering this, so it looks again until the pipeline is there.
  useEffect(() => {
    if (!askAbout) return;
    const t = setInterval(() => {
      if (Date.now() > askAbout.until) return setAskAbout(null);
      const ed = pipelineEditor();
      if (viewing?.pipeline !== askAbout.pipeline || ed?.pipeline !== askAbout.pipeline || !ed.current()) return;
      clearInterval(t);
      setAskAbout(null);
      void submit(askAbout.text);
    }, 100);
    return () => clearInterval(t);
  });

  // The box grows with what's typed, up to MAX_INPUT_PX, then scrolls.
  useLayoutEffect(() => {
    const el = input.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight + 2, MAX_INPUT_PX)}px`;
    el.style.overflowY = el.scrollHeight + 2 > MAX_INPUT_PX ? "auto" : "hidden";
  }, [text, width, full, open, browsing]);

  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    // Ctrl+Enter (Cmd+Enter on a Mac) sends what's typed, or confirms a waiting command when the box is empty.
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      if (text.trim()) send(text);
      else if (pending?.type === "cancel") note("Pick an answer and click Cancel, or press Esc to keep it.");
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
    else if (!browsing && entries.some((x) => x.kind === "report-draft" && x.ready && !x.filed)) change(session.current, (xs) => xs.map((x) => (x.kind === "report-draft" && x.ready && !x.filed ? { ...x, ready: false } : x)));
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
        <h2>
          <AssistantIcon size={16} />
          Assistant
        </h2>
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
      {reporting && !browsing && (
        <p className="as-project small row" data-testid="assistant-reporting">
          <span className="grow">Reporting an issue to {REPORT_REPO}</span>
          <button className="link small" data-testid="assistant-stop-reporting" disabled={asking} onClick={stopReporting} title="Back to asking the Assistant questions, in this same conversation">
            Stop reporting
          </button>
        </p>
      )}
      {designing && !browsing && (
        <p className="as-project small row" data-testid="assistant-designing">
          <span className="grow">Designing a pipeline: what you type goes to the designer.</span>
          <button className="link small" data-testid="assistant-stop-designing" disabled={asking} onClick={() => (add({ kind: "design", on: false }), input.current?.focus())} title="Back to asking the Assistant questions, in this same conversation">
            Stop designing
          </button>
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
      ) : (
        <div className="as-log" ref={log} data-testid="assistant-log" role="log" aria-live="polite" aria-label="Conversation">
          {entries.length === 0 && !pending && (
            <p className="dim small as-hint" data-testid="assistant-hint">
              {HINT}
            </p>
          )}
          {entries.map((e) => (
            <EntryView
              key={e.id}
              e={e}
              doing={doing}
              busy={asking || drafting}
              projectName={project.id ? project.name : null}
              shot={reportMark?.shot}
              details={reportDetails}
              onReportPatch={patchReport}
              onTakeShot={() => void retakeShot()}
              onReportFiled={(id, filed) => {
                patchReport(id, { filed, ready: false });
                add({ kind: "report", on: false });
              }}
              onDraft={(what, d, into) => {
                if (drafting) return;
                setDrafting(true);
                void (what === "import" && into ? importDraft(d, into) : checkDraft(d)).catch((err) => note((err as Error).message, "bad")).finally(() => setDrafting(false));
              }}
              onAction={runAction} onType={(t) => (setText(t), setHidden(false), input.current?.focus())} onProviders={() => go("settings", { tab: "ai", view: "accounts" })} onCalls={() => go("runs")} onWork={(id) => runAction(openWork(id))} onFolder={() => void exec("assistant.open-skills").catch((err) => note((err as Error).message, "bad"))} />
          ))}
          {pending?.type === "cancel" && (
            <div className="as-confirm" data-testid="assistant-cancel" role="group" aria-label="Cancel the work item">
              <div className="as-meta">this changes something · no AI · waiting for you</div>
              <div>
                <b>
                  Cancel #{pending.id}
                  {pending.title ? `: ${pending.title}` : ""}?
                </b>{" "}
                <span className="badge">{pending.stage}</span>
              </div>
              {pending.source && <div className="small dim">{pending.source} · {pending.pipeline}</div>}
              {pending.plan.pipelineGone ? (
                <div className="small warn-text" data-testid="assistant-cancel-pipeline-gone">
                  Its pipeline, {pending.pipeline}, has been deleted, so nothing will pick it up again. What's listed here is still undone.
                </div>
              ) : (
                <fieldset className="cancel-choices small" data-testid="assistant-cancel-help">
                  <legend>{CANCEL_QUESTION}</legend>
                  {cancelChoices(pending.pipeline).map((c) => (
                    <label key={c.id} className={`cancel-choice${pending.after === c.id ? " on" : ""}`}>
                      <input type="radio" name="as-cancel-after" checked={pending.after === c.id} onChange={() => setPending({ ...pending, after: c.id })} data-testid={`assistant-cancel-${c.id}`} />
                      <span>
                        <b>{c.title}</b>
                        <span className="soft">{c.text}</span>
                      </span>
                    </label>
                  ))}
                </fieldset>
              )}
              {pending.plan.undo.length > 0 && (
                <>
                  <div className="small">These will be undone:</div>
                  <ul className="small as-plan">
                    {pending.plan.undo.map((u, i) => (
                      <li key={i}>
                        <span className="badge">{u.role ?? "link"}</span> {u.summary ?? u.ref}
                      </li>
                    ))}
                  </ul>
                </>
              )}
              {pending.plan.whenCancelled && (
                <div className="small">
                  Then runs <b>{pending.plan.whenCancelled.name}</b>: {pending.plan.whenCancelled.steps.map((x) => x.name).join(", ")}.
                </div>
              )}
              {pending.plan.manual.length > 0 && (
                <>
                  <div className="small">These can't be reversed automatically (for example a merged PR or a sent reply). Check them in their own system:</div>
                  <ul className="small as-plan">
                    {pending.plan.manual.map((m, i) => (
                      <li key={i}>
                        <span className="badge">{m.role ?? "link"}</span> {m.title ?? m.ref}
                      </li>
                    ))}
                  </ul>
                </>
              )}
              <div className="row">
                <button data-testid="assistant-cancel-keep" onClick={() => (cancel(), input.current?.focus())}>
                  Keep running
                </button>
                <button className="danger" data-testid="assistant-cancel-confirm" onClick={() => (chooseCancel(), input.current?.focus())}>
                  Cancel #{pending.id}
                </button>
                <span className="small dim">Esc keeps it</span>
              </div>
            </div>
          )}
          {pending?.type === "run" && (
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
          placeholder={pending?.type === "cancel" ? "Answer the question and click Cancel; Esc keeps it" : pending ? "Ctrl+Enter runs it, Esc cancels" : reporting ? "Describe the problem or the feature, or type /" : designing ? "Say what you want the pipeline to do, or type /" : "Ask a question, or type /"}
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
          {replying && (
            <button className="small" data-testid="assistant-stop" onClick={() => void exec("design.stop", { id: replying }).catch((err) => note((err as Error).message, "bad"))} title="Stops the designer's reply">
              Stop
            </button>
          )}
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
        <button key={i} className="small" title={a.title} onClick={() => onAction(a)}>
          {a.label}
        </button>
      ))}
    </div>
  );
}

const FREE = <div className="as-meta as-free">command · no AI · free</div>;

function EntryView({
  e,
  doing,
  busy,
  projectName,
  shot,
  details,
  onReportPatch,
  onTakeShot,
  onReportFiled,
  onDraft,
  onAction,
  onType,
  onProviders,
  onCalls,
  onWork,
  onFolder,
}: {
  /** The screenshot the open report started with. */
  shot?: string;
  /** What the report may say about where the owner is. */
  details: ReportContext;
  onReportPatch(id: number, patch: Partial<Extract<Entry, { kind: "report-draft" }>>): void;
  onTakeShot(): void;
  onReportFiled(id: number, filed: NonNullable<Extract<Entry, { kind: "report-draft" }>["filed"]>): void;
  e: Entry;
  /** What the designer is doing now, for its thinking line. */
  doing: string | null;
  /** An answer is on its way, or a draft card's button is running: the draft card's buttons wait. */
  busy: boolean;
  /** The project being looked at, where an import goes (null for all projects). */
  projectName: string | null;
  onDraft(what: "check" | "import", d: Extract<Entry, { kind: "draft" }>, into?: ProjectChoice): void;
  onAction(a: Action): void;
  onType(text: string): void;
  onProviders(): void;
  onCalls(): void;
  onWork(id: number): void;
  onFolder(): void;
}) {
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
    case "research":
      return <ResearchSummary info={e.info} onWork={onWork} />;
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
          <span className="spinner" aria-hidden="true" /> {(e.design && doing) || e.label}… {e.design && <Elapsed />}
        </div>
      );
    case "design":
      return e.on ? (
        <div className="as-entry" data-testid="assistant-design">
          <div className="as-meta">designing a pipeline · each message is one AI call</div>
          <div className="as-card">
            <div>
              <b>Say what you want Night Shift to do</b>, e.g. "Watch issues labelled needs-docs in my repo and write the docs".
            </div>
            <div className="small dim">
              The designer asks about one topic at a time, then writes a draft pipeline file and checks it; the draft shows here with an Import button. It knows what was said earlier in this conversation. It uses your AI settings (Settings → AI, Most work), can't import anything or change settings by itself, and never needs a
              password or key: you set secrets after importing, so don't paste them here.
            </div>
          </div>
        </div>
      ) : (
        <div className="as-entry" data-testid="assistant-design-off">
          {FREE}
          <div className="small dim">Stopped designing. What you type now is a question for the Assistant.</div>
        </div>
      );
    case "designer":
      return (
        <div className="as-entry" data-testid="assistant-designer">
          <div className="as-meta">pipeline designer · AI</div>
          <Markdown className="as-answer as-md" text={tidyAnswer(e.text)} breaks blocks={BLOCKS} />
        </div>
      );
    case "report":
      return e.on ? (
        <div className="as-entry" data-testid="assistant-report">
          <div className="as-meta">reporting an issue · each message is one AI call</div>
          <div className="as-card">
            <div>
              <b>Say what went wrong, or what you'd like</b>, e.g. "The canvas freezes when I drag a trigger".
            </div>
            <div className="small dim">
              The AI asks for what's missing, a question or two at a time, and never files anything: when the report is ready you see exactly what will be posted to {REPORT_REPO} (a public repo) and click File issue. Don't paste secrets or private names here.
            </div>
            {e.shot ? <div className="small dim">A screenshot of this page was taken; you can leave it out before filing.</div> : null}
            {e.shotNote ? (
              <div className="small dim" data-testid="assistant-report-noshot">
                {e.shotNote}{" "}
                <button className="link small" onClick={onTakeShot}>
                  Take screenshot
                </button>
              </div>
            ) : null}
          </div>
        </div>
      ) : (
        <div className="as-entry" data-testid="assistant-report-off">
          {FREE}
          <div className="small dim">Stopped reporting. What you type now is a question for the Assistant.</div>
        </div>
      );
    case "reporter":
      return (
        <div className="as-entry" data-testid="assistant-reporter">
          <div className="as-meta">issue report · AI</div>
          <Markdown className="as-answer as-md" text={tidyAnswer(e.text)} breaks />
        </div>
      );
    case "report-draft":
      return <ReportCard e={e} shot={shot} details={details} busy={busy} onPatch={(p) => onReportPatch(e.id, p)} onFiled={(f) => onReportFiled(e.id, f)} />;
    case "draft":
      return <DraftCard e={e} busy={busy} projectName={projectName} onDraft={onDraft} />;
    case "ai": {
      const a = e.answer;
      return (
        <div className="as-entry" data-testid="assistant-answer">
          <Markdown className="as-answer as-md" text={tidyAnswer(a.text)} breaks blocks={BLOCKS} />
          {a.editing && a.changes?.length ? <ChangeOffers a={a} onAction={onAction} /> : null}
          {a.changesOff ? <div className="small dim as-wrap">No change could be offered: {a.changesOff}. Make the suggested edits by hand.</div> : null}
          {a.fixes?.length ? <Actions actions={a.fixes.map((f) => fixAction(f, a.item))} onAction={onAction} /> : null}
          {a.droppedFixes?.length ? <div className="small dim as-wrap">The AI also suggested fixes that don't apply to this item, so they aren't offered ({a.droppedFixes.join("; ")}).</div> : null}
          {a.dropped?.length ?<div className="small dim as-wrap">The AI also suggested a change that isn't a valid pipeline, so it isn't offered ({a.dropped.join("; ")}).</div> : null}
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

/** The changes the Assistant offers to the open pipeline: a diagram of the one in view (the hovered or focused button's), then the buttons. */
function ChangeOffers({ a, onAction }: { a: Answer; onAction(x: Action): void }) {
  const [shown, setShown] = useState(0);
  const changes = a.changes!;
  const cur = changes[Math.min(shown, changes.length - 1)]!;
  const view = useMemo(() => {
    const after = cur.config as { triggers?: any[]; steps?: any[]; edges?: any[] } | null;
    if (!after || typeof after !== "object") return null;
    const diff = a.editing?.config && typeof a.editing.config === "object" ? diffMarks(a.editing.config as any, after) : { marks: {}, removed: [] as string[] };
    const ids = [...(after.triggers ?? []), ...(after.steps ?? [])].map((x: any) => String(x.id));
    const marks = errorMarks(ids, cur.problems.filter((x) => x.level === "error").map((x) => x.message), { ...diff.marks });
    return { after, marks, removed: diff.removed };
  }, [cur, a.editing]);
  return (
    <div className="as-changes" data-testid="assistant-changes" role="group" aria-label="Changes the Assistant can make">
      {view ? <PipelineDiagram pipeline={view.after} title={`After: ${cur.label}`} marks={view.marks} removed={view.removed} testid="assistant-change-diagram" /> : null}
      <div className="row as-actions">
        {changes.map((c, i) => {
          const errors = c.problems.filter((x) => x.level === "error").length;
          return (
            <button
              key={i}
              className={cls("small", i === 0 && "primary")}
              data-testid="assistant-change"
              title={errors ? `It has ${errors} problem${errors === 1 ? "" : "s"} to fix after: ${c.problems.filter((x) => x.level === "error").map((x) => x.message).join(" ")}` : "Puts this change in the pipeline's editor. Nothing is saved until you click Save there."}
              onMouseEnter={() => setShown(i)}
              onFocus={() => setShown(i)}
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
  );
}

/**
 * The issue report: what will be posted, exactly (the body is shown as it is posted), and the
 * buttons. Nothing is filed except by File issue; Ctrl+Enter does not file it.
 */
function ReportCard({ e, shot, details, busy, onPatch, onFiled }: { e: Extract<Entry, { kind: "report-draft" }>; shot?: string; details: ReportContext; busy: boolean; onPatch(p: Partial<Extract<Entry, { kind: "report-draft" }>>): void; onFiled(f: NonNullable<Extract<Entry, { kind: "report-draft" }>["filed"]>): void }) {
  const d = e.draft;
  const [ctx, setCtx] = useState<ReportContext>({});
  const [withDetails, setWithDetails] = useState(true);
  const [conns, setConns] = useState<{ id: string; name: string }[]>([]);
  const [conn, setConn] = useState("");
  const [editing, setEditing] = useState(false);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  const [thumb, setThumb] = useState<string | null>(null);
  const [full, setFull] = useState<string | null>(null);
  const [showFull, setShowFull] = useState(false);
  const useShot = !!shot && d.includeShot;

  useEffect(() => {
    if (!e.ready || e.filed) return;
    void exec<{ version: string; os: string; connector: string }>("assistant.report-context")
      .then((c) => setCtx({ version: c.version, os: c.os }))
      .catch(() => {});
    void exec<{ id: string; name: string; type: string; enabled: boolean }[]>("connector.list")
      .then(async (all) => {
        const gh = all.filter((c) => c.type === "github" && c.enabled);
        setConns(gh);
        const last = await exec<{ connector: string }>("assistant.report-context").then((c) => c.connector, () => "");
        setConn((cur) => cur || (gh.some((c) => c.id === last) ? last : (gh[0]?.id ?? "")));
      })
      .catch(() => {});
  }, [e.ready, e.filed]);
  useEffect(() => {
    if (!shot || !e.ready) return;
    void exec<{ dataUrl: string }>("assistant.report-shot", { shot, thumb: true })
      .then((r) => setThumb(r.dataUrl))
      .catch(() => setThumb(null));
  }, [shot, e.ready]);

  const labels = reportLabels(d.kind, [...ALLOWED_LABELS]);
  const shown: ReportContext = withDetails ? { ...ctx, ...details } : {};
  const built = reportBody(d, withDetails ? shown : undefined);
  const body = e.edited && e.body !== undefined ? e.body : built;
  const kindName = d.kind === "bug" ? "Bug" : d.kind === "feature" ? "Feature" : "Question";
  const missing = reportMissing(d);

  const file = async () => {
    setWorking(true);
    setError(null);
    try {
      const r = await exec<{ ref: string; url: string; shotError?: string }>("assistant.report-file", { connector: conn || undefined, title: d.title, body, kind: d.kind, shot: useShot ? shot : undefined });
      onFiled({ ...r, ...(shot && r.shotError ? { shot } : {}) });
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setWorking(false);
    }
  };
  const inBrowser = async () => {
    window.open(newIssueUrl(d.title, body, labels), "_blank");
    if (useShot) {
      try {
        await exec("desktop.copy-shot", { shot });
        setSaid("The screenshot is on your clipboard: paste it into the issue.");
      } catch (err) {
        setSaid(`Couldn't copy the screenshot: ${(err as Error).message}`);
      }
    }
  };
  const seeFull = async () => {
    if (!shot) return;
    if (!full) setFull((await exec<{ dataUrl: string }>("assistant.report-shot", { shot })).dataUrl);
    setShowFull((v) => !v);
  };

  if (e.filed) {
    const f = e.filed;
    return (
      <div className="as-entry" data-testid="assistant-report-filed">
        <div className="as-card">
          <div className="ok-text">Filed {f.ref}</div>
          {f.shotError ? <div className="small bad as-wrap">The screenshot wasn't added: {f.shotError}</div> : null}
          <div className="row as-actions">
            <button className="primary small" onClick={() => window.open(f.url, "_blank")}>
              Open issue
            </button>
            {f.shot && f.shotError ? (
              <>
                <button className="small" onClick={() => void exec("desktop.reveal-shot", { shot: f.shot }).catch((err) => setError((err as Error).message))}>
                  Show the screenshot
                </button>
                <button className="small" onClick={() => void exec("desktop.copy-shot", { shot: f.shot }).then(() => setSaid("The screenshot is on your clipboard: paste it into the issue.")).catch((err) => setError((err as Error).message))}>
                  Copy the screenshot
                </button>
              </>
            ) : null}
          </div>
          {said ? <div className="small dim">{said}</div> : null}
          {error ? <div className="small bad">{error}</div> : null}
        </div>
      </div>
    );
  }

  if (!e.ready) {
    return (
      <div className="as-entry small dim" data-testid="assistant-report-draft">
        Draft so far: {kindName}{d.title ? ` · ${d.title}` : ""}
        {missing.length ? ` · still needed: ${missing.join("; ")}` : " · tell the AI when it looks right"}
      </div>
    );
  }

  return (
    <div className="as-entry" data-testid="assistant-report-card" role="group" aria-label="Issue report">
      <div className="as-meta">ready to file · {kindName} · {REPORT_REPO}</div>
      <div className="as-card as-report">
        <label className="as-field">
          <span className="small dim">Title</span>
          <input type="text" value={d.title} maxLength={256} onChange={(ev) => onPatch({ draft: { ...d, title: ev.target.value } })} data-testid="assistant-report-title" />
        </label>
        <div className="as-field">
          <div className="row">
            <span className="small dim grow">Body, as it will be posted</span>
            {e.edited ? (
              <button className="link small" onClick={() => (onPatch({ edited: false, body: undefined }), setEditing(false))}>
                Rebuild from draft
              </button>
            ) : null}
            <button className="link small" onClick={() => setEditing((v) => !v)}>
              {editing ? "Preview" : "Edit"}
            </button>
          </div>
          {editing ? <textarea rows={10} value={body} onChange={(ev) => onPatch({ body: ev.target.value, edited: true })} data-testid="assistant-report-body" /> : <Markdown className="as-md as-report-body" text={body} breaks />}
        </div>
        <div className="small dim">
          Labels: {labels.length ? labels.join(", ") : "none"} (only the ones the repo has are set) · Type: {d.kind === "bug" ? "Bug" : d.kind === "feature" ? "Feature" : "none"}
        </div>
        <label className="row small">
          <input type="checkbox" checked={withDetails} onChange={(ev) => setWithDetails(ev.target.checked)} /> Include app details{shown.version || shown.os || shown.page ? ` (${[shown.version && `Night Shift ${shown.version}`, shown.os, shown.page && `${shown.page} page`, shown.open].filter(Boolean).join("; ")})` : ""}
        </label>
        {shot ? (
          <div className="as-field">
            <label className="row small">
              <input type="checkbox" checked={d.includeShot} onChange={(ev) => onPatch({ draft: { ...d, includeShot: ev.target.checked } })} /> Include screenshot
            </label>
            {thumb && d.includeShot ? (
              <button className="link as-shot" onClick={() => void seeFull()} title="Click to see it full size">
                <img src={showFull && full ? full : thumb} alt="Screenshot of the page" />
              </button>
            ) : null}
          </div>
        ) : null}
        {conns.length > 1 ? (
          <label className="as-field">
            <span className="small dim">Connection</span>
            <select value={conn} onChange={(ev) => setConn(ev.target.value)} data-testid="assistant-report-connection">
              {conns.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        <div className="small bad as-wrap" role="note">
          This repo is public: anyone can read what's posted, including the screenshot.
        </div>
        {error ? (
          <div className="small bad as-wrap" role="alert">
            {error}
          </div>
        ) : null}
        {said ? <div className="small dim">{said}</div> : null}
        <div className="row as-actions">
          <button className="primary" data-testid="assistant-report-file" disabled={busy || working || !d.title.trim() || !conns.length} title={conns.length ? "Posts this to GitHub" : "No GitHub connection: use Open on GitHub instead"} onClick={() => void file()}>
            File issue
          </button>
          <button data-testid="assistant-report-browser" disabled={working} onClick={() => void inBrowser()}>
            Open on GitHub instead
          </button>
          <button data-testid="assistant-report-keep" disabled={working} onClick={() => onPatch({ ready: false })}>
            Keep editing
          </button>
        </div>
      </div>
    </div>
  );
}

/** The designer's draft: what it would make, whether it passes its check, and Import. */
function DraftCard({ e, busy, projectName, onDraft }: { e: Extract<Entry, { kind: "draft" }>; busy: boolean; projectName: string | null; onDraft(what: "check" | "import", d: Extract<Entry, { kind: "draft" }>, into?: ProjectChoice): void }) {
  const d = e.draft;
  // Every pipeline belongs to a project: the one being looked at, or one picked here.
  const into = useProjectChoice();
  const s = d.summary;
  // Imported counts only while what it made is still here: once deleted, the draft can be imported again.
  const list = useCall<{ id: string }[]>(e.imported ? "pipeline.list" : null, {}, ["config.changed"]);
  const imported = e.imported && !(list.data && !e.imported.pipelines.some((id) => list.data!.some((p) => p.id === id))) ? e.imported : null;
  return (
    <div className="as-entry as-draft" data-testid="assistant-draft">
      <div className="as-meta">draft · checked with a dry run · nothing imported yet</div>
      <div className="as-card">
        <div className="small as-wrap">
          <b>Draft</b> <span className="mono">{d.path}</span> {d.ok ? <span className="badge ok">passes its check</span> : <span className="badge bad">doesn't pass yet</span>}
        </div>
        {s?.pipelines.map((p) =>
          p.graph ? (
            <PipelineDiagram key={p.id} pipeline={p.graph} title={`${p.name} (${p.id})`} marks={errorMarks([...p.graph.triggers, ...p.graph.steps].map((x) => String(x.id)), p.errors)} testid="assistant-draft-diagram" />
          ) : null,
        )}
        {!d.ok && d.error && <div className="small bad as-wrap">{d.error}</div>}
        {d.ok && s && (
          <div className="small as-draft-summary" data-testid="assistant-draft-summary">
            {s.pipelines.map((p) => (
              <p key={p.id}>
                <b>{p.name}</b> <span className="dim">({p.id})</span>: {p.steps} step{p.steps === 1 ? "" : "s"}.{p.warnings.length > 0 && <span className="dim"> Warnings: {p.warnings.join("; ")}.</span>}
              </p>
            ))}
            {s.connectors.length > 0 && <p>New connectors: {s.connectors.map((c) => `${c.name} (${c.type})`).join(", ")}.</p>}
            {s.presets.length > 0 && <p>New presets: {s.presets.join(", ")}.</p>}
            {s.secrets.length > 0 && <p>Secrets to set after importing: {s.secrets.map((x) => `${x.name} (${x.scope} ${x.id})`).join(", ")}.</p>}
            <p>It arrives stopped{projectName ? `, in ${projectName}` : ""}.</p>
            {!projectName && !imported && <ProjectChoiceField c={into} />}
          </div>
        )}
        {imported ? (
          <div className="small ok-text" data-testid="assistant-draft-imported">
            Imported{imported.project ? ` into ${imported.project}` : ""}, stopped: {imported.pipelines.join(", ")}.
          </div>
        ) : (
          <div className="row as-actions">
            <button className="small" disabled={busy} onClick={() => onDraft("check", e)} title="Checks the file again, e.g. after you edited it">
              Check again
            </button>
            <button className="small primary" data-testid="assistant-draft-import" disabled={busy || !d.ok || !into.choice} onClick={() => onDraft("import", e, into.choice!)}>
              Import
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

/** A plain word on what the designer is doing, from the tool it called; null keeps the last one. */
function activity(tool: string): string | null {
  if (/write_draft/.test(tool)) return "Writing and checking the draft";
  if (/list_slack_channels/.test(tool)) return "Checking your Slack channels";
  if (/list_modules|read_catalog|list_templates|list_existing/.test(tool)) return "Looking up what Night Shift can do";
  return null;
}

/** Seconds since the reply started, so a long think doesn't look stuck. */
function Elapsed() {
  const [start] = useState(() => Date.now());
  const [now, setNow] = useState(start);
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  const s = Math.floor((now - start) / 1000);
  return s < 5 ? null : <span className="dim">({s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`})</span>;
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
