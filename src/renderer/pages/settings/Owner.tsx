import { useEffect, useState } from "react";
import { Err, Field, Loading, Toggle } from "../../components";
import { call, useAction, useCall } from "../../lib";
import "./settings.css";

/**
 * You (Settings → App): your name, how Night Shift tells you an Ask me step is waiting (Windows
 * notifications, and optionally a message through one connector tool), and quiet hours.
 */

interface Owner {
  name?: string;
  notify?: { connector: string; tool: string; input: unknown };
}
interface NotifySettings {
  enabled: boolean;
  quiet: { from: string; to: string } | null;
  flash: boolean;
}

const VARS = "{question}, {title}, {id}, {pipeline}, {url}";

export function OwnerCard() {
  const owner = useCall<Owner>("owner.get", {}, ["config.changed", "app.ready"]);
  const connectors = useCall<{ id: string; name: string; type: string; enabled: boolean }[]>("connector.list", {}, ["config.changed"]);
  const [draft, setDraft] = useState<Owner | null>(null);
  const [inputText, setInputText] = useState("");
  const act = useAction();
  useEffect(() => {
    if (owner.data && draft === null) {
      setDraft(owner.data);
      setInputText(owner.data.notify ? JSON.stringify(owner.data.notify.input ?? {}, null, 2) : "");
    }
  }, [owner.data, draft]);
  const tools = useCall<{ name: string; access: string; description: string }[]>(draft?.notify?.connector ? "connector.tools" : null, { id: draft?.notify?.connector }, ["config.changed"]);
  if (owner.error) return <Err error={owner.error} />;
  if (!draft) return <Loading />;
  const n = draft.notify;
  const save = () =>
    act
      .run(async () => {
        let input: unknown = {};
        if (n) {
          try {
            input = inputText.trim() ? JSON.parse(inputText) : {};
          } catch {
            throw new Error("The message input isn't valid JSON.");
          }
        }
        return call<Owner>("owner.set", { name: draft.name, ...(n ? { notify: { ...n, input } } : {}) });
      }, "Saved.")
      .then((r) => r && (owner.setData(r), setDraft(r)));
  return (
    <section className="card" data-testid="owner">
      <h2>You</h2>
      <p className="dim small">Ask me steps come to you: they show in Needs you, and Night Shift tells you one is waiting.</p>
      <Field label="Your name">
        <input value={draft.name ?? ""} onChange={(e) => setDraft({ ...draft, name: e.target.value || undefined })} data-testid="owner-name" />
      </Field>
      <DesktopNotices />
      <div className="set-block">
        <h3 className="cap">Also message me</h3>
        <Toggle
          on={!!n}
          onChange={(on) => setDraft({ ...draft, notify: on ? { connector: connectors.data?.[0]?.id ?? "", tool: "", input: {} } : undefined })}
          disabled={!connectors.data?.length}
          label="Send a message when a question is waiting"
        />
        {!connectors.data?.length && <p className="dim small">Add a connector (Slack, email…) first.</p>}
        {n && (
          <>
            <div className="row">
              <Field label="Connector">
                <select value={n.connector} onChange={(e) => setDraft({ ...draft, notify: { ...n, connector: e.target.value, tool: "" } })}>
                  {(connectors.data ?? []).map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name} ({c.type})
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Tool">
                <select value={n.tool} onChange={(e) => setDraft({ ...draft, notify: { ...n, tool: e.target.value } })} data-testid="owner-tool">
                  <option value="">Choose…</option>
                  {(tools.data ?? [])
                    .filter((t) => t.access === "write")
                    .map((t) => (
                      <option key={t.name} value={t.name} title={t.description}>
                        {t.name}
                      </option>
                    ))}
                </select>
              </Field>
            </div>
            <Field label="Input (JSON)" help={`The tool's input. Text in it may use ${VARS}.`}>
              <textarea className="mono" rows={4} value={inputText} onChange={(e) => setInputText(e.target.value)} placeholder={'{ "channel": "@me", "text": "{title}: {question} {url}" }'} />
            </Field>
          </>
        )}
      </div>
      <div className="row">
        <span className="grow" />
        <button className="primary" disabled={act.busy || (!!n && (!n.connector || !n.tool))} title={n && !n.tool ? "Choose the tool that sends the message" : undefined} onClick={() => void save()} data-testid="owner-save">
          Save
        </button>
      </div>
      <Err error={act.error ?? connectors.error ?? tools.error} />
      {act.done && <p className="ok-text small">{act.done}</p>}
    </section>
  );
}

/** Windows notifications: on or off, and quiet hours (held notices arrive as one when they end). */
function DesktopNotices() {
  const s = useCall<NotifySettings>("notify.settings", {}, ["app.ready"]);
  const act = useAction();
  const set = (patch: Partial<NotifySettings>) => void act.run(() => call<NotifySettings>("notify.set", patch)).then((r) => r && s.setData(r));
  const d = s.data;
  const time = /^\d{1,2}:\d{2}$/;
  return (
    <div className="set-block" data-testid="desktop-notices">
      <h3 className="cap">Windows notifications</h3>
      {!d ? (
        s.error ? null : (
          <Loading />
        )
      ) : (
        <div className="row">
          <Toggle on={d.enabled} disabled={act.busy} onChange={(v) => set({ enabled: v })} label="Show a Windows notification" />
          <Toggle on={d.flash} disabled={act.busy} onChange={(v) => set({ flash: v })} label="Flash the taskbar button" />
          <Toggle on={!!d.quiet} disabled={act.busy || !d.enabled} onChange={(v) => set({ quiet: v ? { from: "22:00", to: "07:00" } : null })} label="Quiet hours" />
          {d.quiet && (
            <>
              <label className="set-inline">
                from
                <input type="time" className="mono" aria-label="Quiet hours start" value={d.quiet.from.padStart(5, "0")} disabled={!d.enabled} onChange={(e) => time.test(e.target.value) && set({ quiet: { from: e.target.value, to: d.quiet!.to } })} />
              </label>
              <label className="set-inline">
                to
                <input type="time" className="mono" aria-label="Quiet hours end" value={d.quiet.to.padStart(5, "0")} disabled={!d.enabled} onChange={(e) => time.test(e.target.value) && set({ quiet: { from: d.quiet!.from, to: e.target.value } })} />
              </label>
            </>
          )}
        </div>
      )}
      <p className="dim small">The taskbar button flashes while something needs you and the window is in the background. Notifications are shown when something needs you, a provider needs a sign-in, or a step fails. During quiet hours they are held and arrive as one when the hours end.</p>
      <Err error={s.error ?? act.error} />
    </div>
  );
}
