import { useEffect, useState, type RefObject } from "react";
import { onAskInAssistant, onRunInAssistant, pipelineEditor, type AskAbout, type Viewing } from "../lib";
import { newSession, type Session } from "./entries";

/** A question waiting for its pipeline's canvas to open. */
export type Waiting = AskAbout & { until: number };

/** What other pages send the Assistant: a line to type for the owner, or a question about a pipeline. */
export function useRequests({ session, asked, viewing, askAbout, setAskAbout, show, setBrowsing, submit }: {
  session: RefObject<Session>;
  asked: RefObject<Session | null>;
  viewing: Viewing | null;
  askAbout: Waiting | null;
  setAskAbout(a: Waiting | null): void;
  show(s: Session): void;
  setBrowsing(b: null): void;
  submit(raw: string): Promise<void>;
}) {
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
}
