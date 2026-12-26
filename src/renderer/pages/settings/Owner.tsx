import { useMemo } from "react";
import { ConflictNote, Err, Field, FormProblems, Loading, StatusText, Toggle, useFormProblems, type JsonSchema } from "../../components";
import { useDraft } from "../../draft";
import { call, useAction, useCall } from "../../lib";
import { ToolInput, useTools } from "../../ToolInput";
import type { FieldOffer } from "../../template";
import { keepKeys, missingRequired, labelOf } from "../../../shared/form";
import "./settings.css";

/**
 * You (Settings → App): your name, how Night Shift tells you an Ask me step is waiting (Windows
 * notifications, and optionally a message through one connector tool, filled in as the tool's own
 * form), and quiet hours.
 */

interface Owner {
  name?: string;
  notify?: { connector: string; tool: string; input: unknown };
}

/** What a message's text fields may use: the question and the item it is about. */
const ASK: FieldOffer[] = [
  { name: "question", hint: "the question", group: "ask" },
  { name: "title", hint: "the item's title", group: "ask" },
  { name: "id", hint: "the item's number", group: "ask" },
  { name: "pipeline", hint: "the pipeline's name", group: "ask" },
  { name: "url", hint: "the item's link", group: "ask" },
];
const ASK_FIELDS = { offered: ASK, known: new Set(ASK.map((o) => o.name)) };
const ASK_HELP = "Text fields may use {{question}}, {{title}}, {{id}}, {{pipeline}} and {{url}}: type {{ to pick one. Example: {{title}}: {{question}} {{url}}";
interface NotifySettings {
  enabled: boolean;
  quiet: { from: string; to: string } | null;
  flash: boolean;
}

export function OwnerCard() {
  const owner = useCall<Owner>("owner.get", {}, ["config.changed", "app.ready"]);
  const connectors = useCall<{ id: string; name: string; type: string; enabled: boolean }[]>("connector.list", {}, ["config.changed"]);
  const edit = useDraft<Owner | null>(owner.data, { key: "owner", label: "your name and messages (You)" });
  const { value: draft, set: setDraft } = edit;
  const problems = useFormProblems();
  const act = useAction();
  const tools = useTools(draft?.notify?.connector || undefined);
  const n = draft?.notify;
  const tool = tools.data?.find((t) => t.name === n?.tool);
  const schema = (tool?.input ?? null) as JsonSchema | null;
  const missing = useMemo(() => missingRequired(schema, n?.input), [schema, n?.input]);
  const fields = ASK_FIELDS;
  if (owner.error && !owner.data) return <Err error={owner.error} />;
  if (!draft) return <Loading />;
  const fill = missing.length ? `Fill in ${labelOf(missing[0]!, schema?.properties?.[missing[0]!] ?? {})}` : undefined;
  const save = async () => {
    const r = await act.attempt(() => call<Owner>("owner.set", { name: draft.name, ...(n ? { notify: { ...n, input: n.input ?? {} } } : {}) }), "Saved.");
    if (r.ok) edit.accept(draft, r.value);
  };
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
                <select value={n.connector} onChange={(e) => setDraft({ ...draft, notify: { ...n, connector: e.target.value, tool: "", input: {} } })}>
                  {(connectors.data ?? []).map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name} ({c.type})
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Tool">
                <select
                  value={n.tool}
                  onChange={(e) => {
                    const next = tools.data?.find((t) => t.name === e.target.value);
                    setDraft({ ...draft, notify: { ...n, tool: e.target.value, input: keepKeys((next?.input ?? null) as JsonSchema | null, n.input) } });
                  }}
                  data-testid="owner-tool"
                >
                  <option value="">Choose…</option>
                  {n.tool && !(tools.data ?? []).some((t) => t.name === n.tool && t.access === "write") && <option value={n.tool}>{n.tool}</option>}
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
            <FormProblems.Provider value={problems.report}>
            <ToolInput
              connector={n.connector || undefined}
              type={connectors.data?.find((c) => c.id === n.connector)?.type}
              tool={n.tool || undefined}
              value={n.input ?? {}}
              onChange={(input) => setDraft({ ...draft, notify: { ...n, input } })}
              fields={fields}
              help={ASK_HELP}
            />
            </FormProblems.Provider>
          </>
        )}
      </div>
      <div className="row">
        <span className="grow" />
        <button className="primary" disabled={act.busy || !edit.dirty || edit.conflict || problems.list.length > 0 || (!!n && (!n.connector || !n.tool || missing.length > 0))} title={n && !n.tool ? "Choose the tool that sends the message" : (problems.list[0] ?? fill)} onClick={() => void save()} data-testid="owner-save">
          Save
        </button>
      </div>
      <ConflictNote what="This" draft={edit} />
      <Err error={act.error ?? connectors.error ?? tools.error} />
      <StatusText text={edit.dirty ? null : act.done} />
    </section>
  );
}

/** Windows notifications: on or off, and quiet hours (held notices arrive as one when they end). */
function DesktopNotices() {
  const s = useCall<NotifySettings>("notify.settings", {}, ["app.ready"]);
  const act = useAction();
  const set = (patch: Partial<NotifySettings>) => void act.attempt(() => call<NotifySettings>("notify.set", patch)).then((r) => r.ok && s.setData(r.value));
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
