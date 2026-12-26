import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { cls, fingerprint, offerChange, onAskInAssistant, onDesignInAssistant, onRunInAssistant, pipelineEditor, useNav, useProject, type AskAbout, type PageId, type Params, type Viewing } from "../lib";
import { AssistantIcon } from "../icons";
import { REPORT_REPO } from "../../shared/report";
import { useStable } from "../stable";
import { asking as askingFor, type Asked } from "./ask";
import { Composer, type ComposerHandle, type Typing } from "./Composer";
import { type Action, type Answer, type ChangeOffer, type Draft, type EngineCommand, type Entry, type NewEntry, newSession, type Pending, type PlanLink, type Said, type Session, type Skill, type SkillList } from "./entries";
import { EntryView, type EntryHandlers } from "./EntryView";
import { type Failed, exec } from "./exec";
import { History } from "./History";
import { MIN_WIDTH, usePanelWidth } from "./panel-width";
import { CancelCard, RunCard, showArgs } from "./PendingCards";
import { COMMANDS, matchNamed, parseInput, type Named } from "./slash";
import { slashCommands } from "./slash-commands";
import { atEnd, oneAtATime, Stopped, type Turn } from "./turn";
import { useDesign } from "./use-design";
import { useReport } from "./use-report";
import "./assistant.css";

const HINT = "Ask a question, or type / for commands. /help lists everything.";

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
export function Assistant({ open, onClose, paused, viewing = null }: { open: boolean; onClose: () => void; paused: boolean; viewing?: Viewing | null }) {
  const nav = useNav();
  const project = useProject();
  const [entries, setEntries] = useState<Entry[]>([]);
  const [full, setFull] = useState(false);
  const { width, handle } = usePanelWidth();
  const [pending, setPending] = useState<Pending | null>(null);
  const [asking, setAsking] = useState(false);
  const [skills, setSkills] = useState<SkillList | null>(null);
  const [commands, setCommands] = useState<EngineCommand[]>([]);
  /** The History view: which list it shows, or null when the conversation is shown. */
  const [browsing, setBrowsing] = useState<"recent" | "archived" | null>(null);
  const [sessionId, setSessionId] = useState<number | null>(null);
  /** Why the open conversation couldn't be saved (shown under the box, not as an entry, which would save again). */
  const [saveError, setSaveError] = useState<string | null>(null);
  /** The conversation an AI answer is on its way to, so reopening it from History picks up that answer. */
  const asked = useRef<Session | null>(null);
  const turns = useRef(oneAtATime<Session>()).current;
  const input = useRef<HTMLTextAreaElement>(null);
  const log = useRef<HTMLDivElement>(null);
  const seq = useRef(0);
  /** The conversation on screen: its saved id, its entries and what the AI is sent as the conversation so far. */
  const session = useRef<Session>(newSession());
  /** The box's text and what was typed before it, kept while the panel is closed. */
  const typing = useRef<Typing>({ text: "", typed: [], recall: -1 });
  const composer = useRef<ComposerHandle>(null);
  /** The change last put in an editor: which pipeline, the fingerprint it was made from, and its own. */
  const lastApplied = useRef<{ pipeline: string; base: string; fp: string } | null>(null);
  /** A question waiting for its pipeline's canvas to open. */
  const [askAbout, setAskAbout] = useState<(AskAbout & { until: number }) | null>(null);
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
    follow.current = true;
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
      const r = await exec<{ id: number; entries: Entry[]; history: Said[] }>("assistant.session", { id });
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
  // New entries are followed, unless the owner scrolled up to read; what they send themselves always is.
  const follow = useRef(true);
  const lastYou = useRef(0);
  useEffect(() => {
    follow.current = true;
  }, [open, browsing]);
  useEffect(() => {
    const el = log.current;
    const you = [...entries].reverse().find((x) => x.kind === "you")?.id ?? 0;
    if (you !== lastYou.current || pending) follow.current = true;
    lastYou.current = you;
    if (el && follow.current) el.scrollTop = el.scrollHeight;
  }, [entries, pending, open, browsing]);

  const names = useMemo(
    () => [
      ...COMMANDS.map((c) => ({ name: c.name, usage: c.usage, summary: c.summary })),
      ...(skills?.skills ?? []).filter((s) => !COMMANDS.some((c) => c.name === s.name)).map((s) => ({ name: s.name, usage: s.usage, summary: s.summary, ai: s.kind !== "opens" })),
    ],
    [skills],
  );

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
   * Takes the Assistant's one turn with the AI for `f`, in the conversation open now. Everything `f`
   * shows goes to that conversation, even if another one is open by then.
   */
  const withAi = async <T,>(f: (t: Turn<Session>) => Promise<T>): Promise<T | undefined> => {
    const t = turns.begin(session.current);
    if (!t) return void note("The AI is still answering the last question.", "bad");
    asked.current = t.session;
    setAsking(true);
    try {
      return await f(t);
    } catch (e) {
      if (!(e instanceof Stopped)) throw e;
      addTo(t.session, { kind: "note", ai: true, text: "Stopped." });
    } finally {
      waitOn(t, null);
      turns.end(t);
      asked.current = null;
      setAsking(false);
    }
  };
  /** Shows what a turn is waiting for, in place of what it said before; null when it's over. */
  const waitOn = (t: Turn<Session>, label: string | null, design?: boolean) =>
    change(t.session, (xs) => {
      const rest = xs.filter((x) => x.kind !== "thinking");
      if (label !== null) return [...rest, { id: nextId(t.session), kind: "thinking", label, design } as Entry];
      return rest.length === xs.length ? xs : rest;
    });
  /** Why a turn's AI call failed, in its conversation. */
  const failed = (t: Turn<Session>, e: unknown) => {
    if (e instanceof Stopped) throw e;
    if ((e as Failed).code === "no_provider") addTo(t.session, { kind: "no-provider" });
    else addTo(t.session, { kind: "note", ai: true, tone: "bad", text: (e as Error).message, actions: [{ label: "Open AI calls", go: { page: "runs" } }] });
  };
  /** Stop: ends the turn here at once, and asks the engine to end its call. */
  const stopTurn = () => {
    // The designer ends its own reply, and says so in its chat.
    if (replying) return void exec("design.stop", { id: replying }).catch((err) => note((err as Error).message, "bad"));
    const id = turns.stop();
    if (id && commands.some((c) => c.name === "assistant.stop")) void exec("assistant.stop", { turn: id }).catch(() => {});
  };

  /** Sends one question to the AI and shows the answer with what was recorded for the call. `about` shows as a card above it. */
  const askAi = async (t: Turn<Session>, q: Asked) => {
    const mine = t.session;
    // Before the call, so one that fails keeps the card.
    if (q.about) addTo(mine, { kind: "research", info: q.about });
    waitOn(t, `Asking the AI about ${q.skill ? `/${q.skill}` : "your question"}`);
    try {
      // Stopped while its context was being read: nothing is asked.
      await t.until(Promise.resolve());
      const answer = await t.until(exec<Answer>("assistant.ask", { text: q.context ? `${q.text}\n\n${q.context}`.trim() : q.text, skill: q.skill, attach: q.attach, history: mine.history.slice(-8), project: project.id ?? undefined, editor: q.editor, turn: t.id }));
      if (q.editor && answer.changes?.length) answer.editing = { pipeline: q.editor.pipeline, base: fingerprint(q.editor.config), config: q.editor.config };
      if (q.item && answer.fixes?.length) answer.item = q.item;
      const labels = [...(answer.changes ?? []), ...(answer.fixes ?? [])].map((c) => c.label);
      const offered = labels.length ? `\n\n(Offered as buttons: ${labels.join("; ")}.)` : "";
      mine.history = [...mine.history, { who: "you", text: q.skill ? `/${q.skill} ${q.text}`.trim() : q.text }, { who: "ai", text: answer.text + offered }];
      addTo(mine, { kind: "ai", answer });
      const design = answer.design?.trim();
      return design ? { design, session: mine } : null;
    } catch (e) {
      failed(t, e);
      return null;
    }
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

  const { replying, doing, designSay, checkDraft, importDraft } = useDesign({ session, viewing, project, skills, loadSkills, pipelines, change, addTo, showDraft, withAi, waitOn, failed, note, go, dock: () => setFull(false) });
  say.current = designSay;

  // ── reporting an issue ──

  const { reportDetails, retakeShot, patchReport, startReport, reportSay } = useReport({
    page: nav.page,
    viewing,
    full,
    reporting,
    session,
    skills,
    loadSkills,
    change,
    addTo,
    nextId,
    withAi,
    waitOn,
    failed,
    note,
    begin: (shot) => {
      setBrowsing(null);
      setPending(null);
      if (designing) add({ kind: "design", on: false });
      add({ kind: "report", on: true, ...shot });
      input.current?.focus();
    },
  });
  const stopReporting = () => {
    add({ kind: "report", on: false });
    input.current?.focus();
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

  const { askSkill, askQuestion } = askingFor({ project, page: nav.page, viewing, skills, loadSkills, pipelines, onePipeline, go, addTo, waitOn, askAi, setAskAbout });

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
    await handOff(await withAi((t) => askSkill(t, s, rest)));
  };
  /** A plain question: sent straight to the AI with what the owner is looking at. */
  const question = async (q: string) => handOff(await withAi((t) => askQuestion(t, q)));
  const slash = slashCommands({ project, viewing, paused, commands, loadCommands, skills, loadSkills, pipelines, onePipeline, go, openWork, add, note, setPending, startNew, runEngine, runSkill });

  const submit = async (raw: string) => {
    const p = parseInput(raw);
    if (p.kind === "empty") return;
    if (pending) setPending(null);
    if (typing.current.typed.at(-1) !== raw.trim()) typing.current.typed.push(raw.trim());
    typing.current.recall = -1;
    // /clear starts a new conversation; it isn't part of the old one.
    if (!(p.kind === "slash" && p.name === "clear")) add({ kind: "you", text: raw.trim() });
    try {
      if (p.kind === "question") await (reporting ? reportSay(p.text) : designing ? designSay(p.text) : question(p.text));
      else await slash(p.name, p.rest);
    } catch (e) {
      note((e as Error).message, "bad");
    }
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

  // Escape backs out one step at a time: the completion list, a waiting confirm, History, then the panel.
  const onEscape = (e: KeyboardEvent) => {
    if (e.key !== "Escape") return;
    e.stopPropagation();
    if (composer.current?.closeOptions()) return;
    if (pending) cancel();
    else if (!browsing && entries.some((x) => x.kind === "report-draft" && x.ready && !x.filed)) change(session.current, (xs) => xs.map((x) => (x.kind === "report-draft" && x.ready && !x.filed ? { ...x, ready: false } : x)));
    else if (browsing) setBrowsing(null);
    else onClose();
  };

  const on = useStable<EntryHandlers>({
    onReportPatch: patchReport,
    onTakeShot: () => void retakeShot(),
    onReportFiled: (id, filed) => {
      patchReport(id, { filed, ready: false });
      add({ kind: "report", on: false });
    },
    onDraft: (what, d, into) => {
      if (drafting) return;
      setDrafting(true);
      void (what === "import" && into ? importDraft(d, into) : checkDraft(d)).catch((err) => note((err as Error).message, "bad")).finally(() => setDrafting(false));
    },
    onAction: runAction,
    onType: (t) => composer.current?.fill(t),
    onProviders: () => go("settings", { tab: "ai", view: "accounts" }),
    onCalls: () => go("runs"),
    onWork: (id) => runAction(openWork(id)),
    onFolder: () => void exec("assistant.open-skills").catch((err) => note((err as Error).message, "bad")),
  });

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
        <div className="as-log" ref={log} onScroll={(e) => (follow.current = atEnd(e.currentTarget))} data-testid="assistant-log" role="log" aria-live="polite" aria-label="Conversation">
          {entries.length === 0 && !pending && (
            <p className="dim small as-hint" data-testid="assistant-hint">
              {HINT}
            </p>
          )}
          {entries.map((e) => (
            <EntryView
              key={e.id}
              e={e}
              doing={e.kind === "thinking" ? doing : null}
              busy={(e.kind === "draft" || e.kind === "report-draft") && (asking || drafting)}
              projectName={project.id ? project.name : null}
              shot={reportMark?.shot}
              details={reportDetails}
              {...on}
            />
          ))}
          {pending?.type === "cancel" && <CancelCard pending={pending} onPick={(after) => setPending({ ...pending, after })} onKeep={() => (cancel(), input.current?.focus())} onCancel={() => (chooseCancel(), input.current?.focus())} />}
          {pending?.type === "run" && <RunCard pending={pending} onRun={() => (confirm(), input.current?.focus())} onCancel={() => (cancel(), input.current?.focus())} />}
        </div>
      )}

      <Composer
        ref={composer}
        input={input}
        typing={typing}
        names={names}
        commands={commands}
        skills={skills}
        asking={asking}
        pending={pending}
        placeholder={pending?.type === "cancel" ? "Answer the question and click Cancel; Esc keeps it" : pending ? "Ctrl+Enter runs it, Esc cancels" : reporting ? "Describe the problem or the feature, or type /" : designing ? "Say what you want the pipeline to do, or type /" : "Ask a question, or type /"}
        saveError={saveError}
        layout={`${width} ${full} ${!!browsing}`}
        onSend={(t) => void submit(t)}
        onConfirm={confirm}
        onStop={stopTurn}
        note={note}
      />
    </aside>
  );
}
