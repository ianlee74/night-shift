import { useState } from "react";
import { Err } from "../../components";
import { age, call, cls, useAction } from "../../lib";
import { waitColor, type Action, type Need } from "./types";
import "./work.css";

/**
 * What waits for the owner on a work item: a question gets an answer box (and its choices as
 * buttons); an approval shows every proposed action (connector, tool, summary and input) with
 * approve or reject plus a note. Approvals from one worker for the same tool can be approved together.
 */

/** One open need, as a question or an approval. */
export function NeedBlock({ n, now, onDone }: { n: Need; now: number; onDone(): void }) {
  return n.actions.length ? <Approval n={n} now={now} onDone={onDone} /> : <Question n={n} now={now} onDone={onDone} />;
}

function Waiting({ n, now }: { n: Need; now: number }) {
  return (
    <div className="row small">
      <span className="dim">
        <span className="mono">{n.worker}</span> · {n.stage}
      </span>
      <span className="grow" />
      <span className={cls("badge", waitColor(n.created_at, now))}>waiting {age(now - n.created_at)}</span>
    </div>
  );
}

function ActionView({ a, i, of }: { a: Action; i: number; of: number }) {
  return (
    <div className="wk-action">
      <div className="wk-cap">
        Proposed action {i + 1} of {of}
      </div>
      <div className="mono wk-soft">
        connector {a.connector} · tool {a.tool}
      </div>
      <div className="wk-quote">{a.summary}</div>
      <details>
        <summary className="dim small">Input</summary>
        <pre className="wk-code">{JSON.stringify(a.input, null, 2)}</pre>
      </details>
      {a.link && <div className="dim small mono">{a.link}</div>}
    </div>
  );
}

function Reject({ id, onDone }: { id: number; onDone(): void }) {
  const [note, setNote] = useState("");
  const act = useAction();
  return (
    <>
      <input placeholder="Note back to the worker (optional)" aria-label="Note" value={note} onChange={(e) => setNote(e.target.value)} className="grow" />
      <button className="danger" disabled={act.busy} onClick={() => void act.run(() => call("needs.reject", { id, note: note || undefined })).then((r) => r && onDone())}>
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
      <p className="wk-question">{n.question}</p>
      {n.actions.map((a, i) => (
        <ActionView key={a.id} a={a} i={i} of={n.actions.length} />
      ))}
      <div className="row">
        <button className="primary" disabled={act.busy} onClick={() => void act.run(() => call("needs.approve", { ids: [n.id] })).then((r) => r && onDone())}>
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
  const answer = (a: { text?: string; choice?: string }) => void act.run(() => call("needs.answer", { id: n.id, ...a })).then((r) => r && onDone());
  return (
    <section className="wk-block wk-need" data-testid={`need-${n.id}`} aria-label="Question">
      <Waiting n={n} now={now} />
      <p className="wk-question">{n.question}</p>
      {choices.length > 0 && (
        <div className="row">
          {choices.map(([k, label]) => (
            <button key={k} disabled={act.busy} onClick={() => answer({ choice: k })}>
              {label}
            </button>
          ))}
        </div>
      )}
      <div className="row">
        <textarea rows={2} className="grow" placeholder={choices.length ? "Or write an answer" : "Your answer"} aria-label="Answer" value={text} onChange={(e) => setText(e.target.value)} />
        <button className="primary" disabled={act.busy || !text.trim()} onClick={() => answer({ text })}>
          Answer
        </button>
      </div>
      <div className="row">
        <Reject id={n.id} onDone={onDone} />
      </div>
      <Err error={act.error} />
    </section>
  );
}

/** Approvals grouped by worker and the tool(s) they'd use; only groups of two or more. */
export function approvalGroups(needs: Need[]): Need[][] {
  const groups = new Map<string, Need[]>();
  for (const n of needs) {
    if (!n.actions.length) continue;
    const k = `${n.worker}|${[...new Set(n.actions.map((a) => `${a.connector}.${a.tool}`))].sort().join(",")}`;
    groups.set(k, [...(groups.get(k) ?? []), n]);
  }
  return [...groups.values()].filter((g) => g.length > 1).sort((a, b) => Math.min(...a.map((x) => x.created_at)) - Math.min(...b.map((x) => x.created_at)));
}

/** Several alike approvals as one checklist with a single "Approve selected"; every proposed action stays in view, and each can be rejected or opened on its own. */
export function ApprovalGroup({ needs, now, onDone, onOpen }: { needs: Need[]; now: number; onDone(): void; onOpen(workId: number): void }) {
  const [picked, setPicked] = useState<Set<number>>(() => new Set(needs.map((n) => n.id)));
  const act = useAction();
  const first = needs[0]!;
  const tools = [...new Set(first.actions.map((a) => `${a.connector} · ${a.tool}`))].join(", ");
  const live = needs.filter((n) => picked.has(n.id)).map((n) => n.id);
  const toggle = (id: number) =>
    setPicked((p) => {
      const next = new Set(p);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  return (
    <section className="wk-group" data-testid="need-group" aria-label={`${needs.length} approvals from ${first.worker}`}>
      <div className="wk-group-head">
        <span>
          {needs.length} approvals from <span className="mono">{first.worker}</span>
        </span>
        <span className="dim small mono">{tools}</span>
        <span className="grow" />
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
      {act.done && <p className="small">{act.done}</p>}
      <ul className="wk-group-list">
        {needs.map((n) => (
          <li key={n.id}>
            <input type="checkbox" checked={picked.has(n.id)} onChange={() => toggle(n.id)} aria-label={`Select approval ${n.id}`} />
            <div className="wk-group-item">
              <div className="row">
                <button className="link" onClick={() => onOpen(n.work_id)}>
                  #{n.work_id} {n.workTitle}
                </button>
                <span className="grow" />
                <span className={cls("badge", waitColor(n.created_at, now))}>waiting {age(now - n.created_at)}</span>
              </div>
              <div className="small">{n.question}</div>
              {n.actions.map((a, i) => (
                <ActionView key={a.id} a={a} i={i} of={n.actions.length} />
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
