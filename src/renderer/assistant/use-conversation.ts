import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { type Action, type Draft, type Entry, type NewEntry, newSession, type Pending, type Said, type Session } from "./entries";
import { exec } from "./exec";

/**
 * The conversation on screen: its entries, saved as they change, and the ones opened in its place from
 * History. Other conversations are written to here too, since an answer may land after the owner moved on.
 */
export function useConversation(follow: RefObject<boolean>) {
  const [entries, setEntries] = useState<Entry[]>([]);
  const [pending, setPending] = useState<Pending | null>(null);
  /** The History view: which list it shows, or null when the conversation is shown. */
  const [browsing, setBrowsing] = useState<"recent" | "archived" | null>(null);
  const [sessionId, setSessionId] = useState<number | null>(null);
  /** Why the open conversation couldn't be saved (shown under the box, not as an entry, which would save again). */
  const [saveError, setSaveError] = useState<string | null>(null);
  /** The conversation an AI answer is on its way to, so reopening it from History picks up that answer. */
  const asked = useRef<Session | null>(null);
  const seq = useRef(0);
  /** The conversation on screen: its saved id, its entries and what the AI is sent as the conversation so far. */
  const session = useRef<Session>(newSession());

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

  /** The conversation on screen was archived or deleted: a new one takes its place. */
  const forget = () => {
    session.current = newSession();
    setSessionId(null);
    seq.current = 0;
    setEntries([]);
    setPending(null);
  };

  return { entries, pending, setPending, browsing, setBrowsing, sessionId, saveError, asked, session, add, note, show, startNew, openSaved, change, nextId, addTo, showDraft, forget };
}
