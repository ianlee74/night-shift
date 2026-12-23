import type { ItemRef } from "../../shared/reference.js";
import { STAGE_LABELS } from "../../shared/ui.js";
import { when } from "../when.js";

/** The work item a /research was about, as it was then. Plain data, saved with the conversation. */
export interface ResearchInfo {
  work: number;
  title: string;
  /** The pipeline's name at the time. */
  pipeline: string;
  /** The stage id at the time, e.g. "needs_you". */
  stage: string;
  at: number;
  /** Where the item came from; left out when there is nothing useful to show. */
  source?: { text: string; url?: string };
}

/** What researchSummary reads of work.research-data's item. */
export interface ResearchItem {
  title: string;
  stage: string;
  origin?: { connector?: string | null; ref?: string | null; url?: string | null } | null;
  ref?: ItemRef | null;
}

/** Refs the engine makes up (core/engine.ts) for test items and for scheduled runs: `test-…`, `<trigger>@<ms>`, `<trigger>@<ms>#<n>`. */
const MADE_UP = [/^test-/, /@\d{13}(#\d+)?$/];

function sourceOf({ origin, ref }: ResearchItem): ResearchInfo["source"] {
  if (!origin?.connector || !origin.ref) return undefined;
  const raw = origin.ref;
  // Source addresses come from connectors: only web ones become links.
  const link = origin.url && /^https?:\/\//i.test(origin.url) ? { url: origin.url } : {};
  // Before `ref`, which reads the "#0" of a scheduled run as a ticket number.
  if (MADE_UP.some((x) => x.test(raw))) return link.url ? { text: "Open the source", ...link } : undefined;
  if (!ref) return { text: raw, ...link };
  return { text: ref.full.includes(ref.label) ? ref.full : ref.label, ...link };
}

export function researchSummary(id: number, item: ResearchItem, pipelineName: string, at: number): ResearchInfo {
  const source = sourceOf(item);
  return { work: id, title: item.title, pipeline: pipelineName, stage: item.stage, at, ...(source ? { source } : {}) };
}

/** The card above a /research answer: which item it is about, with links to it and to its source. */
export function ResearchSummary({ info, onWork }: { info?: ResearchInfo; onWork(id: number): void }) {
  // A damaged save.
  if (!info) return null;
  const { source } = info;
  return (
    <div className="as-entry" data-testid="assistant-research">
      <div className="as-card">
        <div className="as-wrap">
          <button className="link" onClick={() => onWork(info.work)} title="Open this item in Work">
            #{info.work}
          </button>{" "}
          <b>{info.title}</b>
        </div>
        <dl className="kv as-kv as-research">
          {source && (
            <>
              <dt>Source</dt>
              <dd>
                {source.url ? (
                  <a href={source.url} target="_blank" rel="noreferrer" title="Open in your browser">
                    {source.text}
                  </a>
                ) : (
                  source.text
                )}
              </dd>
            </>
          )}
          <dt>Pipeline</dt>
          <dd>{info.pipeline}</dd>
          <dt>Stage</dt>
          <dd>
            {STAGE_LABELS[info.stage] ?? info.stage} <span className="dim">(on {when(info.at)})</span>
          </dd>
        </dl>
      </div>
    </div>
  );
}
