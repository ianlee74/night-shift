import { useEffect, useState } from "react";
import { itemRef } from "../../../shared/reference";
import { STAGE_LABELS } from "../../../shared/ui";
import { Err, Loading, Modal, Toggle } from "../../components";
import { age, call, cls, copy, LIVE, money, ms, researchInAssistant, tokens, useAction, useCall, useNow, when } from "../../lib";
import { LinkedText } from "../../LinkedText";
import { ProjectTag } from "../home/ProjectNote";
import { NeedBlock } from "./needs";
import { AskCard } from "./AskCard";
import { PipelineName } from "./PipelineName";
import { CANCEL_QUESTION, cancelChoices, sourceLabel, type CancelChoice } from "../../cancel-choices";
import { callTokens, FINAL, holdReason, type AiCall, type Detail, type PipelineLite, type Step, type StepRun } from "./types";
import { collapseRepeats, itemCost, outsideSteps, runCost, runMs, runningTotals, runTime, stepShares, type RunGroup } from "./totals";
import "./work.css";

/**
 * The inspector: one work item beside the ledger. A header (what it is, the path it took through
 * its pipeline, where its branches are, why it's held, the actions that apply), then tabs: what
 * waits on you (when something does), its steps (each run in full), its events, its AI calls and
 * their transcripts, its links, and the raw record.
 */

const RECORD_ROLES = new Set(["change", "comment", "note", "reaction", "closed"]);
/** Writes nothing can reverse (a label removed, a PR merged), listed so you know to check them. */
const UNDOABLE_NOT = "write";

/** The other items with the same source reference (one GitHub issue's items across pipelines), oldest first. */
function SameRef({ id, originRef, pipelines, onOpen }: { id: number; originRef: string; pipelines: PipelineLite[]; onOpen(id: number): void }) {
  const others = useCall<{ id: number; pipeline: string; stage: string; running: boolean; title: string }[]>("work.list", { ref: originRef, limit: 50 }, ["work.changed"]);
  const rows = (others.data ?? []).filter((x) => x.id !== id).sort((a, b) => a.id - b.id);
  if (!rows.length) return null;
  const name = (p: string) => pipelines.find((x) => x.id === p)?.name ?? p;
  return (
    <div className="row small wk-sameref" aria-label="Same ref" data-testid="work-same-ref">
      <span className="dim">Same ref:</span>
      {rows.map((x) => (
        <button key={x.id} className="link" onClick={() => onOpen(x.id)} title={x.title} data-testid={`same-ref-${x.id}`}>
          #{x.id} {name(x.pipeline)} <StageBadge stage={x.stage} running={x.running} />
        </button>
      ))}
    </div>
  );
}

export function StageBadge({ stage, running }: { stage: string; running?: boolean }) {
  const c = stage === "needs_you" ? "amber" : stage === "failed" ? "red" : stage === "done" ? "ok" : "";
  return (
    <span className={cls("badge", c)}>
      {STAGE_LABELS[stage] ?? stage}
      {running && stage !== "running" ? " · running" : ""}
    </span>
  );
}

type TabId = "ask" | "need" | "steps" | "timeline" | "ai" | "links" | "raw";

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
  focus,
  pipelines,
  onClose,
  onChanged,
  onOpen,
  onOpenPipeline,
}: {
  /** Opens a pipeline (by id) on Pipelines; without it the pipeline's name is plain text. */
  onOpenPipeline?(id: string): void;
  id: number;
  paused: boolean;
  /** Projects paused on their own: id and name. */
  pausedProjects?: { id: string; name: string }[];
  /** Pipelines paused on their own (ids). */
  pausedPipelines?: string[];
  /** The session focus (`ns run --only`): pipelines outside it are held. */
  focus?: string[] | null;
  pipelines: PipelineLite[];
  onClose(): void;
  onChanged(): void;
  /** Opens another item (from the Same ref strip). */
  onOpen?(id: number): void;
}) {
  const d = useCall<Detail>("work.show", { id }, LIVE);
  const now = useNow(5000);
  const act = useAction();
  const [cancelling, setCancelling] = useState(false);
  const [retryFrom, setRetryFrom] = useState(false);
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
  const enteredNow = [...w.stages].reverse().find((s) => s.left_at === null)?.entered_at ?? w.stages.at(-1)?.entered_at;
  const liveBranches = w.branches.filter((b) => !["done", "failed", "cancelled", "joined"].includes(b.status));
  // The Ask me need shows as its own card; the rest (errors, decisions, approvals) as need blocks.
  const open = w.needs.filter((n) => n.status === "open" && n.id !== w.ask?.needs);
  const closed = w.needs.filter((n) => n.status !== "open");
  const ask = w.ask;
  const hold = open.length || ask ? null : holdReason(w, paused, pipeline, pausedProjects?.find((x) => x.id === pipeline?.project)?.name, !!focus && !focus.includes(w.pipeline));
  const canStart = !final && !w.running && w.stage !== "needs_you" && (hold?.startable ?? true);
  const undoLeft = w.stage === "cancelled" && w.links.some((l) => l.created && l.undo && !l.undo.optional && !l.undone);

  const tabs: { id: TabId; label: string }[] = [
    ...(ask ? [{ id: "ask" as const, label: "Asks you" }] : []),
    ...(open.length ? [{ id: "need" as const, label: open.some((n) => n.actions.length) ? "Approval" : n0(open) }] : []),
    { id: "steps", label: `Steps${w.steps.length ? ` ${w.steps.length}` : ""}` },
    { id: "timeline", label: "Timeline" },
    { id: "ai", label: `AI calls${w.ai.length ? ` ${w.ai.length}` : ""}` },
    { id: "links", label: `Links${w.links.length ? ` ${w.links.length}` : ""}` },
    { id: "raw", label: "Raw" },
  ];
  const tab = picked && tabs.some((t) => t.id === picked) ? picked : tabs[0]!.id;
  const headRef = w.origin?.connector ? itemRef(w.origin) : null;

  return (
    <>
      {close}
      <div>
        <div className="mono dim">
          #{w.id}
          {headRef && (
            <>
              {" · "}
              {headRef.url ? (
                <a href={headRef.url} target="_blank" rel="noreferrer" title={headRef.full}>
                  {headRef.label}
                </a>
              ) : (
                <span title={headRef.full}>{headRef.label}</span>
              )}
            </>
          )}
          {w.origin?.connector ? ` · ${w.origin.connector}:${w.origin.ref}` : ""}
          {w.type ? ` · ${w.type}${w.target ? ` (${w.target})` : ""}` : ""}
        </div>
        <h2 className="wk-h">{w.title}</h2>
      </div>

      <div className="row small dim wk-where">
        <PipelineName id={w.pipeline} pipeline={pipeline} onOpen={onOpenPipeline} />
        <ProjectTag pipeline={w.pipeline} />
        {w.graphVersionLabel && <span data-testid="work-version">· Pipeline version {w.graphVersionLabel}</span>}
        {enteredNow && !final && <span>· {age(now - enteredNow)} {w.stage === "needs_you" ? "waiting on you" : "so far"}</span>}
        {!final &&
          liveBranches.map((b) => (
            <span key={b.id} title={b.reason ?? undefined} data-testid={`branch-${b.id}`}>
              · at <span className="mono">{b.step}</span> ({b.status.replace("_", " ")})
            </span>
          ))}
      </div>

      {w.origin?.ref && onOpen && <SameRef id={w.id} originRef={w.origin.ref} pipelines={pipelines} onOpen={onOpen} />}

      <Summary w={w} now={now} since={enteredNow} final={final} />
      <StepBar steps={w.steps} ai={w.ai} now={now} />
      {!final &&
        liveBranches
          .filter((b) => b.status === "paused")
          .map((b) => (
            <p key={b.id} className="warn-box row" data-testid={`paused-${b.id}`}>
              <span className="grow">
                Paused before <span className="mono">{b.step}</span>
                {b.reason ? `: ${b.reason}` : "."}
              </span>
              <button className="primary" disabled={act.busy} onClick={() => void act.run(() => call("work.release", { branch: b.id }), "Released.").then(reload)} data-testid={`release-${b.id}`}>
                Let it go on
              </button>
            </p>
          ))}
      {hold && (
        <p className="warn-box wk-hold" data-testid="work-hold">
          {hold.text}
          {hold.startable ? " Start now runs its next step anyway." : ""}
        </p>
      )}
      {/* Held back by its pipeline's "Most items at once" (the engine's note on the branch). */}
      {!final &&
        !hold &&
        [...new Set(liveBranches.filter((b) => b.status === "ready" && b.reason?.startsWith("Waiting its turn")).map((b) => b.reason!))].map((reason) => (
          <p key={reason} className="warn-box wk-hold" data-testid="work-turn">
            {reason} Start now runs it anyway.
          </p>
        ))}
      {/* A branch into the same Join failed: these wait for your answer there. */}
      {!final &&
        [...new Set(liveBranches.filter((b) => b.status === "ready" && b.reason?.startsWith("Waiting:")).map((b) => b.reason!))].map((reason) => (
          <p key={reason} className="warn-box wk-hold" data-testid="work-join-hold">
            {reason}
          </p>
        ))}
      {w.reason && !hold && !liveBranches.some((b) => b.status === "paused" && b.reason === w.reason) && <p className={w.stage === "failed" ? "bad-box" : "warn-box"}>{w.reason}</p>}
      {w.reason && hold && !/^Automation is off/.test(w.reason) && <p className="dim small">{w.reason}</p>}
      {w.outcome && <p className="dim">Outcome: {w.outcome}</p>}

      <div className="row" aria-label="Actions">
        <button
          className={w.stage === "failed" || w.stage === "needs_you" ? "primary" : undefined}
          onClick={() => researchInAssistant(id)}
          title="Ask the Assistant to look into this item and what went wrong (one AI call)"
          data-testid="work-research"
        >
          Research
        </button>
        {w.stage === "failed" || (!final && w.stage !== "needs_you") ? (
          <button
            disabled={act.busy || w.running}
            onClick={() => void act.run(() => call("work.retry", { id }), "Retry requested.").then(reload)}
            title="Retry a failed item with the version it started with, or retry now instead of waiting"
          >
            Retry
          </button>
        ) : null}
        {(w.stage === "failed" || w.stage === "needs_you" || w.stage === "running") && (
          <button
            disabled={act.busy || w.running}
            onClick={() => setRetryFrom(true)}
            title="Carry it on from a step you pick, with the pipeline as it is now. It keeps its worktree, sessions and fields"
            data-testid="retry-from"
          >
            Retry from…
          </button>
        )}
        {canStart && (
          <button
            disabled={act.busy}
            onClick={() => void act.run(() => call("work.start-now", { id }), "Started.").then(reload)}
            title="Runs its next step now, past a stopped pipeline, the pause and caps"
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
        {(w.stage === "done" || w.stage === "cancelled" || w.stage === "failed") && (
          <button
            disabled={act.busy || w.running}
            onClick={() => void act.run(() => call<{ id: number }>("work.run-again", { id }), (r) => `Running again as #${r.id}.`).then(reload)}
            title="Start it over as a new item from its source, with the pipeline as it is now"
            data-testid="work-run-again"
          >
            Run again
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
      {ask && (
        <div role="tabpanel" hidden={tab !== "ask"} className="wk-panel">
          <AskCard id={id} v={ask} onDone={reload} plain />
        </div>
      )}
      {open.length > 0 && (
        <div role="tabpanel" hidden={tab !== "need"} className="wk-panel">
          {open.map((n) => (
            <NeedBlock key={n.id} n={n} now={now} onDone={reload} />
          ))}
        </div>
      )}

      {tab === "steps" && (
        <div role="tabpanel" className="wk-panel">
          <StepRuns runs={w.steps} ai={w.ai} now={now} />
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
                    <LinkedText text={n.question} workId={w.id} />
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
                <CallRow key={c.id} c={c} worker={c.worker ?? null} />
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

      {retryFrom && <RetryFromDialog w={w} onClose={() => setRetryFrom(false)} onDone={() => (setRetryFrom(false), reload())} />}
      {cancelling && <CancelDialog w={w} pipelineName={pipeline?.name ?? w.pipeline} onClose={() => setCancelling(false)} onDone={() => (setCancelling(false), reload())} />}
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
  const { cost, apiEq, unknown } = itemCost(ai);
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
  const chain = w.links.filter((l) => !RECORD_ROLES.has(l.role ?? "") && l.role !== UNDOABLE_NOT);
  const ordered = [...chain.filter((l) => l.role === "origin"), ...chain.filter((l) => l.role !== "origin")];
  const records = w.links.filter((l) => RECORD_ROLES.has(l.role ?? ""));
  const kept = w.links.filter((l) => l.role === UNDOABLE_NOT);
  const allSessions = [...new Set([...sessions, ...w.ai.map((c) => c.session_id).filter((s): s is string => !!s), ...(w.ask?.session ? [w.ask.session] : [])])];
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
      {kept.length > 0 && (
        <>
          <div className="wk-cap">Writes Cancel can't undo</div>
          <ul className="wk-links">{kept.map(row)}</ul>
        </>
      )}
      {!ordered.length && !records.length && !kept.length && !w.origin?.connector && <p className="dim small">Nothing is linked to this item.</p>}
      {w.ask?.dir && (
        <>
          <div className="wk-cap">Folder</div>
          <div className="row">
            <span className="mono wk-wrap">{w.ask.dir}</span>
            <button disabled={act.busy} onClick={() => void act.run(() => call("ask.open-folder", { id: w.id }), "Opened the folder.")}>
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

function RetryFromDialog({ w, onClose, onDone }: { w: Detail; onClose(): void; onDone(): void }) {
  const act = useAction();
  const pts = useCall<{
    pinned: number | null;
    current: number | null;
    pinnedLabel?: string;
    currentLabel?: string;
    at: string[];
    steps: { id: string; name: string; kind: string; visited: boolean; lastRunAt: number | null; inPinned: boolean; inCurrent: boolean }[];
    problems: { level: "error" | "warning"; message: string }[];
  }>("work.retry-points", { id: w.id });
  const d = pts.data;
  const [pick, setPick] = useState<string | null>(null);
  const [version, setVersion] = useState<"current" | "pinned">("current");
  const [note, setNote] = useState("");
  const step = pick ?? d?.at[0] ?? d?.steps[0]?.id ?? "";
  const target = d?.steps.find((s) => s.id === step);
  // Steps from the chosen one on that already ran as actions: they may write again.
  const actions = d ? d.steps.filter((s) => s.kind === "action" && s.visited) : [];
  const problems = (d?.problems ?? []).filter((p) => version === "current" || p.level !== "error");
  const errors = problems.some((p) => p.level === "error");
  const same = !!d && d.current === d.pinned;
  return (
    <Modal title={`Retry #${w.id} from a step`} onClose={onClose}>
      {!d ? (
        <Loading />
      ) : (
        <>
          <label className="field">
            <span>Start at</span>
            <select value={step} onChange={(e) => setPick(e.target.value)} data-testid="retry-from-step">
              {d.steps.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                  {d.at.includes(s.id) ? " (where it stopped)" : s.visited ? " (ran before)" : ""}
                </option>
              ))}
            </select>
          </label>
          {!same && (
            <label className="field">
              <span>Pipeline version</span>
              <select value={version} onChange={(e) => setVersion(e.target.value as "current" | "pinned")}>
                <option value="current">As it is now ({d.currentLabel ?? d.current})</option>
                <option value="pinned">The version it started with ({d.pinnedLabel ?? d.pinned})</option>
              </select>
            </label>
          )}
          <label className="field">
            <span>Note for the step</span>
            <textarea value={note} onChange={(e) => setNote(e.target.value)} rows={2} placeholder="Optional: sent to an AI Work step when it resumes" />
          </label>
          {problems.map((p, i) => (
            <p key={i} className={p.level === "error" ? "bad-box" : "warn-box"}>
              {p.message}
            </p>
          ))}
          {actions.length > 0 && (
            <p className="warn-box">
              {actions.map((s) => s.name).join(", ")} already ran. Running from {target?.name ?? "here"} may run {actions.length === 1 ? "it" : "them"} again.
            </p>
          )}
          <p className="dim small">It keeps its worktree, sessions and fields. Steps from here on run again, so an action that writes (a comment, a pull request) may write again.</p>
        </>
      )}
      <Err error={act.error ?? pts.error} />
      <div className="row">
        <span className="grow" />
        <button onClick={onClose}>Close</button>
        <button
          className="primary"
          disabled={act.busy || !d || !step || errors}
          onClick={() => void act.run(() => call("work.retry-from", { id: w.id, step, version, ...(note.trim() ? { note: note.trim() } : {}) }), "Running again.").then((r) => r && onDone())}
          data-testid="retry-from-go"
        >
          Retry from here
        </button>
      </div>
    </Modal>
  );
}

function CancelDialog({ w, pipelineName, onClose, onDone }: { w: Detail; pipelineName: string; onClose(): void; onDone(): void }) {
  const act = useAction();
  const plan = useCall<{
    pipelineGone?: boolean;
    undo: { role?: string; ref: string; url?: string; summary: string }[];
    manual: { role?: string; ref: string; url?: string; title?: string }[];
    optional?: { role?: string; ref: string; url?: string; summary: string }[];
    cascade?: { id: number; pipeline: string; title: string; ref: string }[];
    kept?: { id: number; pipeline: string; title: string; ref: string }[];
    whenCancelled?: { name: string; steps: { id: string; name: string }[] } | null;
  }>("work.undo-plan", { id: w.id });
  const p = plan.data;
  const [after, setAfter] = useState<CancelChoice["id"]>("retry");
  const [revert, setRevert] = useState(false);
  const source = sourceLabel(w.origin);
  const link = (x: { url?: string }, text: string) =>
    x.url ? (
      <a href={x.url} target="_blank" rel="noreferrer">
        {text}
      </a>
    ) : (
      text
    );
  return (
    <Modal title={`Cancel #${w.id}?`} onClose={onClose}>
      <div className="cancel-dialog">
        <p className="dim small cancel-sub" data-testid="cancel-source">
          {[source, w.title, pipelineName].filter(Boolean).join(" · ")}
        </p>
        {p?.pipelineGone ? (
          <p className="warn-text" data-testid="cancel-pipeline-gone">
            Its pipeline, {pipelineName}, has been deleted, so nothing will pick it up again. What's listed here is still undone.
          </p>
        ) : (
          <fieldset className="cancel-choices" data-testid="cancel-help">
            <legend>{CANCEL_QUESTION}</legend>
            {cancelChoices(pipelineName).map((c) => (
              <label key={c.id} className={`cancel-choice${after === c.id ? " on" : ""}`} data-testid={`cancel-${c.id}`}>
                <input type="radio" name="cancel-after" checked={after === c.id} onChange={() => setAfter(c.id)} />
                <span>
                  <b>{c.title}</b>
                  <span className="small soft">{c.text}</span>
                </span>
              </label>
            ))}
          </fieldset>
        )}
        {!p ? (
          <Loading />
        ) : (
          <>
            <h4>What cancelling does</h4>
            <ol className="cancel-steps" data-testid="cancel-steps">
              <li>Stops any running step and cleans up its workspace.</li>
              {p.undo.length > 0 ? (
                <li>
                  Undoes what it did:
                  <ul>
                    {p.undo.map((u, i) => (
                      <li key={i}>{link(u, u.summary)}</li>
                    ))}
                  </ul>
                </li>
              ) : (
                <li>Nothing it did needs undoing.</li>
              )}
              {(p.cascade?.length ?? 0) > 0 && (
                <li>
                  Cancels the items that came from what it made (each undoes its own work):
                  <ul data-testid="cancel-cascade">
                    {p.cascade!.map((x) => (
                      <li key={x.id}>
                        #{x.id} {x.title} <span className="dim small">({x.pipeline}, from {x.ref})</span>
                      </li>
                    ))}
                  </ul>
                </li>
              )}
              {p.whenCancelled && (
                <li data-testid="cancel-when">
                  Runs <b>{p.whenCancelled.name}</b>: {p.whenCancelled.steps.map((s) => s.name).join(", ")}.
                </li>
              )}
            </ol>
            {p.manual.length > 0 && (
              <div className="cancel-box">
                <b>Check these yourself</b>
                <span className="small soft">They can't be reversed automatically (for example a merged PR or a sent reply).</span>
                <ul>
                  {p.manual.map((m, i) => (
                    <li key={i}>
                      <span className="badge">{m.role ?? "link"}</span> {link(m, m.title ?? m.ref)}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {(p.kept?.length ?? 0) > 0 && (
              <div className="cancel-box">
                <b>Kept: done items that came from what it made</b>
                <ul data-testid="cancel-kept">
                  {p.kept!.map((x) => (
                    <li key={x.id}>
                      #{x.id} {x.title} <span className="dim small">({x.pipeline}, from {x.ref})</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {(p.optional?.length ?? 0) > 0 && (
              <details className="cancel-box">
                <summary>
                  {p.optional!.map((u) => u.summary).join("; ")}: kept
                </summary>
                <p className="small soft">Other items share this branch, so its commits stay unless you revert them.</p>
                <label className="row small" data-testid="cancel-revert">
                  <input type="checkbox" checked={revert} onChange={(e) => setRevert(e.target.checked)} /> Revert them (a revert commit each; nothing is force-pushed)
                </label>
              </details>
            )}
          </>
        )}
        <Err error={act.error ?? plan.error} />
        <div className="row">
          <span className="grow" />
          <button onClick={onClose} data-testid="cancel-keep">
            Keep running
          </button>
          <button className="danger" disabled={act.busy || !p} onClick={() => void act.run(() => call("work.cancel", { id: w.id, [after]: true, revert })).then((r) => r && onDone())} data-testid="cancel-confirm">
            Cancel #{w.id}
          </button>
        </div>
      </div>
    </Modal>
  );
}

const n0 = (open: { worker: string }[]) => (open.some((n) => n.worker.startsWith("error:")) ? "A step failed" : "Question");

/** How a run ended, as a colour class shared by the step bar, the balls and the pills. */
const tone = (status: string) => (status === "error" ? "bad" : status === "running" ? "run" : status === "needs_you" || status === "waiting" ? "warn" : status === "skipped" ? "skip" : "ok");
const pillClass = (status: string) => (status === "error" ? "red" : status === "ok" ? "ok" : status === "needs_you" || status === "waiting" ? "amber" : status === "running" ? "run" : status === "skipped" ? "skip" : "");
const pillText = (r: StepRun) => (r.status === "skipped" ? "skipped (turned off)" : (r.output ?? r.status.replace("_", " ")));

/** The summary card: stage, what the item has cost, how long its steps have run, and the attempt when it is retrying. */
function Summary({ w, now, since, final }: { w: Detail; now: number; since: number | undefined; final: boolean }) {
  const cost = itemCost(w.ai);
  const ranMs = runTime(w.steps, now);
  const start = w.stages[0]?.entered_at;
  const end = final ? (w.stages.at(-1)?.entered_at ?? now) : now;
  const retrying = w.attempts > 0 || (!!w.notBefore && w.notBefore > now);
  const costTip = [`${money(cost.cost)} known`, cost.apiEq > 0 ? `${money(cost.apiEq)} of it API-equivalent (subscription, not billed)` : "", `${cost.unknown} with cost unknown`].filter(Boolean).join(" · ");
  return (
    <div className={cls("wk-sum", retrying && "four")} data-testid="work-summary">
      <div>
        <span className="lbl">Stage</span>
        <span className="wk-sum-badge">
          <StageBadge stage={w.stage} running={w.running} />
        </span>
        <span className="sub">{since ? `since ${new Date(since).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })}` : ""}</span>
      </div>
      <div title={costTip}>
        <span className="lbl">Cost</span>
        <span className="big" data-testid="work-total-cost">
          {cost.calls ? money(cost.cost) : "—"}
        </span>
        <span className="sub">
          {cost.calls} AI call{cost.calls === 1 ? "" : "s"}
        </span>
      </div>
      <div title="Time its steps spent running. Waiting on you or a timer doesn't count.">
        <span className="lbl">Run time</span>
        <span className={cls("big", w.running && "acc")} data-testid="work-run-time">
          {w.steps.length ? age(ranMs) : "—"}
        </span>
        <span className="sub">{start ? `over ${age(end - start)}` : ""}</span>
      </div>
      {retrying && (
        <div>
          <span className="lbl">Attempt</span>
          <span className="big">{w.attempts + 1}</span>
          <span className="sub">{w.notBefore && w.notBefore > now ? `next try in ${age(w.notBefore - now)}` : "retrying"}</span>
        </div>
      )}
    </div>
  );
}

/** Where the run time went: one segment per step in first-seen order, coloured by how its last run ended. */
function StepBar({ steps, ai, now }: { steps: StepRun[]; ai: AiCall[]; now: number }) {
  if (!steps.length) return null;
  const shares = stepShares(steps, ai, now);
  const note = (s: (typeof shares)[number]) =>
    `${s.step} · ${s.runs.length} run${s.runs.length === 1 ? "" : "s"}${s.failed ? ` (${s.failed} failed)` : ""}${s.status === "running" ? " · running" : ""} · ${age(s.ms)} · ${money(s.cost)}`;
  return (
    <div data-testid="work-path" aria-label="Where the run time went, by step" title="Where the run time went, by step">
      <div className="wk-stepbar">
        {shares.map((s) => (
          <span key={s.step} className={tone(s.status)} style={{ flex: Math.max(s.ms, 1) }} title={note(s)} />
        ))}
      </div>
      <div className="wk-stepbar-lbl">
        {shares
          .filter((s) => s.runs.length > 1 || s.status === "running" || s.status === "error")
          .map((s) => (
            <span key={s.step} className={tone(s.status) === "run" ? "acc" : tone(s.status) === "bad" ? "bad" : undefined}>
              {s.step}
              {s.runs.length > 1 ? ` ×${s.runs.length}` : ""}
            </span>
          ))}
      </div>
    </div>
  );
}

interface StepDetail extends StepRun {
  input: unknown;
  result: unknown;
  ai: { id: number; model: string | null; cost_usd: number | null; duration_ms: number | null; request: unknown; response: unknown; ok: number; error: string | null }[];
  tools: { id: number; connector: string; tool: string; input: unknown; result: unknown; ok?: number; error?: string | null }[];
}

/** Every step run, newest last; one opens to what went in, what came out, and each AI and tool call. */
function StepRuns({ runs, ai, now }: { runs: StepRun[]; ai: AiCall[]; now: number }) {
  const [open, setOpen] = useState<number | null>(null);
  const [folded, setFolded] = useState<Set<number>>(new Set());
  if (!runs.length) return <p className="dim small">No steps have run yet.</p>;
  const totals = runningTotals(runs, ai, now);
  const at = new Map(runs.map((r, i) => [r.id, totals[i]!]));
  const outside = outsideSteps(ai);
  const toggle = (id: number) =>
    setFolded((s) => {
      const n = new Set(s);
      if (!n.delete(id)) n.add(id);
      return n;
    });

  /** The four number columns: took, cost, and the running cost and time after it. */
  const nums = (took: number, cost: number, last: StepRun) => (
    <>
      <span className="num">{age(took)}</span>
      <span className="num">{money(cost)}</span>
      <span className="num sig">{money(at.get(last.id)!.cost)}</span>
      <span className="num sig wk-col-time">{age(at.get(last.id)!.ms)}</span>
    </>
  );
  const runRow = (r: StepRun, sub: boolean) => (
    <li key={r.id} className={cls(sub && r.status === "error" && "bad")}>
      <button
        className={cls(sub ? "wk-sub" : "wk-row", open === r.id && "open")}
        onClick={() => setOpen(open === r.id ? null : r.id)}
        title={`Started ${when(r.started_at)} · ${r.kind}`}
        data-testid={`step-run-${r.id}`}
      >
        {!sub && <span className={cls("wk-dot", tone(r.status))} />}
        <span className="wk-name">
          {sub ? (
            <>
              attempt {r.attempt} <span className="dim">· {new Date(r.started_at).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })}</span>
            </>
          ) : (
            <span className="step">
              {r.step}
              {r.attempt > 1 && <span className="dim"> · {r.attempt}</span>}
            </span>
          )}
          <span className={cls("badge", pillClass(r.status))}>{pillText(r)}</span>
        </span>
        {nums(runMs(r, now), runCost(r, ai), r)}
      </button>
      {r.error && <div className="wk-err">{r.error}</div>}
      {open === r.id && <StepRunDetail id={r.id} />}
    </li>
  );
  const groupRow = (g: RunGroup) => {
    if (g.runs.length === 1) return runRow(g.runs[0]!, false);
    const first = g.runs[0]!.id;
    const last = g.runs.at(-1)!;
    const isOpen = folded.has(first) || g.runs.some((r) => r.id === open);
    const failed = g.runs.filter((r) => r.status === "error").length;
    const dot = failed && last.status === "ok" ? "mixed" : tone(last.status);
    return (
      <li key={first}>
        <button className={cls("wk-row", isOpen && "open")} onClick={() => toggle(first)} title={`${g.runs.length} runs back to back${failed ? ` · ${failed} failed` : ""}`} data-testid={`step-group-${first}`} aria-expanded={isOpen}>
          <span className={cls("wk-dot", dot)} />
          <span className="wk-name">
            <span className="step">
              {isOpen ? "▾" : "▸"} {g.step} <span className="dim">×{g.runs.length}</span>
            </span>
            <span className={cls("badge", pillClass(last.status))}>{pillText(last)}</span>
          </span>
          {nums(
            g.runs.reduce((x, r) => x + runMs(r, now), 0),
            g.runs.reduce((x, r) => x + runCost(r, ai), 0),
            last,
          )}
        </button>
        {isOpen && <ul className="wk-subs">{g.runs.map((r) => runRow(r, true))}</ul>}
      </li>
    );
  };
  return (
    <div className="wk-steps-tab" data-testid="step-runs">
      <div className="wk-head">
        <span />
        <span>Step</span>
        <span className="num">Took</span>
        <span className="num">Cost</span>
        <span className="num">Σ Cost</span>
        <span className="num wk-col-time">Σ Time</span>
      </div>
      <ul className="wk-rail">{collapseRepeats(runs).map(groupRow)}</ul>
      {outside > 0 && (
        <div className="wk-foot" title="AI calls made outside any step, such as an Ask me chat. With these, the steps add up to the Cost above.">
          <span>Outside steps</span>
          <span className="num">{money(outside)}</span>
        </div>
      )}
    </div>
  );
}

function StepRunDetail({ id }: { id: number }) {
  const d = useCall<StepDetail>("work.step", { id }, []);
  if (d.error) return <Err error={d.error} />;
  if (!d.data) return <Loading />;
  const r = d.data;
  const block = (label: string, v: unknown) =>
    v == null ? null : (
      <details>
        <summary className="dim small">{label}</summary>
        <pre className="wk-code">{typeof v === "string" ? v : JSON.stringify(v, null, 2)}</pre>
      </details>
    );
  return (
    <div className="wk-block" data-testid={`step-detail-${id}`}>
      <div className="row small">
        <span className={cls("badge", pillClass(r.status))}>{r.status.replace("_", " ")}</span>
        <span className="badge">{r.kind}</span>
        <span className="badge">attempt {r.attempt}</span>
        {r.ai.length > 0 && <span className="badge">{r.ai.length} AI call{r.ai.length === 1 ? "" : "s"}</span>}
        <span className="dim">
          {when(r.started_at)}
          {r.ended_at ? ` → ${new Date(r.ended_at).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })}` : ""}
        </span>
      </div>
      {block("What went in", r.input)}
      {block("What came out", r.result)}
      {r.ai.map((c, i) => (
        <div key={c.id}>
          <div className="wk-cap">
            AI call {i + 1}
            {c.model ? ` · ${c.model}` : ""}
            {c.cost_usd ? ` · ${money(c.cost_usd)}` : ""}
            {c.duration_ms ? ` · ${ms(c.duration_ms)}` : ""}
            {!c.ok && c.error ? ` · ${c.error}` : ""}
          </div>
          {block("Request (item text in it is marked untrusted)", c.request)}
          {block("Response", c.response)}
        </div>
      ))}
      {r.tools.map((t) => (
        <div key={t.id}>
          <div className="wk-cap">
            Tool call · {t.connector}.{t.tool}
            {t.error ? ` · ${t.error}` : ""}
          </div>
          {block("Input", t.input)}
          {block("Result", t.result)}
        </div>
      ))}
      {!r.ai.length && !r.tools.length && r.input == null && r.result == null && <p className="dim small">Nothing was logged for this run (its full log may have been removed by retention).</p>}
    </div>
  );
}
