import { useEffect, useState } from "react";
import { STAGE_LABELS } from "../../../shared/ui";
import { Err, Loading, Modal, Toggle } from "../../components";
import { age, call, cls, copy, LIVE, money, ms, tokens, useAction, useCall, useNow, when } from "../../lib";
import { ProjectTag } from "../home/ProjectNote";
import { NeedBlock } from "./needs";
import { callTokens, FINAL, holdReason, stageWorker, type AiCall, type Detail, type PipelineLite, type Step, type WorkerLite } from "./types";
import { VerifyCard } from "./VerifyCard";
import "./work.css";

/**
 * The inspector: one work item beside the ledger. A header (what it is, where it stands, why it's
 * held, the actions that apply), then tabs: what waits on you (when something does), its events,
 * its AI calls and their transcripts, its links, and the raw record.
 */

const RECORD_ROLES = new Set(["change", "comment", "note", "reaction", "closed"]);

const BAR = ["intake", "triaging", "ready", "building", "verifying", "delivering", "monitoring", "done"];

export function StageBadge({ stage, running }: { stage: string; running?: boolean }) {
  const c = stage === "needs_you" || stage === "verifying" ? "amber" : stage === "failed" ? "red" : stage === "done" ? "ok" : "";
  return (
    <span className={cls("badge", c)}>
      {STAGE_LABELS[stage] ?? stage}
      {running ? " · running" : ""}
    </span>
  );
}

type TabId = "check" | "need" | "timeline" | "ai" | "links" | "raw";

interface Session {
  session: string;
  steps?: Step[];
  lines?: unknown[];
}

/** The item's AI runs from their transcripts, plus live events while it runs. Reloads when a run ends. */
function useRun(id: number, full: boolean) {
  const [sessions, setSessions] = useState<Session[] | null>(null);
  const [live, setLive] = useState<Step[]>([]);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    const load = () =>
      call<Session[]>("work.transcript", { id, full })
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
      if (e.workId === id) setLive((l) => [...l.slice(-300), { type: e.type, text: e.text }]);
    });
    const off2 = window.nightShift.on("work.changed", (ev) => (ev as { id: number }).id === id && void load());
    return () => {
      alive = false;
      off();
      off2();
    };
  }, [id, full]);
  return { sessions, live, error };
}

export function Inspector({
  id,
  paused,
  pausedProjects,
  pipelines,
  workers,
  onClose,
  onChanged,
}: {
  id: number;
  paused: boolean;
  /** Projects paused on their own: id and name. */
  pausedProjects?: { id: string; name: string }[];
  pipelines: PipelineLite[];
  workers: WorkerLite[];
  onClose(): void;
  onChanged(): void;
}) {
  const d = useCall<Detail>("work.show", { id }, LIVE);
  const now = useNow(5000);
  const act = useAction();
  const [cancelling, setCancelling] = useState(false);
  const [picked, setPicked] = useState<TabId | null>(null);
  const [full, setFull] = useState(false);
  const run = useRun(id, full);

  const close = (
    <div className="row wk-insp-nav">
      <button className="wk-back" onClick={onClose} data-testid="work-back">
        ← Back
      </button>
      <span className="grow" />
      <button className="ghost wk-close" onClick={onClose} aria-label="Close" title="Close">
        ✕
      </button>
    </div>
  );

  if (d.error && !d.data)
    return (
      <>
        {close}
        <Err error={d.error} />
      </>
    );
  if (!d.data)
    return (
      <>
        {close}
        <Loading />
      </>
    );
  const w = d.data;
  const reload = () => (void d.reload(), onChanged());
  const final = FINAL.includes(w.stage);
  const pipeline = pipelines.find((p) => p.id === w.pipeline);
  const workerName = (wid: string | null) => (wid ? (workers.find((x) => x.id === wid)?.name ?? wid) : null);
  const enteredNow = [...w.stages].reverse().find((s) => s.left_at === null)?.entered_at ?? w.stages.at(-1)?.entered_at;
  const reached = new Set(w.stages.map((s) => (s.stage === "waiting" ? "ready" : s.stage)));
  const barStage = w.stage === "waiting" ? "ready" : w.stage;
  // Needs you, failed and cancelled mark the stage the item was in when it stopped.
  const cur = BAR.includes(barStage)
    ? barStage
    : ([...w.stages]
        .reverse()
        .map((s) => (s.stage === "waiting" ? "ready" : s.stage))
        .find((s) => BAR.includes(s)) ?? "intake");
  const bar = BAR.filter((s) => s !== "verifying" || w.verifyCheck);

  const open = w.needs.filter((n) => n.status === "open");
  const closed = w.needs.filter((n) => n.status !== "open");
  const check = w.stage === "verifying" && w.verifyCheck ? w.verifyCheck : null;
  const hold = open.length ? null : holdReason(w, paused, pipeline, workers, pausedProjects?.find((x) => x.id === pipeline?.project)?.name);
  const canStart = !final && !w.running && w.stage !== "needs_you" && w.stage !== "verifying" && (hold?.startable ?? true);
  const undoLeft = w.stage === "cancelled" && w.links.some((l) => l.created && l.undo && !l.undone);
  const actor = workerName(stageWorker(w));

  const tabs: { id: TabId; label: string }[] = [
    ...(check ? [{ id: "check" as const, label: "Your check" }] : []),
    ...(open.length ? [{ id: "need" as const, label: open.some((n) => n.actions.length) ? "Approval" : "Question" }] : []),
    { id: "timeline", label: "Timeline" },
    { id: "ai", label: `AI calls${w.ai.length ? ` ${w.ai.length}` : ""}` },
    { id: "links", label: `Links${w.links.length ? ` ${w.links.length}` : ""}` },
    { id: "raw", label: "Raw" },
  ];
  const tab = picked && tabs.some((t) => t.id === picked) ? picked : tabs[0]!.id;

  return (
    <>
      {close}
      <div>
        <div className="mono dim">
          #{w.id}
          {w.origin?.connector ? ` · ${w.origin.connector}:${w.origin.ref}` : ""}
          {w.type ? ` · ${w.type}${w.target ? ` (${w.target})` : ""}` : ""}
        </div>
        <h2 className="wk-h">{w.title}</h2>
      </div>

      <div className="wk-bar" role="img" aria-label={`Stage ${bar.indexOf(cur) + 1} of ${bar.length}: ${STAGE_LABELS[w.stage] ?? w.stage}`}>
        {bar.map((s) => (
          <span
            key={s}
            title={STAGE_LABELS[s]}
            className={cls(reached.has(s) && "past", s === cur && "now", s === cur && (w.stage === "needs_you" || w.stage === "verifying") && "needs", s === cur && w.stage === "failed" && "failed")}
          />
        ))}
      </div>

      <div className="row small">
        <StageBadge stage={w.stage} running={w.running} />
        <span className="wk-soft">{pipeline?.name ?? w.pipeline}</span>
        <ProjectTag pipeline={w.pipeline} />
        {enteredNow && !final && <span className="dim">{age(now - enteredNow)} in this stage</span>}
        {actor && !final && (
          <span className="dim">
            worker <span className="mono">{actor}</span>
          </span>
        )}
        {w.attempts > 0 && <span className="dim">attempt {w.attempts + 1}</span>}
        {w.notBefore && w.notBefore > now && <span className="dim">next try in {age(w.notBefore - now)}</span>}
      </div>

      {hold && (
        <p className="warn-box wk-hold" data-testid="work-hold">
          {hold.text}
          {hold.startable ? " Start now runs its next step anyway." : ""}
        </p>
      )}
      {w.reason && !hold && <p className={w.stage === "failed" ? "bad-box" : "warn-box"}>{w.reason}</p>}
      {w.reason && hold && !/^Automation is off/.test(w.reason) && <p className="dim small">{w.reason}</p>}
      {w.outcome && <p className="dim">Outcome: {w.outcome}</p>}

      <div className="row" aria-label="Actions">
        {w.stage === "failed" || (!final && w.stage !== "needs_you" && w.stage !== "verifying") ? (
          <button
            disabled={act.busy || w.running}
            onClick={() => void act.run(() => call("work.retry", { id }), "Retry requested.").then(reload)}
            title="Retry a failed item, or retry now instead of waiting"
          >
            Retry
          </button>
        ) : null}
        {canStart && (
          <button
            disabled={act.busy}
            onClick={() => void act.run(() => call("work.start-now", { id }), "Started.").then(reload)}
            title="Starts the next step now, past a stopped pipeline, a Manual worker, the pause and caps"
          >
            Start now
          </button>
        )}
        {undoLeft && (
          <button
            disabled={act.busy}
            onClick={() => void act.run(() => call<{ left: number }>("work.undo-again", { id }), "Tried the undo again.").then(reload)}
            title="Some undo steps failed when this was cancelled; try them again"
          >
            Undo again
          </button>
        )}
        {w.stage !== "done" && w.stage !== "cancelled" && (
          <button className="danger" disabled={act.busy} onClick={() => setCancelling(true)}>
            Cancel…
          </button>
        )}
      </div>
      <Err error={act.error ?? d.error} />
      {act.done && <p className="ok-text small">{act.done}</p>}

      {w.description && (
        <details>
          <summary className="dim">Description</summary>
          <p className="wk-pre">{w.description}</p>
        </details>
      )}

      <div className="wk-tabs" role="tablist" aria-label="Item detail">
        {tabs.map((t) => (
          <button key={t.id} role="tab" aria-selected={t.id === tab} className={cls("wk-tab", t.id === tab && "on")} onClick={() => setPicked(t.id)} data-testid={`work-tab-${t.id}`}>
            {t.label}
          </button>
        ))}
      </div>

      {/* Panels with something typed or streamed in them stay mounted while another tab shows. */}
      {check && (
        <div role="tabpanel" hidden={tab !== "check"} className="wk-panel">
          <VerifyCard id={id} v={check} onDone={reload} plain />
        </div>
      )}
      {open.length > 0 && (
        <div role="tabpanel" hidden={tab !== "need"} className="wk-panel">
          {open.map((n) => (
            <NeedBlock key={n.id} n={n} now={now} onDone={reload} />
          ))}
        </div>
      )}

      <div role="tabpanel" hidden={tab !== "timeline"} className="wk-panel">
        {(w.running || run.live.length > 0) && (
          <div className="wk-block">
            <div className="row">
              <span className="wk-cap">{w.running ? "Running now" : "Last run"}</span>
              {w.running && <span className="badge accent">running</span>}
            </div>
            <Steps steps={run.live} />
          </div>
        )}
        {w.timeline.length ? (
          <ul className="wk-events">
            {w.timeline.map((t, i) => (
              <li key={i}>
                <span className="mono dim" title={new Date(t.at).toLocaleString()}>
                  {when(t.at)}
                </span>
                <span className="mono dim">{t.kind}</span>
                <span>{t.text}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="dim small">No events yet.</p>
        )}
        {closed.length > 0 && (
          <details>
            <summary className="dim small">
              Earlier questions and approvals ({closed.length})
            </summary>
            <ul className="wk-events">
              {closed.map((n) => (
                <li key={n.id}>
                  <span className="mono dim">{when(n.created_at)}</span>
                  <span className="mono dim">{n.status}</span>
                  <span>
                    {n.question}
                    {n.answer != null && <span className="dim"> → {typeof n.answer === "string" ? n.answer : JSON.stringify(n.answer)}</span>}
                  </span>
                </li>
              ))}
            </ul>
          </details>
        )}
      </div>

      <div role="tabpanel" hidden={tab !== "ai"} className="wk-panel">
        {w.ai.length ? (
          <>
            <ItemCost ai={w.ai} />
            <ul className="wk-calls">
              {w.ai.map((c) => (
                <CallRow key={c.id} c={c} worker={workerName(c.worker ?? null)} />
              ))}
            </ul>
          </>
        ) : (
          <p className="dim small">No AI has been called for this item.</p>
        )}
        <Transcripts running={w.running} run={run} full={full} setFull={setFull} />
      </div>

      <div role="tabpanel" hidden={tab !== "links"} className="wk-panel">
        <LinksPanel w={w} sessions={(run.sessions ?? []).map((s) => s.session)} />
      </div>

      {tab === "raw" && (
        <div role="tabpanel" className="wk-panel">
          <RawPanel value={w} />
        </div>
      )}

      {cancelling && <CancelDialog w={w} onClose={() => setCancelling(false)} onDone={() => (setCancelling(false), reload())} />}
    </>
  );
}

/** One AI call: when, who and what for, the real provider and model, tokens, time and recorded cost. */
function CallRow({ c, worker }: { c: AiCall; worker: string | null }) {
  const parts = [
    `${(c.input_tokens ?? 0).toLocaleString()} in`,
    `${(c.output_tokens ?? 0).toLocaleString()} out`,
    c.cache_read ? `${tokens(c.cache_read)} cache read` : "",
    c.cache_write ? `${tokens(c.cache_write)} cache write` : "",
    ms(c.duration_ms),
    c.cost_source === "api-equivalent" ? "API-equivalent" : (c.cost_source ?? ""),
  ].filter(Boolean);
  return (
    <li>
      <div className="row mono">
        <span className="dim" title={new Date(c.at).toLocaleString()}>
          {when(c.at)}
        </span>
        <span>{[worker, c.task].filter(Boolean).join(" · ")}</span>
        <span className="grow" />
        <span title={`${callTokens(c).toLocaleString()} tokens, cache included`}>{money(c.cost_usd)}</span>
      </div>
      <div className="wk-soft mono">
        {c.provider}
        {c.model ? ` / ${c.model}` : ""}
      </div>
      <div className="dim mono">{parts.join(" · ")}</div>
      {c.reason && <div className="dim small">{c.reason}</div>}
      {!c.ok && <div className="bad small">{c.error ?? "Failed"}</div>}
    </li>
  );
}

/** What it has cost to run this item so far: every AI call, cache tokens included. */
function ItemCost({ ai }: { ai: AiCall[] }) {
  const known = ai.filter((c) => c.cost_usd !== null);
  const cost = known.reduce((x, c) => x + c.cost_usd!, 0);
  const apiEq = known.filter((c) => c.cost_source === "api-equivalent").reduce((x, c) => x + c.cost_usd!, 0);
  const unknown = ai.length - known.length;
  return (
    <p className="small">
      Total to run this item: <b>{money(cost)}</b> · {tokens(ai.reduce((x, c) => x + callTokens(c), 0))} tokens (cache included) · {ai.length} call{ai.length === 1 ? "" : "s"}
      {apiEq > 0 && <span className="dim"> · {money(apiEq)} of it API-equivalent (subscription, not billed)</span>}
      {unknown > 0 && <span className="dim"> · {unknown} with cost unknown</span>}
    </p>
  );
}

/** The transcript viewer: each AI session's steps (or its raw lines), and what is streaming now. */
function Transcripts({ running, run, full, setFull }: { running: boolean; run: ReturnType<typeof useRun>; full: boolean; setFull(v: boolean): void }) {
  const has = (run.sessions?.length ?? 0) > 0 || run.live.length > 0;
  if (!has && !running) return <Err error={run.error} />;
  return (
    <div className="wk-block">
      <div className="row">
        <span className="wk-cap">{running ? "Live run" : "AI runs"}</span>
        {running && <span className="badge accent">running</span>}
        <span className="grow" />
        <Toggle on={full} onChange={setFull} label="Full transcript" />
      </div>
      <Err error={run.error} />
      {(run.sessions ?? []).map((s) => (
        <div key={s.session}>
          <div className="small">
            Session <span className="mono">{s.session}</span>
          </div>
          {full ? <pre className="wk-code wk-raw">{(s.lines ?? []).map((l) => JSON.stringify(l)).join("\n")}</pre> : <Steps steps={s.steps ?? []} />}
        </div>
      ))}
      {!full && run.live.length > 0 && (
        <>
          <div className="wk-cap">Now</div>
          <Steps steps={run.live} />
        </>
      )}
    </div>
  );
}

function Steps({ steps }: { steps: Step[] }) {
  if (!steps.length) return <p className="dim small">No steps yet.</p>;
  return (
    <ul className="wk-steps">
      {steps.map((s, i) => (
        <li key={i} className={s.type === "tool" ? "tool" : s.type === "result" ? "result" : s.type === "tool_result" ? "bad" : ""}>
          {s.type === "tool" ? "▸ " : ""}
          {s.text}
        </li>
      ))}
    </ul>
  );
}

/** Where the work came from and what was made for it: places, single writes kept for undo, folder and sessions. */
function LinksPanel({ w, sessions }: { w: Detail; sessions: string[] }) {
  const act = useAction();
  // Places (ticket, issue, PR, thread) first; single writes kept for undo (a comment, a file change) after.
  const chain = w.links.filter((l) => !RECORD_ROLES.has(l.role ?? ""));
  const ordered = [...chain.filter((l) => l.role === "origin"), ...chain.filter((l) => l.role !== "origin")];
  const records = w.links.filter((l) => RECORD_ROLES.has(l.role ?? ""));
  const allSessions = [...new Set([...sessions, ...w.ai.map((c) => c.session_id).filter((s): s is string => !!s), ...(w.verifyCheck?.session ? [w.verifyCheck.session] : [])])];
  const originShown = ordered.some((l) => l.role === "origin");
  const row = (l: Detail["links"][number], i: number) => (
    <li key={i}>
      <span className="badge">{l.role ?? "link"}</span>
      {l.url ? (
        <a href={l.url} target="_blank" rel="noreferrer">
          {l.title ?? l.ref}
        </a>
      ) : (
        <span>{l.title ?? l.ref}</span>
      )}
      <span className="dim small mono">
        {l.connector}
        {l.created ? " · made by Night Shift" : ""}
        {l.undone ? " · undone" : ""}
      </span>
    </li>
  );
  return (
    <>
      {!originShown && w.origin?.connector && (
        <ul className="wk-links" aria-label="Source">
          <li>
            <span className="badge">origin</span>
            {w.origin.url ? (
              <a href={w.origin.url} target="_blank" rel="noreferrer">
                {w.origin.ref}
              </a>
            ) : (
              <span>{w.origin.ref}</span>
            )}
            <span className="dim small mono">{w.origin.connector}</span>
          </li>
        </ul>
      )}
      {ordered.length > 0 && (
        <ul className="wk-links" aria-label="Linked items">
          {ordered.map(row)}
        </ul>
      )}
      {records.length > 0 && (
        <>
          <div className="wk-cap">Writes kept for undo</div>
          <ul className="wk-links">{records.map(row)}</ul>
        </>
      )}
      {!ordered.length && !records.length && !w.origin?.connector && <p className="dim small">Nothing is linked to this item.</p>}
      {w.verifyCheck?.dir && (
        <>
          <div className="wk-cap">Folder</div>
          <div className="row">
            <span className="mono wk-wrap">{w.verifyCheck.dir}</span>
            <button disabled={act.busy} onClick={() => void act.run(() => call("verify.open-folder", { id: w.id }), "Opened the folder.")}>
              Open folder
            </button>
          </div>
        </>
      )}
      {allSessions.length > 0 && (
        <>
          <div className="wk-cap">AI sessions</div>
          <ul className="wk-links">
            {allSessions.map((s) => (
              <li key={s}>
                <span className="mono wk-wrap">{s}</span>
                <CopyButton text={s} label="Copy id" />
              </li>
            ))}
          </ul>
        </>
      )}
      <Err error={act.error} />
      {act.done && <p className="ok-text small">{act.done}</p>}
    </>
  );
}

function CopyButton({ text, label = "Copy" }: { text: string; label?: string }) {
  const [state, setState] = useState<"" | "ok" | "bad">("");
  return (
    <button
      className="ghost small"
      onClick={() =>
        void copy(text).then((ok) => {
          setState(ok ? "ok" : "bad");
          setTimeout(() => setState(""), 1500);
        })
      }
    >
      {state === "ok" ? "Copied" : state === "bad" ? "Couldn't copy" : label}
    </button>
  );
}

/** Everything the engine returns for the item, as JSON. */
function RawPanel({ value }: { value: unknown }) {
  const text = JSON.stringify(value, null, 2);
  return (
    <>
      <div className="row">
        <span className="dim small">The whole record as the engine returns it.</span>
        <span className="grow" />
        <CopyButton text={text} />
      </div>
      <pre className="wk-code wk-raw" data-testid="work-raw">
        {text}
      </pre>
    </>
  );
}

function CancelDialog({ w, onClose, onDone }: { w: Detail; onClose(): void; onDone(): void }) {
  const act = useAction();
  const plan = useCall<{
    undo: { role?: string; ref: string; url?: string; summary: string }[];
    manual: { role?: string; ref: string; url?: string; title?: string }[];
  }>("work.undo-plan", { id: w.id });
  const p = plan.data;
  return (
    <Modal title={`Cancel #${w.id}?`} onClose={onClose}>
      <p>
        Cancelling stops any running step, ends <b>{w.title}</b>, and undoes everything done for it. Its workspace is cleaned up.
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
              <p>These can't be reversed automatically (for example a merged PR or a sent reply). Check them in their own system:</p>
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
          <p className="dim small">Workers also reverse their own changes (labels, moved or edited files). Each step is recorded with the item's events.</p>
        </>
      )}
      <Err error={act.error ?? plan.error} />
      <div className="row">
        <span className="grow" />
        <button onClick={onClose}>Keep it</button>
        <button className="primary" disabled={act.busy || !p} onClick={() => void act.run(() => call("work.cancel", { id: w.id })).then((r) => r && onDone())}>
          Cancel and undo
        </button>
      </div>
    </Modal>
  );
}
