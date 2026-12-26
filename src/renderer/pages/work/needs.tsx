import { useState } from "react";
import { Err, StatusText } from "../../components";
import { LinkedText } from "../../LinkedText";
import { age, call, cls, useAction } from "../../lib";
import { keepTicks, setTicks, ticksFor } from "./ticks";
import { waitColor, type Action, type Need } from "./types";
import "./work.css";

/**
 * What waits for the owner on a work item, besides an Ask me (which has its own card): a failed
 * step (Retry or Stop branch), an AI that couldn't pick an output (pick it), a schedule that found
 * the same thing again (run it again or skip), a module function's question (answer it), and an
 * approval (every proposed action with approve or reject plus a note). Approvals from one step for
 * the same tool can be approved together.
 */

/** What a need is, from its `worker` ("<kind>:<step>"). */
const KINDS: Record<string, string> = { error: "A step failed", decide: "Pick the way on", repeat: "It came back", trust: "From someone who can't write to the repo", fn: "A step asks", ask: "Ask me" };
const kindOf = (n: Need) => n.worker.split(":")[0] ?? "";
const stepOf = (n: Need) => n.worker.split(":").slice(1).join(":");

/** One open need, as a question or an approval. */
export function NeedBlock({ n, now, onDone }: { n: Need; now: number; onDone(): void }) {
  return n.actions.length ? <Approval n={n} now={now} onDone={onDone} /> : <Question n={n} now={now} onDone={onDone} />;
}

function Waiting({ n, now }: { n: Need; now: number }) {
  return (
    <div className="row small">
      <span className="dim">
        {KINDS[kindOf(n)] ?? kindOf(n)} · step <span className="mono">{stepOf(n) || n.stage}</span>
      </span>
      <span className="grow" />
      <span className={cls("badge", waitColor(n.created_at, now))}>waiting {age(now - n.created_at)}</span>
    </div>
  );
}

function ActionView({ a, i, of, workId }: { a: Action; i: number; of: number; workId: number }) {
  return (
    <div className="wk-action">
      <div className="wk-cap">
        Proposed action {i + 1} of {of}
      </div>
      <div className="mono wk-soft">
        connector {a.connector} · tool {a.tool}
      </div>
      <div className="wk-quote">
        <LinkedText text={a.summary} workId={workId} />
      </div>
      <details>
        <summary className="dim small">Input</summary>
        <pre className="wk-code">{JSON.stringify(a.input, null, 2)}</pre>
      </details>
      {a.link && (
        <div className="dim small mono">
          <LinkedText text={a.link} workId={workId} />
        </div>
      )}
    </div>
  );
}

function Reject({ id, onDone }: { id: number; onDone(): void }) {
  const [note, setNote] = useState("");
  const act = useAction();
  return (
    <>
      <input placeholder="Note back to the step (optional)" aria-label="Note" value={note} onChange={(e) => setNote(e.target.value)} className="grow" />
      <button className="danger" disabled={act.busy} onClick={() => void act.attempt(() => call("needs.reject", { id, note: note || undefined })).then((r) => r.ok && onDone())}>
        Reject
      </button>
      <Err error={act.error} />
    </>
  );
}

function Approval({ n, now, onDone }: { n: Need; now: number; onDone(): void }) {
  const act = useAction();
  return (
    <section className="wk-block wk-need" data-testid={`need-${n.id}`} aria-label="Approval">
      <Waiting n={n} now={now} />
      <p className="wk-question">
        <LinkedText text={n.question} workId={n.work_id} />
      </p>
      {n.actions.map((a, i) => (
        <ActionView key={a.id} a={a} i={i} of={n.actions.length} workId={n.work_id} />
      ))}
      <div className="row">
        <button className="primary" disabled={act.busy} onClick={() => void act.attempt(() => call("needs.approve", { ids: [n.id] })).then((r) => r.ok && onDone())}>
          Approve
        </button>
        <Reject id={n.id} onDone={onDone} />
      </div>
      <Err error={act.error} />
    </section>
  );
}

function Question({ n, now, onDone }: { n: Need; now: number; onDone(): void }) {
  const [text, setText] = useState("");
  const act = useAction();
  const choices = Array.isArray(n.choices) ? n.choices.map((c) => [c, c] as const) : n.choices ? Object.entries(n.choices) : [];
  // Only a module function's question takes a written answer or a reject; the rest are a choice
  // (a note may go with it, and later steps read it as {feedback}).
  const free = kindOf(n) === "fn" || !choices.length;
  const answer = (a: { text?: string; choice?: string }) => void act.attempt(() => call("needs.answer", { id: n.id, ...a, ...(!free && text.trim() ? { text: text.trim() } : {}) })).then((r) => r.ok && onDone());
  return (
    <section className="wk-block wk-need" data-testid={`need-${n.id}`} aria-label="Question">
      <Waiting n={n} now={now} />
      <p className="wk-question">
        <LinkedText text={n.question} workId={n.work_id} />
      </p>
      {choices.length > 0 && (
        <div className="row">
          {choices.map(([k, label]) => (
            <button key={k} disabled={act.busy} onClick={() => answer({ choice: k })} data-testid={`need-choice-${n.id}-${k}`}>
              {label}
            </button>
          ))}
        </div>
      )}
      <div className="row">
        <textarea
          rows={2}
          className="grow"
          placeholder={free ? (choices.length ? "Or write an answer" : "Your answer") : "A note to go with your choice (optional)"}
          aria-label={free ? "Answer" : "Note"}
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
        {free && (
          <button className="primary" disabled={act.busy || !text.trim()} onClick={() => answer({ text })}>
            Answer
          </button>
        )}
      </div>
      {kindOf(n) === "fn" && (
        <div className="row">
          <Reject id={n.id} onDone={onDone} />
        </div>
      )}
      <Err error={act.error} />
    </section>
  );
}

/** What makes approvals one group: the step that asks and the tools they'd use. */
export const groupKey = (n: Need) => `${n.worker}|${[...new Set(n.actions.map((a) => `${a.connector}.${a.tool}`))].sort().join(",")}`;

/** Approvals grouped by step and the tool(s) they'd use; only groups of two or more. */
export function approvalGroups(needs: Need[]): Need[][] {
  const groups = new Map<string, Need[]>();
  for (const n of needs) {
    if (!n.actions.length) continue;
    const k = groupKey(n);
    groups.set(k, [...(groups.get(k) ?? []), n]);
  }
  return [...groups.values()].filter((g) => g.length > 1).sort((a, b) => Math.min(...a.map((x) => x.created_at)) - Math.min(...b.map((x) => x.created_at)));
}

/** Several alike approvals as one checklist with a single "Approve selected"; every proposed action stays in view, and each can be rejected or opened on its own. */
export function ApprovalGroup({ needs, now, onDone, onOpen }: { needs: Need[]; now: number; onDone(): void; onOpen(workId: number): void }) {
  const act = useAction();
  const first = needs[0]!;
  const group = groupKey(first);
  const [, redraw] = useState(0);
  const ticks = ticksFor(group, needs.map((n) => n.id));
  const tick = (ids: number[], on: boolean) => {
    keepTicks(group, setTicks(ticks, ids, on));
    redraw((x) => x + 1);
  };
  const picked = ticks.on;
  const fresh = needs.filter((n) => ticks.fresh.has(n.id)).length;
  const tools = [...new Set(first.actions.map((a) => `${a.connector} · ${a.tool}`))].join(", ");
  const live = needs.filter((n) => picked.has(n.id)).map((n) => n.id);
  return (
    <section className="wk-group" data-testid="need-group" aria-label={`${needs.length} approvals from ${stepOf(first)}`}>
      <div className="wk-group-head">
        <span>
          {needs.length} approvals from <span className="mono">{stepOf(first)}</span>
        </span>
        <span className="dim small mono">{tools}</span>
        {fresh > 0 && (
          <span className="badge amber" role="status">
            {fresh} new, not selected
          </span>
        )}
        <span className="grow" />
        <button className="ghost" disabled={act.busy} onClick={() => tick(needs.map((n) => n.id), live.length < needs.length)}>
          {live.length < needs.length ? "Select all" : "Select none"}
        </button>
        <button
          className="primary"
          disabled={act.busy || !live.length}
          onClick={() => {
            void act
              .run(
                () => call<{ id: number; ok: boolean; error?: string }[]>("needs.approve", { ids: live }),
                (r) => {
                  const bad = r.filter((x) => !x.ok);
                  return bad.length ? `${r.length - bad.length} approved; ${bad.map((b) => `#${b.id}: ${b.error}`).join("; ")}` : `${r.length} approved.`;
                },
              )
              .then(() => onDone());
          }}
        >
          Approve selected ({live.length})
        </button>
      </div>
      <Err error={act.error} />
      <StatusText text={act.done} stay className="small" />
      <ul className="wk-group-list">
        {needs.map((n) => (
          <li key={n.id}>
            <input type="checkbox" checked={picked.has(n.id)} onChange={(e) => tick([n.id], e.target.checked)} aria-label={`Select approval ${n.id}`} />
            <div className="wk-group-item">
              <div className="row">
                <button className="link" onClick={() => onOpen(n.work_id)}>
                  #{n.work_id} {n.workTitle}
                </button>
                {n.workRef && <span className="dim mono small" title={n.workRef.full}> · {n.workRef.label}</span>}
                {ticks.fresh.has(n.id) && <span className="badge amber">new</span>}
                <span className="grow" />
                <span className={cls("badge", waitColor(n.created_at, now))}>waiting {age(now - n.created_at)}</span>
              </div>
              <div className="small">
                <LinkedText text={n.question} workId={n.work_id} />
              </div>
              {n.actions.map((a, i) => (
                <ActionView key={a.id} a={a} i={i} of={n.actions.length} workId={n.work_id} />
              ))}
              <div className="row">
                <Reject id={n.id} onDone={onDone} />
              </div>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
