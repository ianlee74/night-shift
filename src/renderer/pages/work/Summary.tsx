import { age, cls, money, when } from "../../lib";
import type { AiCall, Detail, StepRun } from "./types";
import { itemCost, runTime, stepShares } from "./totals";
import { StageBadge, tone } from "./StageBadge";

/** The top of the inspector: what the item has cost and taken, and where the time went. */

/** The summary card: stage, what the item has cost, how long its steps have run, and the attempt when it is retrying. */
export function Summary({ w, now, since, final }: { w: Detail; now: number; since: number | undefined; final: boolean }) {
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
        <span className="sub">{since ? `since ${when(since)}` : ""}</span>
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
export function StepBar({ steps, ai, now }: { steps: StepRun[]; ai: AiCall[]; now: number }) {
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
