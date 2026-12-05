import { useEffect, useState } from "react";
import { STAGE_LABELS } from "../../shared/ui";
import { Empty, Err, Loading, Modal, Toggle } from "../components";
import {
  age,
  call,
  cls,
  LIVE,
  money,
  ms,
  tokens,
  useAction,
  useCall,
  useNav,
  useNow,
  when,
} from "../lib";

const RECORD_ROLES = new Set([
  "change",
  "comment",
  "note",
  "reaction",
  "closed",
]);

/** Work: a filterable list and a detail view (links, stage bar, timeline, live run, actions). */

interface WorkItem {
  id: number;
  pipeline: string;
  stage: string;
  title: string;
  type: string | null;
  target: string | null;
  reason: string | null;
  running: boolean;
  updatedAt: number;
  createdAt: number;
  stageSince: number;
}
interface PipelineLite {
  id: string;
  name: string;
}

const STAGES = [
  "intake",
  "triaging",
  "ready",
  "waiting",
  "building",
  "verifying",
  "delivering",
  "monitoring",
  "needs_you",
  "done",
  "failed",
  "cancelled",
];

export function Work() {
  const nav = useNav();
  const [selected, setSelected] = useState<number | null>(
    nav.params.id ? Number(nav.params.id) : null,
  );
  if (selected)
    return <WorkDetail id={selected} onBack={() => setSelected(null)} />;
  return <WorkList onOpen={setSelected} />;
}

function WorkList({ onOpen }: { onOpen(id: number): void }) {
  const nav = useNav();
  const [pipeline, setPipeline] = useState(nav.params.pipeline ?? "");
  const [stage, setStage] = useState(nav.params.stage ?? "");
  const [active, setActive] = useState(nav.params.active === "1");
  const [q, setQ] = useState("");
  const pipelines = useCall<PipelineLite[]>("pipeline.list", {}, [
    "config.changed",
  ]);
  const list = useCall<WorkItem[]>("work.list", {
    pipeline: pipeline || undefined,
    stage: stage || undefined,
    active: active || undefined,
    limit: 500,
  });
  const now = useNow();
  const names = new Map((pipelines.data ?? []).map((p) => [p.id, p.name]));
  const rows = (list.data ?? []).filter(
    (w) =>
      !q ||
      `#${w.id} ${w.title} ${w.type ?? ""}`
        .toLowerCase()
        .includes(q.toLowerCase()),
  );
  return (
    <section className="card">
      <div className="filters">
        <label>
          Pipeline
          <select
            value={pipeline}
            onChange={(e) => setPipeline(e.target.value)}
          >
            <option value="">All</option>
            {(pipelines.data ?? []).map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Stage
          <select value={stage} onChange={(e) => setStage(e.target.value)}>
            <option value="">Any</option>
            {STAGES.map((s) => (
              <option key={s} value={s}>
                {STAGE_LABELS[s] ?? s}
              </option>
            ))}
          </select>
        </label>
        <Toggle
          on={stage === "needs_you"}
          onChange={(v) => setStage(v ? "needs_you" : "")}
          label="Needs you"
        />
        <Toggle on={active} onChange={setActive} label="Active only" />
        <input
          placeholder="Search titles"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          aria-label="Search titles"
        />
        <span className="grow" />
        <span className="dim small">{rows.length} items</span>
      </div>
      <Err error={list.error} />
      {!list.data ? (
        <p className="dim">Loading…</p>
      ) : !rows.length ? (
        <Empty>No work matches.</Empty>
      ) : (
        <table className="list" data-testid="work-list">
          <thead>
            <tr>
              <th>#</th>
              <th>Title</th>
              <th>Pipeline</th>
              <th>Stage</th>
              <th className="num">In stage</th>
              <th>Why it's here</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((w) => (
              <tr key={w.id} className="click" onClick={() => onOpen(w.id)}>
                <td className="dim">{w.id}</td>
                <td>
                  <button
                    className="link"
                    onClick={(e) => {
                      e.stopPropagation();
                      onOpen(w.id);
                    }}
                  >
                    {w.title}
                  </button>
                  {w.type && <span className="badge"> {w.type}</span>}
                </td>
                <td>{names.get(w.pipeline) ?? w.pipeline}</td>
                <td>
                  <StageBadge stage={w.stage} running={w.running} />
                </td>
                <td className="num">
                  {age(now - (w.stageSince ?? w.updatedAt))}
                </td>
                <td className="dim small">{w.reason}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {nav.params.stage && (
        <p className="dim small">Filtered from the overview.</p>
      )}
    </section>
  );
}

export function StageBadge({
  stage,
  running,
}: {
  stage: string;
  running?: boolean;
}) {
  const c =
    stage === "needs_you" || stage === "verifying"
      ? "amber"
      : stage === "failed"
        ? "red"
        : stage === "done"
          ? "ok"
          : "";
  return (
    <span className={cls("badge", c)}>
      {STAGE_LABELS[stage] ?? stage}
      {running ? " · running" : ""}
    </span>
  );
}

// ───────────────────────── detail ─────────────────────────

interface Link {
  connector: string;
  ref: string;
  url?: string;
  title?: string;
  role?: string;
  created?: boolean;
}
interface Detail {
  id: number;
  pipeline: string;
  stage: string;
  title: string;
  description: string;
  type: string | null;
  target: string | null;
  links: Link[];
  reason: string | null;
  outcome: string | null;
  attempts: number;
  notBefore: number | null;
  running: boolean;
  verifyCheck: VerifyCheck | null;
  workers: Record<string, string | null>;
  timeline: { at: number; kind: string; text: string; data?: unknown }[];
  needs: { id: number; question: string; status: string }[];
  stages: {
    stage: string;
    entered_at: number;
    left_at: number | null;
    waiting_on_you: number;
  }[];
  ai: {
    id: number;
    at: number;
    provider: string;
    model: string | null;
    task: string | null;
    reason: string | null;
    cost_usd: number | null;
    cost_source: string | null;
    duration_ms: number | null;
    input_tokens: number | null;
    output_tokens: number | null;
    cache_read?: number | null;
    cache_write?: number | null;
    ok: number;
    error: string | null;
  }[];
}
export interface VerifyCheck {
  reason: string;
  checklist: string[];
  preview: string | null;
  previewRunning: boolean;
  dir: string | null;
  session: string | null;
  held: boolean;
  /** A reply to your chat message is coming. */
  chatting?: boolean;
}

interface Step {
  type: string;
  text?: string;
}

const BAR = [
  "intake",
  "triaging",
  "ready",
  "building",
  "verifying",
  "delivering",
  "monitoring",
  "done",
];

/**
 * The owner's check: why, what to check, and the ways in (preview, folder, the build's own
 * session), then approve or send notes back to the builder.
 */
export function VerifyCard({
  id,
  v,
  onDone,
}: {
  id: number;
  v: VerifyCheck;
  onDone(): void;
}) {
  const act = useAction();
  const [notes, setNotes] = useState("");
  const [ticked, setTicked] = useState<Set<number>>(new Set());
  const busy = act.busy || v.held || !!v.chatting;
  return (
    <section className="card" aria-label="Your check">
      <h2>Your check</h2>
      <p>{v.reason}</p>
      {v.checklist.length > 0 && (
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
      )}
      <div className="row">
        {v.preview && (
          <button
            disabled={act.busy}
            title={v.preview}
            onClick={() =>
              void act
                .run(
                  () => call("verify.preview", { id, stop: v.previewRunning }),
                  v.previewRunning
                    ? "Stopped the preview."
                    : "Started the preview.",
                )
                .then(onDone)
            }
          >
            {v.previewRunning ? "Stop preview" : "Launch preview"}
          </button>
        )}
        {v.dir && (
          <button
            disabled={act.busy}
            title={v.dir}
            onClick={() =>
              void act.run(
                () => call("verify.open-folder", { id }),
                "Opened the folder.",
              )
            }
          >
            Open folder
          </button>
        )}
        {v.session && (
          <button
            disabled={busy}
            title="Continues the build's own session in a window of its own. Night Shift won't run it until you close that window."
            onClick={() =>
              void act
                .run(
                  () => call("verify.open-session", { id }),
                  "Opened. Close that window when you're done.",
                )
                .then(onDone)
            }
          >
            Open in Claude Code
          </button>
        )}
      </div>
      {v.session && <VerifyChat id={id} v={v} onDone={onDone} />}
      {v.held && (
        <p className="warn-box">
          Held by you: its session is open in another window. Close it to
          approve or ask for changes.
        </p>
      )}
      <textarea
        rows={3}
        className="grow"
        style={{ width: "100%", marginTop: 8 }}
        placeholder="What should change? (for Request changes)"
        aria-label="Notes for the builder"
        value={notes}
        onChange={(e) => setNotes(e.target.value)}
      />
      <div className="row">
        <button
          className="primary"
          disabled={busy}
          onClick={() =>
            void act
              .run(
                () => call("verify.approve", { id }),
                "Approved; it goes on to delivery.",
              )
              .then(onDone)
          }
        >
          Approve and continue
        </button>
        <button
          disabled={busy || !notes.trim()}
          onClick={() =>
            void act
              .run(
                () => call("verify.changes", { id, notes }),
                "Sent back to the builder.",
              )
              .then(() => (setNotes(""), onDone()))
          }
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
 * reply streams here. The conversation also lands on the timeline.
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
    <div aria-label="Chat with the build's session" style={{ marginTop: 8 }}>
      {log.length > 0 && (
        <ul className="plain small" style={{ maxHeight: 240, overflowY: "auto" }}>
          {log.map((m, i) => (
            <li key={i} style={{ whiteSpace: "pre-wrap" }}>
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
          <button disabled={act.busy || v.held || !text.trim()} onClick={send} title="Resumes the build's own session with your message">
            Send
          </button>
        )}
      </div>
      <Err error={act.error} />
    </div>
  );
}

function WorkDetail({ id, onBack }: { id: number; onBack(): void }) {
  const nav = useNav();
  const d = useCall<Detail>("work.show", { id }, LIVE);
  const now = useNow(5000);
  const act = useAction();
  const [cancelling, setCancelling] = useState(false);
  if (d.error)
    return (
      <section className="card">
        <button onClick={onBack}>← All work</button>
        <Err error={d.error} />
      </section>
    );
  if (!d.data) return <Loading />;
  const w = d.data;
  const enteredNow =
    [...w.stages].reverse().find((s) => s.left_at === null)?.entered_at ??
    w.stages.at(-1)?.entered_at;
  const final = ["done", "failed", "cancelled"].includes(w.stage);
  const barStage = w.stage === "waiting" ? "ready" : w.stage;
  const reached = new Set(
    w.stages.map((s) => (s.stage === "waiting" ? "ready" : s.stage)),
  );
  // Needs you, failed and cancelled mark the stage the item was in when it stopped.
  const cur = BAR.includes(barStage)
    ? barStage
    : ([...w.stages]
        .reverse()
        .map((s) => (s.stage === "waiting" ? "ready" : s.stage))
        .find((s) => BAR.includes(s)) ?? "intake");
  // The chain shows places (ticket, issue, PR, thread); single writes kept for undo (a comment, a file change) don't.
  const chain = w.links.filter((l) => !RECORD_ROLES.has(l.role ?? ""));
  const ordered = [
    ...chain.filter((l) => l.role === "origin"),
    ...chain.filter((l) => l.role !== "origin"),
  ];

  return (
    <div className="stack">
      <section className="card">
        <div className="row">
          <button onClick={onBack}>← All work</button>
          <span className="grow" />
          <button
            disabled={
              act.busy ||
              w.running ||
              w.stage === "needs_you" ||
              w.stage === "done" ||
              w.stage === "cancelled"
            }
            onClick={() =>
              void act
                .run(() => call("work.retry", { id }), "Retry requested.")
                .then(() => d.reload())
            }
            title="Retry a failed item, or retry now instead of waiting"
          >
            Retry
          </button>
          <button
            disabled={act.busy || final}
            onClick={() =>
              void act
                .run(() => call("work.start-now", { id }), "Started.")
                .then(() => d.reload())
            }
            title="Starts the next step now, past automation, the pause and caps"
          >
            Start now
          </button>
          {w.stage === "cancelled" &&
            w.links.some(
              (l: { created?: boolean; undo?: unknown; undone?: boolean }) =>
                l.created && l.undo && !l.undone,
            ) && (
              <button
                disabled={act.busy}
                onClick={() =>
                  void act
                    .run(
                      () => call<{ left: number }>("work.undo-again", { id }),
                      "Tried the undo again.",
                    )
                    .then(() => d.reload())
                }
                title="Some undo steps failed when this was cancelled; try them again"
              >
                Undo again
              </button>
            )}
          <button
            className="danger"
            disabled={act.busy || w.stage === "done" || w.stage === "cancelled"}
            onClick={() => setCancelling(true)}
          >
            Cancel…
          </button>
        </div>
        <h2 style={{ marginTop: 12 }}>
          #{w.id} {w.title}
        </h2>
        <div className="chain" aria-label="Linked items">
          {ordered.map((l, i) => (
            <span key={i} className="row">
              {i > 0 && <span className="sep">→</span>}
              <span className="badge">{l.role ?? "link"}</span>
              {l.url ? (
                <a href={l.url} target="_blank" rel="noreferrer">
                  {l.title ?? l.ref}
                </a>
              ) : (
                <span>{l.title ?? l.ref}</span>
              )}
              <span className="dim small">{l.connector}</span>
            </span>
          ))}
        </div>
        <div className="stagebar" aria-label="Stages">
          {BAR.filter((s) => s !== "verifying" || w.verifyCheck).map((s) => (
            <div
              key={s}
              className={cls(
                "seg",
                reached.has(s) && "past",
                s === cur && "now",
                s === cur && w.stage === "needs_you" && "needs",
                s === cur && w.stage === "failed" && "failed",
              )}
            >
              {STAGE_LABELS[s]}
            </div>
          ))}
        </div>
        <div className="row small">
          <StageBadge stage={w.stage} running={w.running} />
          {enteredNow && !final && (
            <span className="dim">{age(now - enteredNow)} in this stage</span>
          )}
          {w.type && (
            <span className="dim">
              kind: {w.type}
              {w.target ? ` · ${w.target}` : ""}
            </span>
          )}
          {w.attempts > 0 && (
            <span className="dim">attempt {w.attempts + 1}</span>
          )}
          {w.notBefore && w.notBefore > now && (
            <span className="dim">next try in {age(w.notBefore - now)}</span>
          )}
        </div>
        {w.reason && (
          <p className={w.stage === "failed" ? "bad-box" : "warn-box"}>
            {w.reason}
          </p>
        )}
        {w.outcome && <p className="dim">Outcome: {w.outcome}</p>}
        {w.needs.some((n) => n.status === "open") && (
          <p className="warn-box">
            Waiting on you: {w.needs.find((n) => n.status === "open")!.question}{" "}
            <button className="link" onClick={() => nav.go("needs")}>
              Answer in Needs you
            </button>
          </p>
        )}
        <Err error={act.error} />
        {act.done && <p className="ok-text small">{act.done}</p>}
        {w.description && (
          <details>
            <summary className="dim">Description</summary>
            <p style={{ whiteSpace: "pre-wrap" }}>{w.description}</p>
          </details>
        )}
      </section>

      {w.stage === "verifying" && w.verifyCheck && (
        <VerifyCard id={id} v={w.verifyCheck} onDone={() => d.reload()} />
      )}

      <LiveRun id={id} running={w.running} />

      <section className="card">
        <h2>Timeline</h2>
        <ul className="timeline">
          {w.timeline.map((t, i) => (
            <li key={i}>
              <span className="t">{when(t.at)}</span>
              <span className="dim">{t.kind}</span>
              <span>{t.text}</span>
            </li>
          ))}
        </ul>
      </section>

      {w.ai.length > 0 && (
        <section className="card">
          <h2>AI calls</h2>
          <ItemCost ai={w.ai} />
          <table className="list">
            <thead>
              <tr>
                <th>When</th>
                <th>Model and why</th>
                <th>Task</th>
                <th className="num">Tokens</th>
                <th className="num">Cost</th>
                <th className="num">Time</th>
              </tr>
            </thead>
            <tbody>
              {w.ai.map((c) => (
                <tr key={c.id}>
                  <td className="dim">{when(c.at)}</td>
                  <td>
                    {c.reason ??
                      `${c.provider}${c.model ? ` / ${c.model}` : ""}`}
                    {!c.ok && <div className="bad small">{c.error}</div>}
                  </td>
                  <td>{c.task}</td>
                  <td
                    className="num"
                    title={`input ${c.input_tokens ?? 0}, output ${c.output_tokens ?? 0}, cache read ${c.cache_read ?? 0}, cache write ${c.cache_write ?? 0}`}
                  >
                    {tokens(callTokens(c))}
                  </td>
                  <td className="num">
                    {money(c.cost_usd)}
                    {c.cost_source === "api-equivalent" && (
                      <div className="dim small">API-equivalent</div>
                    )}
                  </td>
                  <td className="num">{ms(c.duration_ms)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}

      {cancelling && (
        <CancelDialog
          w={w}
          onClose={() => setCancelling(false)}
          onDone={() => (setCancelling(false), void d.reload())}
        />
      )}
    </div>
  );
}

function CancelDialog({
  w,
  onClose,
  onDone,
}: {
  w: Detail;
  onClose(): void;
  onDone(): void;
}) {
  const act = useAction();
  const plan = useCall<{
    undo: { role?: string; ref: string; url?: string; summary: string }[];
    manual: { role?: string; ref: string; url?: string; title?: string }[];
  }>("work.undo-plan", { id: w.id });
  const p = plan.data;
  return (
    <Modal title={`Cancel #${w.id}?`} onClose={onClose}>
      <p>
        Cancelling stops any running step, ends <b>{w.title}</b>, and undoes
        everything done for it. Its workspace is cleaned up.
      </p>
      {!p ? (
        <Loading />
      ) : (
        <>
          {p.undo.length > 0 && (
            <>
              <p>These will be undone:</p>
              <ul>
                {p.undo.map((u, i) => (
                  <li key={i}>
                    <span className="badge">{u.role ?? "link"}</span>{" "}
                    {u.url ? (
                      <a href={u.url} target="_blank" rel="noreferrer">
                        {u.summary}
                      </a>
                    ) : (
                      u.summary
                    )}
                  </li>
                ))}
              </ul>
            </>
          )}
          {p.manual.length > 0 && (
            <>
              <p>
                These can't be reversed automatically (for example a merged PR
                or a sent reply). Check them in their own system:
              </p>
              <ul>
                {p.manual.map((m, i) => (
                  <li key={i}>
                    <span className="badge">{m.role ?? "link"}</span>{" "}
                    {m.url ? (
                      <a href={m.url} target="_blank" rel="noreferrer">
                        {m.title ?? m.ref}
                      </a>
                    ) : (
                      (m.title ?? m.ref)
                    )}
                  </li>
                ))}
              </ul>
            </>
          )}
          <p className="dim small">
            Workers also reverse their own changes (labels, moved or edited
            files). Each step is recorded on the timeline.
          </p>
        </>
      )}
      <Err error={act.error ?? plan.error} />
      <div className="row">
        <span className="grow" />
        <button onClick={onClose}>Keep it</button>
        <button
          className="primary"
          disabled={act.busy || !p}
          onClick={() =>
            void act
              .run(() => call("work.cancel", { id: w.id }))
              .then((r) => r && onDone())
          }
        >
          Cancel and undo
        </button>
      </div>
    </Modal>
  );
}
/** Steps of the item's AI runs (from the transcripts), plus live events while it runs. */
function LiveRun({ id, running }: { id: number; running: boolean }) {
  const [full, setFull] = useState(false);
  const [sessions, setSessions] = useState<
    { session: string; steps?: Step[]; lines?: unknown[] }[] | null
  >(null);
  const [live, setLive] = useState<Step[]>([]);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    const load = () =>
      call<{ session: string; steps?: Step[]; lines?: unknown[] }[]>(
        "work.transcript",
        { id, full },
      )
        .then((r) => {
          if (!alive) return;
          setSessions(r);
          setLive([]);
          setError(null);
        })
        .catch((e) => alive && setError((e as Error).message));
    void load();
    const off = window.nightShift.on("run.event", (ev) => {
      const e = ev as { workId: number } & Step;
      if (e.workId === id)
        setLive((l) => [...l.slice(-300), { type: e.type, text: e.text }]);
    });
    // Reload the transcript when a run ends, so the steps match the file.
    const off2 = window.nightShift.on(
      "work.changed",
      (ev) => (ev as { id: number }).id === id && void load(),
    );
    return () => {
      alive = false;
      off();
      off2();
    };
  }, [id, full]);
  const has = (sessions?.length ?? 0) > 0 || live.length > 0;
  if (!has && !running) return null;
  return (
    <section className="card">
      <div className="row">
        <h2 style={{ margin: 0 }}>{running ? "Live run" : "AI runs"}</h2>
        {running && <span className="badge accent">running</span>}
        <span className="grow" />
        <Toggle on={full} onChange={setFull} label="Full transcript" />
      </div>
      <Err error={error} />
      {(sessions ?? []).map((s) => (
        <div key={s.session}>
          <h3>
            Session <span className="mono">{s.session}</span>
          </h3>
          {full ? (
            <pre className="raw">
              {(s.lines ?? []).map((l) => JSON.stringify(l)).join("\n")}
            </pre>
          ) : (
            <Steps steps={s.steps ?? []} />
          )}
        </div>
      ))}
      {!full && live.length > 0 && (
        <>
          <h3>Now</h3>
          <Steps steps={live} />
        </>
      )}
    </section>
  );
}

function Steps({ steps }: { steps: Step[] }) {
  if (!steps.length) return <p className="dim small">No steps yet.</p>;
  return (
    <ul className="steps">
      {steps.map((s, i) => (
        <li
          key={i}
          className={
            s.type === "tool"
              ? "tool"
              : s.type === "result"
                ? "result"
                : s.type === "tool_result"
                  ? "bad"
                  : ""
          }
        >
          {s.type === "tool" ? "▸ " : ""}
          {s.text}
        </li>
      ))}
    </ul>
  );
}

type AiCall = Detail["ai"][number];
const callTokens = (c: AiCall) =>
  (c.input_tokens ?? 0) +
  (c.output_tokens ?? 0) +
  (c.cache_read ?? 0) +
  (c.cache_write ?? 0);

/** What it has cost to run this item so far: every AI call, cache tokens included. */
function ItemCost({ ai }: { ai: AiCall[] }) {
  const known = ai.filter((c) => c.cost_usd !== null);
  const cost = known.reduce((x, c) => x + c.cost_usd!, 0);
  const apiEq = known
    .filter((c) => c.cost_source === "api-equivalent")
    .reduce((x, c) => x + c.cost_usd!, 0);
  const unknown = ai.length - known.length;
  return (
    <p>
      Total to run this item: <b>{money(cost)}</b> ·{" "}
      {tokens(ai.reduce((x, c) => x + callTokens(c), 0))} tokens (cache
      included) · {ai.length} call{ai.length === 1 ? "" : "s"}
      {apiEq > 0 && (
        <span className="dim">
          {" "}
          · {money(apiEq)} of it API-equivalent (subscription, not billed)
        </span>
      )}
      {unknown > 0 && (
        <span className="dim"> · {unknown} with cost unknown</span>
      )}
    </p>
  );
}
