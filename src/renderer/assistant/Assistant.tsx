import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { cls, onDesignInAssistant, useNav, useProject, type PageId, type Params, type Viewing } from "../lib";
import { useStable } from "../stable";
import { asking as askingFor } from "./ask";
import { Composer, type ComposerHandle, type Typing } from "./Composer";
import { type Action, newSession, type Session, type Skill } from "./entries";
import { EntryView, type EntryHandlers } from "./EntryView";
import { exec } from "./exec";
import { Head } from "./Head";
import { History } from "./History";
import { MIN_WIDTH, usePanelWidth } from "./panel-width";
import { pendingCard } from "./pending-card";
import { CancelCard, RunCard } from "./PendingCards";
import { matchNamed, parseInput, type Named } from "./slash";
import { slashCommands } from "./slash-commands";
import { atEnd } from "./turn";
import { useChange } from "./use-change";
import { useCommands } from "./use-commands";
import { useConversation } from "./use-conversation";
import { useDesign } from "./use-design";
import { useReport } from "./use-report";
import { useRequests, type Waiting } from "./use-requests";
import { useTurns } from "./use-turns";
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
  const [full, setFull] = useState(false);
  const { width, handle } = usePanelWidth();
  /** Whether new entries are followed: unless the owner scrolled up to read. */
  const follow = useRef(true);
  const { entries, pending, setPending, browsing, setBrowsing, sessionId, saveError, asked, session, add, note, show, startNew, openSaved, change, nextId, addTo, showDraft, forget } = useConversation(follow);
  const { skills, commands, loadSkills, loadCommands, names } = useCommands();
  const { asking, stop, withAi, waitOn, failed, askAi } = useTurns({ session, asked, project, change, nextId, addTo, note });
  const input = useRef<HTMLTextAreaElement>(null);
  const log = useRef<HTMLDivElement>(null);
  /** The box's text and what was typed before it, kept while the panel is closed. */
  const typing = useRef<Typing>({ text: "", typed: [], recall: -1 });
  const composer = useRef<ComposerHandle>(null);
  /** A question waiting for its pipeline's canvas to open. */
  const [askAbout, setAskAbout] = useState<Waiting | null>(null);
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

  const go = (page: PageId, params?: Params) => nav.go(page, params);
  const openWork = (id: number): Action => ({ label: `Open #${id}`, go: { page: "work", params: { id: String(id) } } });
  const { applyChange } = useChange({ go, note, dock: () => setFull(false) });
  const runAction = (a: Action) => {
    if (a.go) (setFull(false), go(a.go.page, a.go.params));
    else if (a.type) void submit(a.type);
    else if (a.exec) void exec(a.exec).catch((err) => note((err as Error).message, "bad"));
    else if (a.change) void applyChange(a.change).catch((err) => note((err as Error).message, "bad"));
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

  /** Stop: ends the turn here at once, and asks the engine to end its call. */
  const stopTurn = () => {
    // The designer ends its own reply, and says so in its chat.
    if (replying) return void exec("design.stop", { id: replying }).catch((err) => note((err as Error).message, "bad"));
    const id = stop();
    if (id) void exec("assistant.stop", { turn: id }).catch(() => {});
  };

  // ── designing a pipeline ──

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

  const { runEngine, confirm, cancel, chooseCancel } = pendingCard({ pending, setPending, add, note, openWork });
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

  useRequests({ session, asked, viewing, askAbout, setAskAbout, show, setBrowsing, submit });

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
      <Head
        project={project}
        full={full}
        browsing={!!browsing}
        reporting={reporting && !browsing}
        designing={designing && !browsing}
        asking={asking}
        onNew={() => (startNew(), input.current?.focus())}
        onHistory={() => setBrowsing((b) => (b ? null : "recent"))}
        onFull={() => setFull((f) => !f)}
        onClose={onClose}
        onStopReporting={stopReporting}
        onStopDesigning={() => (add({ kind: "design", on: false }), input.current?.focus())}
      />

      {browsing ? (
        <History
          list={browsing}
          current={sessionId}
          onList={setBrowsing}
          onOpen={(id) => void openSaved(id).catch((err) => (setBrowsing(null), note((err as Error).message, "bad")))}
          onGone={(id) => {
            // Archiving or deleting the conversation on screen starts a new one.
            if (session.current.id === id) forget();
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
