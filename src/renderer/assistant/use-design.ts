import { useEffect, useState, type RefObject } from "react";
import { pipelineEditor, type PageId, type Params, type ProjectScope, type Viewing } from "../lib";
import { projectFor, type ProjectChoice } from "../pages/pipeline/parts";
import { discussedPipelines, mentionedPipelines } from "./context";
import type { Action, Conversation, DesignChat, Draft, DraftSummary, Entry, Session, SkillList } from "./entries";
import { exec, type Failed } from "./exec";
import type { Named } from "./slash";
import type { Turn } from "./turn";

/** A plain word on what the designer is doing, from the tool it called; null keeps the last one. */
function activity(tool: string): string | null {
  if (/write_draft/.test(tool)) return "Writing and checking the draft";
  if (/list_slack_channels/.test(tool)) return "Checking your Slack channels";
  if (/list_modules|read_catalog|list_templates|list_existing/.test(tool)) return "Looking up what Night Shift can do";
  return null;
}

/** Designing a pipeline in the conversation: the host's design chat, its replies, and the draft card's buttons. */
export function useDesign({
  session, viewing, project, skills, loadSkills, pipelines, change, addTo, showDraft, withAi, waitOn, failed, note, go, dock,
}: Conversation & {
  session: RefObject<Session>;
  viewing: Viewing | null;
  project: ProjectScope;
  skills: SkillList | null;
  loadSkills(): Promise<SkillList>;
  pipelines(): Promise<Named[]>;
  showDraft(s: Session, chat: string, d: Draft): void;
  withAi<T>(f: (t: Turn<Session>) => Promise<T>): Promise<T | undefined>;
  failed(t: Turn<Session>, e: unknown): void;
  note(text: string, tone?: "bad" | "ok", actions?: Action[]): void;
  go(page: PageId, params?: Params): void;
  /** Puts the panel beside the page. */
  dock(): void;
}) {
  /** The design chat replying now, and what it's doing (from the tools it calls). */
  const [replying, setReplying] = useState<string | null>(null);
  const [doing, setDoing] = useState<string | null>(null);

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
  const designSay = (msg: string): Promise<void> =>
    withAi(async (t) => {
      const mine = t.session;
      setDoing(null);
      waitOn(t, "The designer is thinking", true);
      const list = await loadSkills().catch(() => skills);
      if (list && list.providers === 0) return addTo(mine, { kind: "no-provider" });
      try {
        const chat = await t.until(designChat(mine));
        const was = (await t.until(exec<{ chat: DesignChat }>("design.show", { id: chat }))).chat;
        const before = was.messages.length;
        // Before it's sent, so Stop reaches the designer from the first moment.
        setReplying(chat);
        await exec("design.say", { id: chat, text: msg });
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
        failed(t, e);
      } finally {
        setReplying(null);
      }
    });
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
    dock();
    if (r.pipelines[0]) go("pipelines", { id: r.pipelines[0] });
  };

  return { replying, doing, designSay, checkDraft, importDraft };
}
