import { useState } from "react";
import { Err, Field } from "../../components";
import { call, useAction } from "../../lib";
import { SlackChannelPick } from "../settings/shared";
import { Bell } from "./FlowCanvas";
import { namedWorkers, ROLE_LABEL, type Channel, type Notify, type Pipeline, type Role, type Worker } from "./types";

/**
 * Notices on a step: "tell me when this worker…". Each one is a `notify` rule of the pipeline with
 * the step's worker on it, so it is saved with the draft (Apply). Only things the engine really
 * sends a notice for are offered.
 */

export interface StepEvent {
  id: string;
  /** Reads after "Tell me when it…". */
  label: string;
  on: string[];
  from?: string[];
}

const ASKS: StepEvent = { id: "asks", label: "has a question or needs your approval", on: ["needs_you"] };
const FAILS: StepEvent = { id: "fails", label: "fails after its retries", on: ["failed"] };

/** What each kind of step can tell you about. */
export const STEP_EVENTS: Record<Role, StepEvent[]> = {
  triage: [ASKS, FAILS, { id: "closes", label: "closes an item without any work", on: ["done"] }, { id: "waits", label: "has an item no builder can take yet (no route, or none free)", on: ["waiting"] }],
  builder: [ASKS, FAILS, { id: "check", label: "has work ready for you to check", on: ["verifying"] }],
  outlet: [ASKS, FAILS, { id: "delivered", label: "has delivered the result", on: ["done", "monitoring"] }],
  monitor: [ASKS, FAILS, { id: "finished", label: "finishes following up (the work is done)", on: ["done"] }, { id: "rework", label: "sends the work back to the builder", on: ["building"], from: ["monitoring"] }],
};

const same = (a: string[] | undefined, b: string[] | undefined) => (a ?? []).length === (b ?? []).length && (a ?? []).every((x) => (b ?? []).includes(x));
export const eventOf = (n: Notify, role: Role) => STEP_EVENTS[role].find((e) => same(e.on, n.on) && same(e.from, n.from));
/** A rule's "when", in words. */
export function whenText(n: Notify, role: Role | undefined) {
  const e = role && eventOf(n, role);
  if (e) return `it ${e.label}`;
  return `work is ${n.on.map((s) => s.replace("_", " ")).join(" or ")}${n.from?.length ? ` after ${n.from.join(" or ")}` : ""}`;
}
export function whereText(n: Notify, channels: Channel[]) {
  const c = channels.find((x) => x.id === n.connector);
  return `${c?.name ?? n.connector}${n.tool !== "send" ? ` (${n.tool})` : ""}`;
}

const VARS = "{{id}}, {{title}}, {{stage}}, {{outcome}}, {{reason}}, {{url}}, {{pipeline}}";

export function StepNotices({ p, set, worker, channels, onAddChannel }: { p: Pipeline; set(patch: Partial<Pipeline>): void; worker: Worker; channels: Channel[] | null; onAddChannel?(): void }) {
  const test = useAction();
  const [tested, setTested] = useState<number | null>(null);
  const events = STEP_EVENTS[worker.role];
  // Indexes into the pipeline's own list, so edits land on the right rule.
  const mine = p.notify.map((n, i) => ({ n, i })).filter((x) => x.n.worker === worker.id);
  const upd = (i: number, patch: Partial<Notify>) => set({ notify: p.notify.map((x, j) => (j === i ? { ...x, ...patch } : x)) });
  const setInput = (i: number, key: string, value: string | undefined) => {
    const { [key]: _, ...rest } = p.notify[i]!.input ?? {};
    const next = value ? { ...rest, [key]: value } : rest;
    upd(i, { input: Object.keys(next).length ? next : undefined });
  };
  const cs = channels ?? [];
  const add = (e: StepEvent) => set({ notify: [...p.notify, { on: e.on, ...(e.from ? { from: e.from } : {}), connector: cs[0]!.id, tool: "send", worker: worker.id }] });
  const unused = events.filter((e) => !mine.some((x) => eventOf(x.n, worker.role)?.id === e.id));

  return (
    <div data-testid="step-notices">
      <h3>
        <Bell /> Tell me when {worker.name}…
      </h3>
      {mine.map(({ n, i }) => {
        const ev = eventOf(n, worker.role);
        const ch = cs.find((c) => c.id === n.connector);
        return (
          <div key={i} className="pf-notice" data-testid="step-notice">
            <div className="pf-notice-line">
              <span className="dim small">When it</span>
              {ev ? (
                <select
                  aria-label="When"
                  value={ev.id}
                  onChange={(e) => {
                    const next = events.find((x) => x.id === e.target.value)!;
                    upd(i, { on: next.on, from: next.from });
                  }}
                >
                  {events.map((e) => (
                    <option key={e.id} value={e.id}>
                      {e.label}
                    </option>
                  ))}
                </select>
              ) : (
                <span title="Written by hand in the file; the Flow editor keeps it as it is.">{whenText(n, worker.role).replace(/^work is /, "is ")}</span>
              )}
              <span className="dim small">tell</span>
              <select aria-label="Where the notice goes" value={n.connector} onChange={(e) => upd(i, { connector: e.target.value, tool: "send", input: n.input?.text ? { text: n.input.text } : undefined })}>
                {!ch && <option value={n.connector}>{n.connector} (can't send)</option>}
                {cs.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
              <span className="grow" />
              <button
                className="ghost"
                disabled={test.busy || !ch}
                title="Sends a test message to where this notice goes. It works before you apply the draft."
                onClick={() => void (setTested(i), test).run(() => call("notifications.test", { connector: n.connector, tool: n.tool, channel: typeof n.input?.channel === "string" ? n.input.channel : undefined }), `Sent a test to ${ch?.name ?? n.connector}.`)}
              >
                Send a test
              </button>
              <button className="ghost" onClick={() => set({ notify: p.notify.filter((_, j) => j !== i) })} aria-label="Remove this notice">
                Remove
              </button>
            </div>
            {ch?.type === "slack" && n.tool === "send" && <SlackChannelPick connector={n.connector} value={typeof n.input?.channel === "string" ? n.input.channel : undefined} onChange={(v) => setInput(i, "channel", v)} />}
            {n.tool === "send" && (
              <Field label="Message (optional)" help={`Leave empty for the usual message. May use ${VARS}.`}>
                <input value={typeof n.input?.text === "string" ? n.input.text : ""} placeholder="e.g. {{pipeline}}: #{{id}} {{title}} {{url}}" onChange={(e) => setInput(i, "text", e.target.value || undefined)} />
              </Field>
            )}
            {tested === i && <Err error={test.error} />}
            {tested === i && test.done && <p className="ok-text small" style={{ margin: 0 }}>{test.done}</p>}
          </div>
        );
      })}
      {!channels ? (
        <p className="dim small">Looking for connectors that can send…</p>
      ) : !cs.length ? (
        <p className="dim small">
          No connector can send notices yet (Discord, Email, Slack, a webhook, or any connector with a send tool).{" "}
          {onAddChannel && (
            <button className="link" onClick={onAddChannel}>
              Add one in Settings
            </button>
          )}
        </p>
      ) : unused.length ? (
        <div className="pf-chips">
          <span className="dim small">{mine.length ? "Also when it" : "When it"}</span>
          {unused.map((e) => (
            <button key={e.id} className="pf-chip" onClick={() => add(e)} data-testid={`notice-add-${e.id}`}>
              + {e.label}
            </button>
          ))}
        </div>
      ) : null}
      <p className="pl-note" style={{ marginTop: 8 }}>
        A notice is fixed text with the item's details; no AI is used to send one. Saved with the draft when you press Apply.
      </p>
    </div>
  );
}

/** Every notice of the pipeline, by step, with the whole-pipeline ones last. */
export function NoticeSummary({ p, workers, channels }: { p: Pipeline; workers: Worker[]; channels: Channel[] }) {
  const ids = [...new Set([...namedWorkers(p), ...p.notify.map((n) => n.worker).filter((x): x is string => !!x)])];
  const whole = p.notify.filter((n) => !n.worker);
  return (
    <section className="card pf-side" data-testid="notice-summary">
      <h2>Every notice in {p.name}</h2>
      {ids.map((id) => {
        const w = workers.find((x) => x.id === id);
        const rules = p.notify.filter((n) => n.worker === id);
        return (
          <div key={id} className="pf-sum">
            <span className="mono small">
              {w?.name ?? id} <span className="dim">{w ? ROLE_LABEL[w.role].toLowerCase() : "no such worker"}</span>
            </span>
            {rules.length ? (
              rules.map((n, i) => (
                <div key={i} className="pf-sum-line">
                  <span className="what">{whenText(n, w?.role)}</span>
                  <span className="dim">→ {whereText(n, channels)}</span>
                </div>
              ))
            ) : (
              <span className="dim small">none</span>
            )}
          </div>
        );
      })}
      {whole.length > 0 && (
        <div className="pf-sum">
          <span className="mono small">
            whole pipeline <span className="dim">edited on Steps › Deliver</span>
          </span>
          {whole.map((n, i) => (
            <div key={i} className="pf-sum-line">
              <span className="what">{whenText(n, undefined)}</span>
              <span className="dim">→ {whereText(n, channels)}</span>
            </div>
          ))}
        </div>
      )}
      <p className="pl-note" style={{ borderTop: "1px solid var(--border)", paddingTop: 8 }}>
        The app's own desktop notifications for work that needs you or fails are separate from these. App-wide notices, if you have any, also apply.
      </p>
    </section>
  );
}
