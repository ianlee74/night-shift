import { useState } from "react";
import { Empty, Err, Loading } from "../components";
import { age, call, cls, useAction, useCall, useNav, useNow } from "../lib";
import { VerifyCard, type VerifyCheck } from "./Work";

/**
 * Needs you: questions get an answer box; approvals show every proposed action (connector, tool,
 * summary and input) with approve or reject plus a note. Approvals from the same worker for the
 * same tool group into a checklist with one "Approve selected" button. Amber, then red by age.
 */

interface Action {
  id: number;
  idx: number;
  connector: string;
  tool: string;
  summary: string;
  input: unknown;
  link: string | null;
  status: string;
}
interface Need {
  id: number;
  work_id: number;
  stage: string;
  worker: string;
  question: string;
  choices: string[] | Record<string, string> | null;
  status: string;
  created_at: number;
  workTitle?: string;
  pipeline?: string;
  actions: Action[];
}

type Check = VerifyCheck & {
  id: number;
  title: string;
  pipeline: string | null;
  since: number;
};

/** Over a day waiting is red; anything waiting is at least amber. */
const RED_MS = 24 * 3600_000;
const severity = (n: Need, now: number) =>
  now - n.created_at > RED_MS ? "red" : "amber";

export function Needs() {
  const nav = useNav();
  const [pipeline, setPipeline] = useState(nav.params.pipeline ?? "");
  const list = useCall<Need[]>("needs.list", {});
  const checks = useCall<Check[]>("verify.list", {});
  const now = useNow();
  if (list.error) return <Err error={list.error} />;
  if (!list.data) return <Loading />;
  const all = list.data.filter((n) => !pipeline || n.pipeline === pipeline);
  const mine = (checks.data ?? []).filter(
    (c) => !pipeline || c.pipeline === pipeline,
  );
  const pipelines = [
    ...new Set(list.data.map((n) => n.pipeline).filter(Boolean)),
  ] as string[];
  const approvals = all.filter((n) => n.actions.length);
  const questions = all.filter((n) => !n.actions.length);
  // Group approvals by worker and the tool(s) they'd use.
  const groups = new Map<string, Need[]>();
  for (const n of approvals) {
    const k = `${n.worker}|${[...new Set(n.actions.map((a) => `${a.connector}.${a.tool}`))].sort().join(",")}`;
    groups.set(k, [...(groups.get(k) ?? []), n]);
  }
  const oldestFirst = (a: Need[], b: Need[]) =>
    Math.min(...a.map((x) => x.created_at)) -
    Math.min(...b.map((x) => x.created_at));

  return (
    <div className="stack">
      {pipelines.length > 1 || pipeline ? (
        <section className="card filters">
          <label>
            Pipeline
            <select
              value={pipeline}
              onChange={(e) => setPipeline(e.target.value)}
            >
              <option value="">All</option>
              {pipelines.map((p) => (
                <option key={p}>{p}</option>
              ))}
            </select>
          </label>
        </section>
      ) : null}
      {!all.length && !mine.length && (
        <section className="card">
          <Empty>Nothing needs you right now.</Empty>
        </section>
      )}
      {mine.length > 0 && <h2>Waiting for your check</h2>}
      {mine
        .sort((a, b) => a.since - b.since)
        .map((c) => (
          <div key={c.id} className="stack">
            <div className="row need-head">
              <button
                className="link"
                onClick={() => nav.go("work", { id: String(c.id) })}
              >
                #{c.id} {c.title}
              </button>
              <span className="dim small">{c.pipeline} · your check</span>
              <span className="grow" />
              <span
                className={cls(
                  "badge",
                  now - c.since > RED_MS ? "red" : "amber",
                )}
              >
                waiting {age(now - c.since)}
              </span>
            </div>
            <VerifyCard
              id={c.id}
              v={c}
              onDone={() => (checks.reload(), list.reload())}
            />
          </div>
        ))}
      {[...groups.values()]
        .sort(oldestFirst)
        .map((g) =>
          g.length > 1 ? (
            <ApprovalGroup
              key={g.map((n) => n.id).join(",")}
              needs={g}
              now={now}
              onDone={list.reload}
            />
          ) : (
            <Approval key={g[0]!.id} n={g[0]!} now={now} onDone={list.reload} />
          ),
        )}
      {questions
        .sort((a, b) => a.created_at - b.created_at)
        .map((n) => (
          <Question key={n.id} n={n} now={now} onDone={list.reload} />
        ))}
    </div>
  );
}

function Head({ n, now }: { n: Need; now: number }) {
  const nav = useNav();
  return (
    <div className="row need-head">
      <button
        className="link"
        onClick={() => nav.go("work", { id: String(n.work_id) })}
      >
        #{n.work_id} {n.workTitle}
      </button>
      <span className="dim small">
        {n.pipeline} · {n.worker} · {n.stage}
      </span>
      <span className="grow" />
      <span className={cls("badge", severity(n, now))}>
        waiting {age(now - n.created_at)}
      </span>
    </div>
  );
}

function ActionView({ a }: { a: Action }) {
  return (
    <div className="action">
      <div className="row">
        <span className="badge">{a.connector}</span>
        <span className="mono">{a.tool}</span>
        <span>{a.summary}</span>
      </div>
      <details>
        <summary className="dim small">Input</summary>
        <pre className="raw">{JSON.stringify(a.input, null, 2)}</pre>
      </details>
    </div>
  );
}

function Reject({ id, onDone }: { id: number; onDone(): void }) {
  const [note, setNote] = useState("");
  const act = useAction();
  return (
    <>
      <input
        placeholder="Note for the worker (optional)"
        aria-label="Note"
        value={note}
        onChange={(e) => setNote(e.target.value)}
        className="grow"
      />
      <button
        disabled={act.busy}
        onClick={() =>
          void act
            .run(() => call("needs.reject", { id, note: note || undefined }))
            .then((r) => r && onDone())
        }
      >
        Reject
      </button>
      <Err error={act.error} />
    </>
  );
}

function Approval({
  n,
  now,
  onDone,
}: {
  n: Need;
  now: number;
  onDone(): void;
}) {
  const act = useAction();
  return (
    <section
      className={cls("card need", severity(n, now))}
      data-testid={`need-${n.id}`}
    >
      <Head n={n} now={now} />
      <p>{n.question}</p>
      {n.actions.map((a) => (
        <ActionView key={a.id} a={a} />
      ))}
      <div className="row">
        <button
          className="primary"
          disabled={act.busy}
          onClick={() =>
            void act
              .run(() => call("needs.approve", { ids: [n.id] }))
              .then((r) => r && onDone())
          }
        >
          Approve
        </button>
        <Reject id={n.id} onDone={onDone} />
      </div>
      <Err error={act.error} />
    </section>
  );
}

function ApprovalGroup({
  needs,
  now,
  onDone,
}: {
  needs: Need[];
  now: number;
  onDone(): void;
}) {
  const [picked, setPicked] = useState<Set<number>>(
    () => new Set(needs.map((n) => n.id)),
  );
  const act = useAction();
  const first = needs[0]!;
  const worst = needs.some((n) => severity(n, now) === "red") ? "red" : "amber";
  const tools = [
    ...new Set(first.actions.map((a) => `${a.connector} · ${a.tool}`)),
  ].join(", ");
  const toggle = (id: number) =>
    setPicked((p) => {
      const next = new Set(p);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  return (
    <section className={cls("card need", worst)} data-testid="need-group">
      <div className="row">
        <h2 style={{ margin: 0 }}>
          {needs.length} approvals from {first.worker}
        </h2>
        <span className="dim small">{tools}</span>
        <span className="grow" />
        <button
          className="primary"
          disabled={act.busy || !picked.size}
          onClick={() =>
            void act
              .run(
                () =>
                  call<{ id: number; ok: boolean; error?: string }[]>(
                    "needs.approve",
                    { ids: [...picked] },
                  ),
                (r) => {
                  const bad = r.filter((x) => !x.ok);
                  return bad.length
                    ? `${r.length - bad.length} approved; ${bad.map((b) => `#${b.id}: ${b.error}`).join("; ")}`
                    : `${r.length} approved.`;
                },
              )
              .then(() => onDone())
          }
        >
          Approve selected ({picked.size})
        </button>
      </div>
      <Err error={act.error} />
      {act.done && <p className="small">{act.done}</p>}
      <ul className="checklist">
        {needs.map((n) => (
          <li key={n.id}>
            <label className="row">
              <input
                type="checkbox"
                checked={picked.has(n.id)}
                onChange={() => toggle(n.id)}
                aria-label={`Select approval ${n.id}`}
              />
              <Head n={n} now={now} />
            </label>
            <p>{n.question}</p>
            {n.actions.map((a) => (
              <ActionView key={a.id} a={a} />
            ))}
            <div className="row">
              <Reject id={n.id} onDone={onDone} />
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

function Question({
  n,
  now,
  onDone,
}: {
  n: Need;
  now: number;
  onDone(): void;
}) {
  const [text, setText] = useState("");
  const act = useAction();
  const choices = Array.isArray(n.choices)
    ? n.choices.map((c) => [c, c] as const)
    : n.choices
      ? Object.entries(n.choices)
      : [];
  const answer = (a: { text?: string; choice?: string }) =>
    void act
      .run(() => call("needs.answer", { id: n.id, ...a }))
      .then((r) => r && onDone());
  return (
    <section
      className={cls("card need", severity(n, now))}
      data-testid={`need-${n.id}`}
    >
      <Head n={n} now={now} />
      <p style={{ whiteSpace: "pre-wrap" }}>{n.question}</p>
      {choices.length > 0 && (
        <div className="row">
          {choices.map(([k, label]) => (
            <button
              key={k}
              disabled={act.busy}
              onClick={() => answer({ choice: k })}
            >
              {label}
            </button>
          ))}
        </div>
      )}
      <div className="row">
        <textarea
          rows={2}
          className="grow"
          placeholder={choices.length ? "Or write an answer" : "Your answer"}
          aria-label="Answer"
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
        <button
          className="primary"
          disabled={act.busy || !text.trim()}
          onClick={() => answer({ text })}
        >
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
