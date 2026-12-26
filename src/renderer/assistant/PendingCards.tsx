import { CANCEL_QUESTION, cancelChoices, keepLabel } from "../cancel-choices";
import { STAGE_LABELS } from "../../shared/ui";
import type { Pending } from "./entries";

/** What waits for the owner's yes in the conversation: cancelling a work item, or a command that changes something. */

export const showArgs = (args: unknown) => (args && typeof args === "object" && Object.keys(args).length ? ` ${JSON.stringify(args)}` : "");

export function CancelCard({ pending, onPick, onKeep, onCancel }: { pending: Extract<Pending, { type: "cancel" }>; onPick(after: Extract<Pending, { type: "cancel" }>["after"]): void; onKeep(): void; onCancel(): void }) {
  return (
    <div className="as-confirm" data-testid="assistant-cancel" role="group" aria-label="Cancel the work item">
      <div className="as-meta">this changes something · no AI · waiting for you</div>
      <div>
        <b>
          Cancel #{pending.id}
          {pending.title ? `: ${pending.title}` : ""}?
        </b>{" "}
        <span className="badge">{STAGE_LABELS[pending.stage] ?? pending.stage}</span>
      </div>
      {pending.source && <div className="small dim">{pending.source} · {pending.pipeline}</div>}
      {pending.plan.pipelineGone ? (
        <div className="small warn-text" data-testid="assistant-cancel-pipeline-gone">
          Its pipeline, {pending.pipeline}, has been deleted, so nothing will pick it up again. What's listed here is still undone.
        </div>
      ) : (
        <fieldset className="cancel-choices small" data-testid="assistant-cancel-help">
          <legend>{CANCEL_QUESTION}</legend>
          {cancelChoices(pending.pipeline).map((c) => (
            <label key={c.id} className={`cancel-choice${pending.after === c.id ? " on" : ""}`}>
              <input type="radio" name="as-cancel-after" checked={pending.after === c.id} onChange={() => onPick(c.id)} data-testid={`assistant-cancel-${c.id}`} />
              <span>
                <b>{c.title}</b>
                <span className="soft">{c.text}</span>
              </span>
            </label>
          ))}
        </fieldset>
      )}
      {pending.plan.undo.length > 0 && (
        <>
          <div className="small">These will be undone:</div>
          <ul className="small as-plan">
            {pending.plan.undo.map((u, i) => (
              <li key={i}>
                <span className="badge">{u.role ?? "link"}</span> {u.summary ?? u.ref}
              </li>
            ))}
          </ul>
        </>
      )}
      {pending.plan.whenCancelled && (
        <div className="small">
          Then runs <b>{pending.plan.whenCancelled.name}</b>: {pending.plan.whenCancelled.steps.map((x) => x.name).join(", ")}.
        </div>
      )}
      {pending.plan.manual.length > 0 && (
        <>
          <div className="small">These can't be reversed automatically (for example a merged PR or a sent reply). Check them in their own system:</div>
          <ul className="small as-plan">
            {pending.plan.manual.map((m, i) => (
              <li key={i}>
                <span className="badge">{m.role ?? "link"}</span> {m.title ?? m.ref}
              </li>
            ))}
          </ul>
        </>
      )}
      <div className="row">
        <button data-testid="assistant-cancel-keep" onClick={onKeep}>
          {keepLabel(pending.stage)}
        </button>
        <button className="danger" data-testid="assistant-cancel-confirm" onClick={onCancel}>
          Cancel #{pending.id}
        </button>
        <span className="small dim">Esc keeps it</span>
      </div>
    </div>
  );
}

export function RunCard({ pending, onRun, onCancel }: { pending: Extract<Pending, { type: "run" }>; onRun(): void; onCancel(): void }) {
  return (
    <div className="as-confirm" data-testid="assistant-confirm" role="group" aria-label="Confirm the command">
      <div className="as-meta">this changes something · no AI · waiting for you</div>
      <div className="mono as-wrap">
        {pending.cmd}
        {showArgs(pending.args)}
      </div>
      <div className="small dim">{pending.summary}</div>
      <div className="row">
        <button className="primary" data-testid="assistant-confirm-yes" onClick={onRun}>
          Run it
        </button>
        <button data-testid="assistant-confirm-no" onClick={onCancel}>
          Cancel
        </button>
        <span className="small dim">Ctrl+Enter runs it · Esc cancels</span>
      </div>
    </div>
  );
}
