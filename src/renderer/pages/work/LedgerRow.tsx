import { memo } from "react";
import { STAGE_LABELS } from "../../../shared/ui";
import { cls } from "../../lib";
import { ProjectTag } from "../home/ProjectNote";
import type { Columns } from "./columns";

/** What one row of the ledger shows, already written out, so a row is drawn again only when something on it changed. */
export interface LedgerRowProps extends Columns {
  id: number;
  /** Which row of the whole list it is, when only some are drawn. */
  rowIndex?: number;
  title: string;
  type: string | null;
  reason: string | null;
  refLabel?: string;
  refFull?: string;
  refUrl?: string | null;
  pipeline: string;
  pipelineName: string;
  stage: string;
  running: boolean;
  asked: boolean;
  selected: boolean;
  current: boolean;
  extra: boolean;
  worker: string;
  model: string | null;
  age: string;
  ageTitle: string;
  ran: string;
  ranNow: boolean;
  cost: string;
  calls: number;
  onOpen(id: number): void;
  onCursor(id: number): void;
}

export const LedgerRow = memo(function LedgerRow(p: LedgerRowProps) {
  return (
    <tr className={cls(p.selected && "sel", p.current && "cur")} onClick={() => p.onOpen(p.id)} onFocus={() => p.onCursor(p.id)} aria-rowindex={p.rowIndex} data-line="item" data-testid={`work-row-${p.id}`}>
      <td className="mono dim">{p.id}</td>
      {p.ref && (
        <td className="mono wk-ref" title={p.refFull} data-testid={`work-ref-${p.id}`}>
          {p.refLabel &&
            (p.refUrl ? (
              <a href={p.refUrl} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()}>
                {p.refLabel}
              </a>
            ) : (
              p.refLabel
            ))}
        </td>
      )}
      <td className="wk-title">
        <button
          className="link"
          data-row={p.id}
          tabIndex={p.current ? 0 : -1}
          aria-current={p.selected ? "true" : undefined}
          title={p.reason ?? undefined}
          onClick={(e) => {
            e.stopPropagation();
            p.onOpen(p.id);
          }}
        >
          {p.title || `#${p.id}`}
        </button>
        {p.type && <span className="dim small mono"> {p.type}</span>}
      </td>
      <td className="wk-soft">
        {p.pipelineName}
        <ProjectTag pipeline={p.pipeline} />
      </td>
      <td>
        <StageMark stage={p.stage} running={p.running} asked={p.asked} />
      </td>
      {p.step && (
        <td className="mono wk-soft" title={p.model ? `Latest model: ${p.model}` : undefined}>
          {p.worker}
        </td>
      )}
      <td className="num mono wk-soft" title={p.ageTitle}>
        {p.age}
      </td>
      {p.runTime && (
        <td className="num mono wk-soft" data-testid={`work-runtime-${p.id}`} title={p.ranNow ? "Running now" : undefined}>
          {p.ran}
        </td>
      )}
      {p.extra && (
        <td className="num mono" title={p.calls ? `${p.calls} AI call${p.calls === 1 ? "" : "s"}` : "No AI calls"}>
          {p.cost}
        </td>
      )}
    </tr>
  );
});

/** A stage in the ledger: a dot and its name, coloured by whether it runs, waits on you or failed. */
function StageMark({ stage, running, asked }: { stage: string; running: boolean; asked: boolean }) {
  const tone = stage === "failed" ? "bad" : stage === "needs_you" || asked ? "warn" : running ? "run" : stage === "done" ? "ok" : "";
  return (
    <span className={cls("wk-stage", tone)}>
      <span className="wk-dot" aria-hidden="true" />
      {STAGE_LABELS[stage] ?? stage}
      {running && stage !== "running" ? " · running" : ""}
    </span>
  );
}
