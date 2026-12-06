import { useEffect, useState } from "react";
import { Err } from "../../components";
import { call, cls, useAction } from "../../lib";
import type { Step, VerifyCheck } from "./types";
import "./work.css";

/**
 * The owner's check: why, what to check, and the ways in (preview, folder, the build's own
 * session), then approve or send notes back to the builder. `plain` drops the card frame and
 * heading, for use inside the inspector.
 */
export function VerifyCard({ id, v, onDone, plain }: { id: number; v: VerifyCheck; onDone(): void; plain?: boolean }) {
  const act = useAction();
  const [notes, setNotes] = useState("");
  const [ticked, setTicked] = useState<Set<number>>(new Set());
  const busy = act.busy || v.held || !!v.chatting;
  return (
    <section className={cls(plain ? "wk-block" : "card", "wk-verify")} aria-label="Your check" data-testid={`verify-card-${id}`}>
      {!plain && <h2>Your check</h2>}
      {v.reason && <p>{v.reason}</p>}
      {v.checklist.length > 0 && (
        <>
          <div className="wk-cap">The builder asks you to check</div>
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
                  {c}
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
            onClick={() => void act.run(() => call("verify.preview", { id, stop: v.previewRunning }), v.previewRunning ? "Stopped the preview." : "Started the preview.").then(onDone)}
          >
            {v.previewRunning ? "Stop preview" : "Launch preview"}
          </button>
        )}
        {v.dir && (
          <button disabled={act.busy} title={v.dir} onClick={() => void act.run(() => call("verify.open-folder", { id }), "Opened the folder.")}>
            Open folder
          </button>
        )}
        {v.session && (
          <button
            disabled={busy}
            title="Continues the build's own session in a window of its own. Night Shift won't run it until you close that window."
            onClick={() => void act.run(() => call("verify.open-session", { id }), "Opened. Close that window when you're done.").then(onDone)}
          >
            Open in Claude Code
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
      {v.session && <VerifyChat id={id} v={v} onDone={onDone} />}
      {v.held && <p className="warn-box">Held by you: its session is open in another window. Close it to approve or ask for changes.</p>}
      <textarea
        rows={3}
        className="wk-notes"
        placeholder="What should change? (for Request changes)"
        aria-label="Notes for the builder"
        value={notes}
        onChange={(e) => setNotes(e.target.value)}
      />
      <div className="row">
        <button className="primary" disabled={busy} onClick={() => void act.run(() => call("verify.approve", { id }), "Approved; it goes on to delivery.").then(onDone)}>
          Approve and continue
        </button>
        <button
          disabled={busy || !notes.trim()}
          onClick={() => void act.run(() => call("verify.changes", { id, notes }), "Sent back to the builder.").then(() => (setNotes(""), onDone()))}
        >
          Request changes
        </button>
      </div>
      <Err error={act.error} />
      {act.done && <p className="ok-text small">{act.done}</p>}
    </section>
  );
}

/**
 * Talk to the build's own session while you check it: each message resumes that session and the
 * reply streams here. The conversation also lands with the item's events.
 */
function VerifyChat({ id, v, onDone }: { id: number; v: VerifyCheck; onDone(): void }) {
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
    if (!msg) return;
    void act.run(() => call("verify.chat", { id, text: msg }), "").then((r) => {
      if (r === undefined) return;
      setLog((l) => [...l.slice(-50), { who: "you", text: msg }]);
      setText("");
      onDone();
    });
  };
  return (
    <div aria-label="Chat with the build's session" className="wk-chat">
      {log.length > 0 && (
        <ul className="plain small wk-chat-log">
          {log.map((m, i) => (
            <li key={i}>
              <strong>{m.who === "you" ? "You" : "Builder"}:</strong> {m.text}
            </li>
          ))}
        </ul>
      )}
      <div className="row">
        <input
          className="grow"
          placeholder={v.chatting ? "Replying…" : "Ask the build's session something"}
          aria-label="Message to the build's session"
          value={text}
          disabled={v.held}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && !v.chatting && send()}
        />
        {v.chatting ? (
          <button onClick={() => void act.run(() => call("verify.chat-stop", { id }), "Stopped the reply.").then(onDone)}>Stop</button>
        ) : (
          <button disabled={act.busy || v.held || !text.trim()} onClick={send} title="Resumes the build's own session with your message (it already knows the work)">
            Send
          </button>
        )}
      </div>
      <Err error={act.error} />
    </div>
  );
}
