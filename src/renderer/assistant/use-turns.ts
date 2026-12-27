import { useRef, useState, type RefObject } from "react";
import { fingerprint, type ProjectScope } from "../lib";
import type { Asked } from "./ask";
import type { Action, Answer, Conversation, Entry, Session } from "./entries";
import { exec, type Failed } from "./exec";
import { oneAtATime, Stopped, type Turn } from "./turn";

/** The Assistant's turns with the AI, one at a time: what a turn waits for, how it fails, and asking a question in one. */
export function useTurns({
  session, asked, project, change, nextId, addTo, note,
}: Omit<Conversation, "waitOn"> & {
  session: RefObject<Session>;
  /** Set to the conversation the answer is on its way to. */
  asked: RefObject<Session | null>;
  project: ProjectScope;
  nextId(s: Session): number;
  note(text: string, tone?: "bad" | "ok", actions?: Action[]): void;
}) {
  const [asking, setAsking] = useState(false);
  const turns = useRef(oneAtATime<Session>()).current;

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

  return { asking, stop: turns.stop, withAi, waitOn, failed, askAi };
}
