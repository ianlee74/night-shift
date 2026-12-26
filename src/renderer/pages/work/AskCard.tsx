import { useEffect, useState } from "react";
import { Err, StatusText } from "../../components";
import { LinkedText } from "../../LinkedText";
import { call, cls, useAction } from "../../lib";
import { emptyPicks, toAnswers, type Picks } from "./askAnswers";
import { AskQuestions } from "./AskQuestions";
import type { AskCardData, Step } from "./types";
import "./work.css";

/**
 * An Ask me step waiting on the owner: the question, what to check, the ways in (preview, folder,
 * the build's own session and a chat with it), then one button per output. A note goes with the
 * choice (a build that's sent back reads it). `plain` drops the card frame, for the inspector.
 */
export function AskCard({ id, v, onDone, plain }: { id: number; v: AskCardData; onDone(): void; plain?: boolean }) {
  const act = useAction();
  const [notes, setNotes] = useState("");
  const [ticked, setTicked] = useState<Set<number>>(new Set());
  const busy = act.busy || v.held || !!v.chatting;
  const qs = v.questions?.length ? v.questions : null;
  const [picks, setPicks] = useState<Picks>(() => emptyPicks(qs?.length ?? 0));
  const [typing, setTyping] = useState(false);
  // A new question starts with no answers, no note and nothing checked.
  useEffect(() => {
    setPicks(emptyPicks(qs?.length ?? 0));
    setNotes("");
    setTicked(new Set());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [v.needs]);
  const withAnswers = qs ? { answers: toAnswers(picks) } : {};
  const send = (choice: string) =>
    void act.attempt(() => call("needs.answer", { id: v.needs, choice, ...withAnswers, ...(notes.trim() ? { text: notes.trim() } : {}) }), `Answered: ${choice}.`).then((r) => r.ok && (setNotes(""), onDone()));
  return (
    <section
      className={cls(plain ? "wk-block" : "card", "wk-verify")}
      aria-label="Ask me"
      data-testid={`ask-card-${id}`}
      onFocus={(e) => setTyping(/^(INPUT|TEXTAREA)$/.test((e.target as HTMLElement).tagName) && (e.target as HTMLInputElement).type !== "checkbox")}
      onBlur={() => setTyping(false)}
    >
      {!plain && <h2>Asks you</h2>}
      <p className="wk-question">
        <LinkedText text={v.question} workId={id} />
      </p>
      {qs && <AskQuestions id={id} needs={v.needs} questions={qs} picks={picks} onChange={setPicks} goOn={v.goOn && v.choices.includes(v.goOn) ? v.goOn : null} paused={typing || busy} onGoOn={() => v.goOn && send(v.goOn)} />}
      {v.checklist.length > 0 && (
        <>
          <div className="wk-cap">Check</div>
          <ul className="plain">
            {v.checklist.map((c, i) => (
              <li key={i}>
                <label className="row">
                  <input
                    type="checkbox"
                    checked={ticked.has(i)}
                    onChange={() =>
                      setTicked((t) => {
                        const n = new Set(t);
                        if (n.has(i)) n.delete(i);
                        else n.add(i);
                        return n;
                      })
                    }
                  />
                  <span>
                    <LinkedText text={c} workId={id} />
                  </span>
                </label>
              </li>
            ))}
          </ul>
        </>
      )}
      <div className="row">
        {v.preview && (
          <button
            disabled={act.busy}
            title={v.preview}
            onClick={() => void act.run(() => call("ask.preview", { id, stop: v.previewRunning }), v.previewRunning ? "Stopped the preview." : "Started the preview.").then(onDone)}
          >
            {v.previewRunning ? "Stop preview" : "Launch preview"}
          </button>
        )}
        {v.dir && (
          <button disabled={act.busy} title={v.dir} onClick={() => void act.run(() => call("ask.open-folder", { id }), "Opened the folder.")}>
            Open folder
          </button>
        )}
        {v.session && (
          <button
            disabled={busy}
            title="Continues the AI work session in a window of its own. Night Shift won't run it until you close that window."
            onClick={() => void act.run(() => call("ask.open-session", { id }), "Opened. Close that window when you're done.").then(onDone)}
          >
            Open in {v.sessionApp ?? "Claude Code"}
          </button>
        )}
      </div>
      {(v.dir || v.preview || v.session) && (
        <dl className="wk-facts mono">
          {v.dir && (
            <>
              <dt>folder</dt>
              <dd>{v.dir}</dd>
            </>
          )}
          {v.preview && (
            <>
              <dt>preview</dt>
              <dd>
                {v.preview}
                {v.previewRunning ? " (running)" : ""}
              </dd>
            </>
          )}
          {v.session && (
            <>
              <dt>session</dt>
              <dd>{v.session}</dd>
            </>
          )}
        </dl>
      )}
      {v.session && <AskChat id={id} v={v} onDone={onDone} />}
      {v.held && <p className="warn-box">Held by you: its session is open in another window. Close it to answer.</p>}
      {v.source && (
        <p className="dim small" data-testid="ask-source">
          {v.source.url ? (
            <>
              Also asked on{" "}
              <a href={v.source.url} target="_blank" rel="noreferrer">
                {v.source.ref}
              </a>
              . The first reply there from someone who can write to the repo answers it.
            </>
          ) : (
            <>Being asked on {v.source.ref} too.</>
          )}{" "}
          Your answer and note here are posted there, where anyone who can see it can read them.
          {v.source.error && <span className="warn-text"> Last try failed: {v.source.error}</span>}
        </p>
      )}
      <textarea
        rows={2}
        className="wk-notes"
        placeholder="A note to go with your answer (optional; an AI Work step that's sent back reads it)"
        aria-label="Note with your answer"
        value={notes}
        onChange={(e) => setNotes(e.target.value)}
      />
      <div className="row">
        {v.choices.map((c, i) => (
          <button
            key={c}
            className={i === 0 ? "primary" : undefined}
            disabled={busy}
            onClick={() => send(c)}
            data-testid={`ask-choice-${c}`}
          >
            {c}
          </button>
        ))}
        {!v.choices.length && (
          <button className="primary" disabled={busy || !notes.trim()} onClick={() => void act.attempt(() => call("needs.answer", { id: v.needs, text: notes.trim() }), "Answered.").then((r) => r.ok && (setNotes(""), onDone()))}>
            Answer
          </button>
        )}
      </div>
      <Err error={act.error} />
      <StatusText text={act.done} />
    </section>
  );
}

/**
 * Talk to the build's own session while you check it: each message resumes that session and the
 * reply streams here. The conversation also lands with the item's events.
 */
function AskChat({ id, v, onDone }: { id: number; v: AskCardData; onDone(): void }) {
  const act = useAction();
  const [text, setText] = useState("");
  const [log, setLog] = useState<{ who: "you" | "it"; text: string }[]>([]);
  useEffect(
    () =>
      window.nightShift.on("run.event", (ev) => {
        const e = ev as { workId: number; chat?: boolean } & Step;
        if (e.workId !== id || !e.chat) return;
        if (e.type === "text" && e.text) setLog((l) => [...l.slice(-50), { who: "it", text: e.text! }]);
        else if (e.type === "tool" && e.text) setLog((l) => [...l.slice(-50), { who: "it", text: `↳ ${e.text}` }]);
      }),
    [id],
  );
  const send = () => {
    const msg = text.trim();
    if (!msg || act.busy || v.chatting || v.held) return;
    void act.attempt(() => call("ask.chat", { id, text: msg })).then((r) => {
      if (!r.ok) return;
      setLog((l) => [...l.slice(-50), { who: "you", text: msg }]);
      setText("");
      onDone();
    });
  };
  return (
    <div aria-label="Chat with the AI work session" className="wk-chat">
      {log.length > 0 && (
        <ul className="plain small wk-chat-log">
          {log.map((m, i) => (
            <li key={i}>
              <strong>{m.who === "you" ? "You" : "AI Work"}:</strong> {m.text}
            </li>
          ))}
        </ul>
      )}
      <div className="row">
        <input
          className="grow"
          placeholder={v.chatting ? "Replying…" : "Ask the AI work session something"}
          aria-label="Message to the AI work session"
          value={text}
          disabled={v.held}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && send()}
        />
        {v.chatting ? (
          <button onClick={() => void act.run(() => call("ask.chat-stop", { id }), "Stopped the reply.").then(onDone)}>Stop</button>
        ) : (
          <button disabled={act.busy || v.held || !text.trim()} onClick={send} title="Resumes the AI work session with your message (it already knows the work)">
            Send
          </button>
        )}
      </div>
      <Err error={act.error} />
    </div>
  );
}
