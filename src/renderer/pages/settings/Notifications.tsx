import { useEffect, useState } from "react";
import { Empty, Err, Field, Loading, Toggle } from "../../components";
import { call, useAction, useCall } from "../../lib";
import { freeId, SlackChannelPick } from "./shared";

/**
 * Notifications: app-wide notices. Night Shift only decides *what* to say and *when*; how it's
 * delivered is up to the connector (Discord, Email, Slack, a webhook, or any module whose
 * connector has a `send` tool).
 */

interface Rule {
  id: string;
  name?: string;
  on: string[];
  connector: string;
  tool: string;
  input?: Record<string, unknown>;
  pipelines: string[];
  enabled: boolean;
}
interface Channel {
  id: string;
  name: string;
  type: string;
}

const STAGES: [string, string][] = [
  ["done", "Done"],
  ["failed", "Failed"],
  ["needs_you", "Needs you"],
  ["cancelled", "Cancelled"],
  ["monitoring", "Monitoring"],
  ["waiting", "Waiting"],
];

const KINDS: [string, string][] = [
  ["discord", "Discord"],
  ["email", "Email"],
  ["slack", "Slack"],
  ["webhook", "Webhook (Teams, others)"],
];

const VARS = "{{id}}, {{title}}, {{stage}}, {{outcome}}, {{reason}}, {{url}}, {{pipeline}}";

export function NotificationsTab({ onAdd }: { onAdd(type: string): void }) {
  const rules = useCall<Rule[]>("notifications.list", {}, ["config.changed", "app.ready"]);
  const channels = useCall<Channel[]>("notifications.channels", {}, ["config.changed", "app.ready"]);
  const pipelines = useCall<{ id: string; name: string }[]>("pipeline.list", {}, ["config.changed", "app.ready"]);
  const [draft, setDraft] = useState<Rule[] | null>(null);
  const save = useAction();
  const test = useAction();
  const ruleTest = useAction();
  const [tested, setTested] = useState<string | null>(null);
  useEffect(() => {
    if (rules.data && draft === null) setDraft(rules.data);
  }, [rules.data, draft]);

  if (rules.error) return <Err error={rules.error} />;
  if (!draft || !channels.data) return <Loading />;
  const cs = channels.data;
  const ps = pipelines.data ?? [];
  const dirty = JSON.stringify(draft) !== JSON.stringify(rules.data);
  const upd = (i: number, patch: Partial<Rule>) => setDraft(draft.map((r, j) => (j === i ? { ...r, ...patch } : r)));

  return (
    <div className="stack">
      <section className="card">
        <h2>Where notices go</h2>
        <p className="dim">
          Notices go out through a connector that can send: Discord, Email (Gmail with an app password, Outlook, any mail server), a Slack channel, a webhook, or a connector module you add. Night Shift decides what to say and when; the connector delivers it.
        </p>
        {!cs.length ? (
          <Empty>No connector can send notices yet. Add one:</Empty>
        ) : (
          <table className="list">
            <tbody>
              {cs.map((c) => (
                <tr key={c.id}>
                  <td>
                    <b>{c.name}</b> <span className="dim small">{c.type}</span>
                  </td>
                  <td style={{ textAlign: "right" }}>
                    {c.type === "slack" ? (
                      <span className="dim small">Each notice picks its channel; test it from the notice below.</span>
                    ) : (
                      <button disabled={test.busy} onClick={() => void test.run(() => call("notifications.test", { connector: c.id }), `Sent a test notice to ${c.name}.`)}>
                        Send test
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <Err error={test.error} />
        {test.done && <p className="ok-text small">{test.done}</p>}
        <div className="row">
          <span className="dim small">Add a channel:</span>
          {KINDS.map(([t, label]) => (
            <button key={t} className="ghost" onClick={() => onAdd(t)}>
              {label}
            </button>
          ))}
        </div>
      </section>

      <section className="card">
        <h2>Notices</h2>
        <p className="dim small">
          These apply to every pipeline, or only the ones you pick. A pipeline can also have its own notices (Pipelines → Deliver); when both would send to the same connector (and channel), it's sent once. Needs-you notices stay until you answer; the overview only changes their colour as they age.
        </p>
        <div className="list-rows">
          {draft.map((r, i) => (
            <div key={r.id} className="stack" style={{ gap: 6 }}>
              <div className="row">
                <Toggle on={r.enabled} label="On" onChange={(v) => upd(i, { enabled: v })} />
                <Field label="Name">
                  <input value={r.name ?? ""} placeholder="e.g. Failures to Discord" onChange={(e) => upd(i, { name: e.target.value || undefined })} />
                </Field>
                <Field label="Send through">
                  <select value={r.connector} onChange={(e) => upd(i, { connector: e.target.value })}>
                    {!cs.some((c) => c.id === r.connector) && <option value={r.connector}>{r.connector} (can't send)</option>}
                    {cs.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                </Field>
                <span className="grow" />
                <button
                  className="ghost"
                  disabled={ruleTest.busy}
                  title="Sends a test message the way this notice would."
                  onClick={() =>
                    void (setTested(r.id), ruleTest).run(
                      () => call("notifications.test", { connector: r.connector, tool: r.tool, channel: typeof r.input?.channel === "string" ? r.input.channel : undefined }),
                      `Sent a test notice${r.name ? ` for “${r.name}”` : ""}.`,
                    )
                  }
                >
                  Send test
                </button>
                <button className="ghost" onClick={() => setDraft(draft.filter((_, j) => j !== i))}>
                  Remove
                </button>
              </div>
              <div className="row">
                <span>When work is</span>
                {STAGES.map(([s, label]) => (
                  <Toggle key={s} on={r.on.includes(s)} label={label} onChange={(v) => upd(i, { on: v ? [...r.on, s] : r.on.filter((x) => x !== s) })} />
                ))}
              </div>
              <div className="row">
                <span>In</span>
                <Toggle on={!r.pipelines.length} label="Every pipeline" onChange={(v) => upd(i, { pipelines: v ? [] : ps.slice(0, 1).map((p) => p.id) })} />
                {r.pipelines.length > 0 &&
                  ps.map((p) => (
                    <Toggle key={p.id} on={r.pipelines.includes(p.id)} label={p.name} onChange={(v) => upd(i, { pipelines: v ? [...r.pipelines, p.id] : r.pipelines.filter((x) => x !== p.id) })} />
                  ))}
              </div>
              {cs.find((c) => c.id === r.connector)?.type === "slack" && (
                <SlackChannelPick
                  connector={r.connector}
                  value={typeof r.input?.channel === "string" ? r.input.channel : undefined}
                  onChange={(ch) => {
                    const { channel: _, ...rest } = r.input ?? {};
                    const next = ch ? { ...rest, channel: ch } : rest;
                    upd(i, { input: Object.keys(next).length ? next : undefined });
                  }}
                />
              )}
              {tested === r.id && <Err error={ruleTest.error} />}
              {tested === r.id && ruleTest.done && <p className="ok-text small">{ruleTest.done}</p>}
              <Field label="Message (optional)" help={`Leave empty for the default message. May use ${VARS}.`}>
                <input
                  value={typeof r.input?.text === "string" ? r.input.text : ""}
                  placeholder="e.g. {{pipeline}}: #{{id}} {{title}} is {{stage}} {{url}}"
                  onChange={(e) => {
                    const { text: _, ...rest } = r.input ?? {};
                    const next = e.target.value ? { ...rest, text: e.target.value } : rest;
                    upd(i, { input: Object.keys(next).length ? next : undefined });
                  }}
                />
              </Field>
            </div>
          ))}
        </div>
        <div className="row">
          <button
            disabled={!cs.length}
            onClick={() => setDraft([...draft, { id: freeId("notice", draft.map((r) => r.id)), on: ["failed", "needs_you"], connector: cs[0]!.id, tool: "send", pipelines: [], enabled: true }])}
          >
            Add a notice
          </button>
          <span className="grow" />
          {dirty && (
            <button className="ghost" onClick={() => setDraft(rules.data)}>
              Discard
            </button>
          )}
          <button
            className="primary"
            disabled={!dirty || save.busy || draft.some((r) => !r.on.length)}
            onClick={() => void save.run(() => call<Rule[]>("notifications.set", { rules: draft }), "Saved.").then((r) => r && (rules.setData(r), setDraft(r)))}
          >
            Save
          </button>
        </div>
        <Err error={save.error} />
        {save.done && !dirty && <p className="ok-text small">{save.done}</p>}
      </section>
    </div>
  );
}
