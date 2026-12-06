import { useEffect, useState } from "react";
import { Empty, Err, Field, Loading, Toggle } from "../../components";
import { call, useAction, useCall, useProject } from "../../lib";
import { freeId, SlackChannelPick } from "./shared";
import "./settings.css";

/**
 * "Where to reach me" (Settings → App): the app-wide notices. A notice about one pipeline step is
 * set on that step in the Flow editor; these are where everything else goes (a budget reached, a
 * provider paused, the app needs you). Windows notifications and their quiet hours come first, then
 * the connectors that can send, then the rules. Night Shift decides what to say and when; the
 * connector delivers it. A rule limited to a project is how that project gets its own destination.
 */

interface Rule {
  id: string;
  name?: string;
  on: string[];
  connector: string;
  tool: string;
  input?: Record<string, unknown>;
  pipelines: string[];
  /** Only work in these projects; empty (or left out by an older engine) for any. */
  projects?: string[];
  enabled: boolean;
}
interface Channel {
  id: string;
  name: string;
  type: string;
}
interface NotifySettings {
  enabled: boolean;
  quiet: { from: string; to: string } | null;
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

export function ReachMe({ onAdd }: { onAdd(type: string): void }) {
  return (
    <section className="card" data-testid="reach-me">
      <h2>Where to reach me</h2>
      <p className="dim small">
        A notice about one pipeline step is set on that step, in the pipeline's Flow editor. This is where the rest goes: work that needs you or failed, a provider that signed out, a budget
        reached.
      </p>
      <DesktopNotices />
      <Rules onAdd={onAdd} />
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
      <p className="dim small">Shown when something needs you, a provider needs a sign-in, or work fails. During quiet hours they are held and arrive as one when the hours end.</p>
      <Err error={s.error ?? act.error} />
    </div>
  );
}

const stageWords = (on: string[]) =>
  STAGES.filter(([s]) => on.includes(s))
    .map(([, l]) => l.toLowerCase())
    .join(", ") || "never";

function Rules({ onAdd }: { onAdd(type: string): void }) {
  const rules = useCall<Rule[]>("notifications.list", {}, ["config.changed", "app.ready"]);
  const channels = useCall<Channel[]>("notifications.channels", {}, ["config.changed", "app.ready"]);
  const pipelines = useCall<{ id: string; name: string }[]>("pipeline.list", {}, ["config.changed", "app.ready"]);
  const [draft, setDraft] = useState<Rule[] | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const save = useAction();
  const test = useAction();
  const ruleTest = useAction();
  const [tested, setTested] = useState<string | null>(null);
  const project = useProject();
  useEffect(() => {
    if (rules.data && draft === null) setDraft(rules.data);
  }, [rules.data, draft]);

  if (rules.error) return <Err error={rules.error} />;
  if (!draft || !channels.data) return <Loading />;
  const cs = channels.data;
  const ps = pipelines.data ?? [];
  const pj = project.projects;
  const pjNames = (ids: string[]) => ids.map((id) => pj.find((x) => x.id === id)?.name ?? id).join(", ");
  const dirty = JSON.stringify(draft) !== JSON.stringify(rules.data);
  const upd = (i: number, patch: Partial<Rule>) => setDraft(draft.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const add = () => {
    const id = freeId("notice", draft.map((r) => r.id));
    setDraft([...draft, { id, on: ["failed", "needs_you"], connector: cs[0]!.id, tool: "send", pipelines: [], projects: [], enabled: true }]);
    setOpen(id);
  };

  return (
    <>
      <div className="set-block">
        <h3 className="cap">Other places</h3>
        {!cs.length ? (
          <Empty>No connector can send notices yet. Add one:</Empty>
        ) : (
          <ul className="set-rows" data-testid="notice-channels">
            {cs.map((c) => (
              <li key={c.id}>
                <b>{c.name}</b>
                <span className="mono small dim">{c.type}</span>
                <span className="grow" />
                {c.type === "slack" ? (
                  <span className="dim small">Each notice picks its channel; test it from the notice.</span>
                ) : (
                  <button className="ghost" disabled={test.busy} onClick={() => void test.run(() => call("notifications.test", { connector: c.id }), `Sent a test notice to ${c.name}.`)}>
                    Send test
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
        <Err error={test.error} />
        {test.done && <p className="ok-text small">{test.done}</p>}
        <div className="row">
          <span className="dim small">Add a place:</span>
          {KINDS.map(([t, label]) => (
            <button key={t} className="ghost" onClick={() => onAdd(t)}>
              {label}
            </button>
          ))}
        </div>
      </div>

      <div className="set-block">
        <h3 className="cap">Notices</h3>
        {!draft.length && <p className="dim small">None yet. Windows notifications above still reach you.</p>}
        {pj.length > 0 && (
          <p className="dim small" data-testid="notice-project-help">
            To give a project its own destination, limit a notice to it: e.g. work that needs you in {pj[0]!.name} → #{pj[0]!.id} on Slack.
          </p>
        )}
        <ul className="set-rows" data-testid="notice-rules">
          {draft.map((r, i) => {
            const ch = cs.find((c) => c.id === r.connector);
            const isOpen = open === r.id;
            const only = r.projects ?? [];
            return (
              <li key={r.id} className="set-rule">
                <div className="row">
                  <Toggle on={r.enabled} label="On" onChange={(v) => upd(i, { enabled: v })} />
                  <button className="link set-rule-name" aria-expanded={isOpen} onClick={() => setOpen(isOpen ? null : r.id)}>
                    {r.name || `When work is ${stageWords(r.on)}`}
                  </button>
                  <span className="dim small">
                    {r.name ? `${stageWords(r.on)} · ` : ""}
                    {r.pipelines.length ? `${r.pipelines.length} pipeline${r.pipelines.length === 1 ? "" : "s"}` : "every pipeline"}
                    {only.length ? ` · only for ${pjNames(only)}` : ""} → {ch?.name ?? `${r.connector} (can't send)`}
                  </span>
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
                  <button className="ghost" onClick={() => setOpen(isOpen ? null : r.id)}>
                    {isOpen ? "Close" : "Edit"}
                  </button>
                  <button className="ghost" onClick={() => setDraft(draft.filter((_, j) => j !== i))}>
                    Remove
                  </button>
                </div>
                {tested === r.id && <Err error={ruleTest.error} />}
                {tested === r.id && ruleTest.done && <p className="ok-text small">{ruleTest.done}</p>}
                {isOpen && (
                  <div className="set-rule-edit stack">
                    <div className="row">
                      <Field label="Name">
                        <input value={r.name ?? ""} placeholder="e.g. Failures to Discord" onChange={(e) => upd(i, { name: e.target.value || undefined })} />
                      </Field>
                      <Field label="Send through">
                        <select value={r.connector} onChange={(e) => upd(i, { connector: e.target.value })}>
                          {!ch && <option value={r.connector}>{r.connector} (can't send)</option>}
                          {cs.map((c) => (
                            <option key={c.id} value={c.id}>
                              {c.name}
                            </option>
                          ))}
                        </select>
                      </Field>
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
                    {(pj.length > 0 || only.length > 0) && (
                      <div className="row" data-testid="notice-projects">
                        <span>Only for</span>
                        <Toggle on={!only.length} label="Any project" onChange={(v) => upd(i, { projects: v ? [] : [project.id ?? pj[0]?.id].filter((x): x is string => !!x) })} />
                        {only.length > 0 && pj.map((x) => <Toggle key={x.id} on={only.includes(x.id)} label={x.name} onChange={(v) => upd(i, { projects: v ? [...only, x.id] : only.filter((y) => y !== x.id) })} />)}
                        {only.length > 0 && r.pipelines.length > 0 && <span className="dim small">Sent only for the chosen pipelines that are in these projects.</span>}
                      </div>
                    )}
                    {ch?.type === "slack" && (
                      <SlackChannelPick
                        connector={r.connector}
                        value={typeof r.input?.channel === "string" ? r.input.channel : undefined}
                        onChange={(c) => {
                          const { channel: _, ...rest } = r.input ?? {};
                          const next = c ? { ...rest, channel: c } : rest;
                          upd(i, { input: Object.keys(next).length ? next : undefined });
                        }}
                      />
                    )}
                    <Field label="Message (optional)" help={`Leave empty for the default message. May use ${VARS}.`}>
                      <input
                        className="mono"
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
                )}
              </li>
            );
          })}
        </ul>
        <div className="row">
          <button disabled={!cs.length} onClick={add}>
            Add a notice
          </button>
          <span className="dim small">When a pipeline step would send the same notice to the same place, it is sent once.</span>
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
            Save notices
          </button>
        </div>
        <Err error={save.error} />
        {save.done && !dirty && <p className="ok-text small">{save.done}</p>}
      </div>
    </>
  );
}
