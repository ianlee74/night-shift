import { useState } from "react";
import { rove } from "../../roving";
import { itemRef } from "../../../shared/reference";
import { Err, Loading, StatusText } from "../../components";
import { age, call, cls, LIVE, researchInAssistant, useAction, useCall, useNow, when } from "../../lib";
import { LinkedText } from "../../LinkedText";
import { ProjectTag } from "../home/ProjectNote";
import { NeedBlock } from "./needs";
import { AskCard } from "./AskCard";
import { PipelineName } from "./PipelineName";
import { FINAL, holdReason, type Detail, type PipelineLite } from "./types";
import { StageBadge } from "./StageBadge";
import { useRun, CallRow, ItemCost, Transcripts, Steps } from "./Transcripts";
import { LinksPanel, RawPanel } from "./Links";
import { RetryFromDialog } from "./RetryFromDialog";
import { CancelDialog } from "./CancelDialog";
import { Summary, StepBar } from "./Summary";
import { StepRuns } from "./StepRuns";
import "./work.css";

/**
 * The inspector: one work item beside the ledger. A header (what it is, the path it took through
 * its pipeline, where its branches are, why it's held, the actions that apply), then tabs: what
 * waits on you (when something does), its steps (each run in full), its events, its AI calls and
 * their transcripts, its links, and the raw record.
 */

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

type TabId = "ask" | "need" | "steps" | "timeline" | "ai" | "links" | "raw";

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
  const run = useRun(id, full, picked === "ai" || picked === "links", d.data?.ai.length ?? 0);
  /** The new item Run again made, to open. */
  const [again, setAgain] = useState<number | null>(null);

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
          // On an item that asks you something, the answer below is the main action.
          className={w.stage === "failed" && !ask && !open.length ? "primary" : undefined}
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
            onClick={() => void act.attempt(() => call<{ id: number }>("work.run-again", { id })).then((r) => (setAgain(r.ok ? r.value.id : null), reload()))}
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
      <StatusText text={act.done} />
      {again !== null && (
        <p className="ok-text small" role="status" data-testid="work-again">
          Running again as{" "}
          {onOpen ? (
            <button className="link" onClick={() => onOpen(again)}>
              #{again}
            </button>
          ) : (
            `#${again}`
          )}
          .
        </p>
      )}

      {w.description && (
        <details>
          <summary className="dim">Description</summary>
          <p className="wk-pre">{w.description}</p>
        </details>
      )}

      <div className="wk-tabs" role="tablist" aria-label="Item detail" onKeyDown={(e) => rove(e, "tab")}>
        {tabs.map((t) => (
          <button key={t.id} role="tab" aria-selected={t.id === tab} tabIndex={t.id === tab ? 0 : -1} className={cls("wk-tab", t.id === tab && "on")} onClick={() => setPicked(t.id)} data-testid={`work-tab-${t.id}`}>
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

const n0 = (open: { worker: string }[]) => (open.some((n) => n.worker.startsWith("error:")) ? "A step failed" : "Question");
