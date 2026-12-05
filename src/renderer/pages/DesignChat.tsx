import { useEffect, useRef, useState } from "react";
import { Empty, Err, Loading } from "../components";
import { call, useAction, useCall, useNav } from "../lib";

/**
 * "Design a pipeline": a chat that runs the pipeline-designer interview with your own AI provider
 * settings. The AI can only read what's installed and write a draft file; you import it here.
 */

interface Message {
  who: "you" | "ai" | "note";
  text: string;
  at: number;
}
interface Summary {
  pipelines: { id: string; name: string; watches: string[]; kinds: string[] }[];
  connectors: { id: string; name: string; type: string }[];
  workers: { id: string; name: string; role: string; module: string; writes: string[] }[];
  secrets: { scope: string; id: string; name: string }[];
  droppedPromptFiles: { worker: string; key: string; path: string }[];
}
interface Draft {
  id: string;
  path: string;
  ok: boolean;
  error?: string;
  summary?: Summary;
}
interface Chat {
  id: string;
  messages: Message[];
  replying: boolean;
  draft: Draft | null;
  imported: { pipelines: string[]; secrets: Summary["secrets"]; droppedPromptFiles: Summary["droppedPromptFiles"] } | null;
}
interface Shown {
  chat: Chat | null;
  providers: number;
  folder: string;
}

const TOPICS = ["design.changed", "config.changed", "app.ready"];

export function DesignChat({ onBack, onOpen }: { onBack(): void; onOpen(id: string): void }) {
  const nav = useNav();
  const [id, setId] = useState<string | null>(null);
  const shown = useCall<Shown>("design.show", id ? { id } : {}, TOPICS);
  const act = useAction();
  const chat = shown.data?.chat ?? null;
  useEffect(() => {
    if (chat && !id) setId(chat.id);
  }, [chat, id]);

  const fresh = () =>
    void act.run(() => call<Chat>("design.start")).then((c) => {
      if (c) setId(c.id);
    });

  if (shown.error && !shown.data) return <Err error={shown.error} />;
  if (!shown.data) return <Loading />;
  const noProvider = shown.data.providers === 0;
  return (
    <div className="stack" data-testid="design-chat">
      <section className="card">
        <div className="row">
          <button onClick={onBack}>← Pipelines</button>
          <h2 style={{ margin: 0 }}>Design a pipeline</h2>
          <span className="grow" />
          {chat && (
            <button disabled={act.busy || chat.replying} onClick={fresh}>
              New chat
            </button>
          )}
        </div>
        <p className="dim small">
          Say what you want Night Shift to do. The AI asks about one topic at a time, then writes a draft pipeline file to <code>{shown.data.folder}</code> and checks it. It uses your provider and model settings (Settings → Models, "default"), can't import anything or change
          settings, and never needs a password or key: you set secrets after importing. Don't paste them here.
        </p>
        {noProvider && (
          <div className="row" role="alert">
            <span className="badge amber">No AI provider is set up</span>
            <span className="small">The designer talks through your own AI provider.</span>
            <button className="link" onClick={() => nav.go("settings", { tab: "providers" })}>
              Add a provider
            </button>
          </div>
        )}
        <Err error={act.error} />
        {!chat ? (
          <div className="row">
            <button className="primary" disabled={act.busy || noProvider} onClick={fresh}>
              Start
            </button>
          </div>
        ) : (
          <Conversation chat={chat} disabled={noProvider} />
        )}
      </section>
      {chat?.draft && <DraftCard chat={chat} onOpen={onOpen} />}
    </div>
  );
}

function Conversation({ chat, disabled }: { chat: Chat; disabled: boolean }) {
  const nav = useNav();
  const act = useAction();
  const [text, setText] = useState("");
  const [live, setLive] = useState<string[]>([]);
  const end = useRef<HTMLLIElement>(null);
  useEffect(
    () =>
      window.nightShift.on("design.event", (ev) => {
        const e = ev as { chat: string; type: string; text?: string };
        if (e.chat !== chat.id || !e.text) return;
        if (e.type === "text") setLive((l) => [...l.slice(-30), e.text!]);
        else if (e.type === "tool") setLive((l) => [...l.slice(-30), `↳ ${e.text}`]);
      }),
    [chat.id],
  );
  useEffect(() => {
    if (!chat.replying) setLive([]);
  }, [chat.replying]);
  useEffect(() => {
    end.current?.scrollIntoView?.({ block: "nearest" });
  }, [chat.messages.length, live.length]);
  const send = () => {
    const msg = text.trim();
    if (!msg) return;
    void act.run(() => call("design.say", { id: chat.id, text: msg }), "").then((r) => r !== undefined && setText(""));
  };
  const noProvider = act.error?.startsWith("No AI provider");
  return (
    <div aria-label="Design chat">
      {chat.messages.length === 0 && <Empty>Start with what you want it to do and where the work comes from, e.g. "Watch issues labelled needs-docs in my repo and write the docs".</Empty>}
      <ul className="plain" style={{ maxHeight: 420, overflowY: "auto" }} data-testid="design-messages">
        {chat.messages.map((m, i) => (
          <li key={i} style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere", margin: "6px 0" }} className={m.who === "note" ? "dim small" : undefined}>
            {m.who !== "note" && <strong>{m.who === "you" ? "You" : "Designer"}: </strong>}
            {m.text}
          </li>
        ))}
        {chat.replying && (
          <li className="dim small" style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
            {live.length ? live.join("\n") : "Thinking…"}
          </li>
        )}
        <li ref={end} aria-hidden="true" />
      </ul>
      <div className="row">
        <textarea
          className="grow"
          rows={2}
          placeholder={chat.replying ? "Replying…" : "Your answer (Enter sends, Shift+Enter for a new line)"}
          aria-label="Message to the designer"
          value={text}
          disabled={disabled}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              if (!chat.replying) send();
            }
          }}
        />
        {chat.replying ? (
          <button onClick={() => void act.run(() => call("design.stop", { id: chat.id }), "")}>Stop</button>
        ) : (
          <button className="primary" disabled={act.busy || disabled || !text.trim()} onClick={send}>
            Send
          </button>
        )}
      </div>
      <Err error={act.error} />
      {noProvider && (
        <button className="link" onClick={() => nav.go("settings", { tab: "providers" })}>
          Add a provider
        </button>
      )}
    </div>
  );
}

function DraftCard({ chat, onOpen }: { chat: Chat; onOpen(id: string): void }) {
  const nav = useNav();
  const act = useAction();
  const d = chat.draft!;
  const s = d.summary;
  const imported = chat.imported;
  return (
    <section className="card" data-testid="design-draft">
      <h2>Draft</h2>
      <p className="small">
        <code>{d.path}</code>{" "}
        {d.ok ? <span className="badge ok">passes its check</span> : <span className="badge red">doesn't pass yet</span>}
      </p>
      {!d.ok && <Err error={d.error} />}
      {d.ok && s && (
        <div className="small" data-testid="design-summary">
          {s.pipelines.map((p) => (
            <p key={p.id}>
              <b>{p.name}</b> <span className="dim">({p.id})</span>: watches {p.watches.join(", ") || "nothing yet"}; kinds of work: {p.kinds.join(", ") || "whatever the builders take"}.
            </p>
          ))}
          {s.connectors.length > 0 && <p>New connectors: {s.connectors.map((c) => `${c.name} (${c.type})`).join(", ")}.</p>}
          {s.workers.length > 0 && (
            <ul className="plain">
              {s.workers.map((w) => (
                <li key={w.id}>
                  {w.name} <span className="dim">({w.role}, {w.module})</span>
                  {w.writes.length > 0 && <span className="badge amber">may change {w.writes.join(", ")}</span>}
                </li>
              ))}
            </ul>
          )}
          {s.secrets.length > 0 && <p>Secrets to set after importing: {s.secrets.map((x) => `${x.name} (${x.scope} ${x.id})`).join(", ")}.</p>}
          {s.droppedPromptFiles.length > 0 && <p>Prompt files aren't imported (the workers keep their in-app prompts): {s.droppedPromptFiles.map((x) => x.path).join(", ")}.</p>}
          <p>Everything arrives with automation off.</p>
        </div>
      )}
      <Err error={act.error} />
      {imported ? (
        <div className="small" data-testid="design-imported">
          <p className="ok-text">Imported. Automation is off until you turn it on.</p>
          <div className="row">
            {imported.pipelines.map((p) => (
              <button key={p} onClick={() => onOpen(p)}>
                Open {p}
              </button>
            ))}
            {imported.secrets.length > 0 && (
              <button onClick={() => nav.go("settings", { tab: imported.secrets[0]!.scope === "worker" ? "workers" : "connectors", id: imported.secrets[0]!.id })}>Set secrets…</button>
            )}
          </div>
        </div>
      ) : (
        <div className="row">
          <span className="grow" />
          <button disabled={act.busy || chat.replying} onClick={() => void act.run(() => call("design.check", { id: chat.id }))} title="Checks the file again, e.g. after you edited it">
            Check again
          </button>
          <button className="primary" disabled={act.busy || chat.replying || !d.ok} onClick={() => void act.run(() => call("design.import", { id: chat.id }))}>
            Import
          </button>
        </div>
      )}
    </section>
  );
}
