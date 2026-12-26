import { useState } from "react";
import { Err, Loading } from "../../components";
import { age, cls, LIVE, money, ms, useCall, when } from "../../lib";
import type { AiCall, StepRun } from "./types";
import { collapseRepeats, outsideSteps, runCost, runMs, runningTotals, type RunGroup } from "./totals";
import { tone, pillClass, pillText } from "./StageBadge";

/** The inspector's Steps tab. */

interface StepDetail extends StepRun {
  input: unknown;
  result: unknown;
  ai: { id: number; model: string | null; cost_usd: number | null; duration_ms: number | null; request: unknown; response: unknown; ok: number; error: string | null }[];
  tools: { id: number; connector: string; tool: string; input: unknown; result: unknown; ok?: number; error?: string | null }[];
}

/** Every step run, newest last; one opens to what went in, what came out, and each AI and tool call. */
export function StepRuns({ runs, ai, now }: { runs: StepRun[]; ai: AiCall[]; now: number }) {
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
        aria-expanded={open === r.id}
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
      {open === r.id && <StepRunDetail id={r.id} running={r.status === "running"} />}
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

function StepRunDetail({ id, running }: { id: number; running: boolean }) {
  // While it runs its calls keep coming in; when it ends, the change of topics loads it once more.
  const d = useCall<StepDetail>("work.step", { id }, running ? LIVE : [], running ? 5000 : 0);
  if (d.error && !d.data) return <Err error={d.error} />;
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
