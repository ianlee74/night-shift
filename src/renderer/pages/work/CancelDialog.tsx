import { useState } from "react";
import { Err, Loading, Modal } from "../../components";
import { call, useAction, useCall } from "../../lib";
import { CANCEL_QUESTION, cancelChoices, keepLabel, sourceLabel, type CancelChoice } from "../../cancel-choices";
import type { Detail } from "./types";

export function CancelDialog({ w, pipelineName, onClose, onDone }: { w: Detail; pipelineName: string; onClose(): void; onDone(): void }) {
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
            {keepLabel(w.stage)}
          </button>
          <button className="danger" disabled={act.busy || !p} onClick={() => void act.attempt(() => call("work.cancel", { id: w.id, [after]: true, revert })).then((r) => r.ok && onDone())} data-testid="cancel-confirm">
            Cancel #{w.id}
          </button>
        </div>
      </div>
    </Modal>
  );
}
