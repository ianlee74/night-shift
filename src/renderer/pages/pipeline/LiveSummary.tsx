import { Fragment } from "react";
import { cls, useNav } from "../../lib";
import { PILL_TONE } from "./live-tip";
import type { LiveSummary as Summary } from "./types";

/** The Live strip under the canvas top bar: whole-pipeline item counts (items, not branches). Each opens Work or Needs you for this pipeline. */
export function LiveSummary({ id, s }: { id: string; s: Summary }) {
  const nav = useNav();
  const work = (params: Record<string, string>) => () => nav.go("work", { pipeline: id, ...params });
  const items: { key: string; n: number; label: string; tone?: string; bad?: boolean; tip: string; go: () => void }[] = [
    { key: "active", n: s.active, label: "active", tip: "Items in this pipeline that aren't done, failed or cancelled", go: work({ active: "1" }) },
    { key: "running", n: s.running, label: "running", tone: PILL_TONE.running, tip: "A step is running for it right now", go: work({ chip: "running" }) },
    { key: "waiting", n: s.waiting, label: "waiting", tone: PILL_TONE.ready, tip: "Active, not running and not waiting on you: queued, held, paused or waiting a while", go: work({ chip: "waiting" }) },
    { key: "needs", n: s.needsYou, label: "need you", tone: s.needsYou > 0 ? PILL_TONE.needs_you : undefined, tip: "An Ask me, a failed step, a decision or an approval is waiting for you", go: () => nav.go("needs", { pipeline: id }) },
    { key: "done", n: s.done24h, label: "done in 24 hours", tone: "ok", tip: "Finished in the last 24 hours", go: work({ stage: "done", recent: "1" }) },
    { key: "failed", n: s.failed24h, label: "failed in 24 hours", bad: s.failed24h > 0, tip: "Failed in the last 24 hours", go: work({ stage: "failed", recent: "1" }) },
  ];
  return (
    <div className="pc-sum" data-testid="live-summary">
      {items.map((x, i) => (
        <Fragment key={x.key}>
          {i > 0 && <span className="dim">·</span>}
          <button className={cls("link", x.tone, x.bad && "bad", x.n === 0 && "dim")} title={x.tip} onClick={x.go} data-testid={`live-sum-${x.key}`} data-n={x.n}>
            <b>{x.n}</b> {x.label}
          </button>
        </Fragment>
      ))}
    </div>
  );
}
