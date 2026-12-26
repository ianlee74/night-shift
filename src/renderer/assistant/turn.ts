/**
 * The Assistant asks the AI one thing at a time. A turn starts the moment something is sent, before
 * anything is read for it, so a second question sent meanwhile is refused rather than also asked
 * (and paid for), and it belongs to the conversation it was sent in, whichever is open later.
 */

/** Thrown into a turn's waits when the owner presses Stop. */
export class Stopped extends Error {
  constructor() {
    super("Stopped.");
  }
}

export interface Turn<S> {
  id: string;
  session: S;
  /** Waits for `p`, but no longer than until Stop. */
  until<T>(p: Promise<T>): Promise<T>;
}

export function oneAtATime<S>() {
  let now: { turn: Turn<S>; stop(): void } | null = null;
  let n = 0;
  return {
    /** Starts a turn in a conversation; null while another is going. */
    begin(session: S): Turn<S> | null {
      if (now) return null;
      let stop = () => {};
      const stopped = new Promise<never>((_, reject) => {
        stop = () => reject(new Stopped());
      });
      // Nobody may be waiting when it's stopped; the next wait sees it.
      stopped.catch(() => {});
      const turn: Turn<S> = { id: `ask-${Date.now().toString(36)}-${++n}`, session, until: (p) => (p.catch(() => {}), Promise.race([stopped, p])) };
      now = { turn, stop };
      return turn;
    },
    end(turn: Turn<S>) {
      if (now?.turn === turn) now = null;
    },
    /** Stops waiting for the turn that's going; its id, to stop the call itself. */
    stop(): string | null {
      now?.stop();
      return now?.turn.id ?? null;
    },
  };
}

/** Whether what's typed has to wait for the answer that's on its way: a question, or a skill that asks the AI. */
export function mustWait(p: { kind: "empty" } | { kind: "question" } | { kind: "slash"; name: string }, asking: boolean, aiSkills: readonly string[]): boolean {
  return asking && (p.kind === "question" || (p.kind === "slash" && aiSkills.includes(p.name)));
}

/** Whether a scrolled box is at its end, near enough: then what arrives is followed; scrolled up, it stays where it is. */
export const atEnd = (el: { scrollHeight: number; scrollTop: number; clientHeight: number }) => el.scrollHeight - el.scrollTop - el.clientHeight < 40;
