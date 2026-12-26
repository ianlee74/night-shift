import { useEffect, useRef, useState } from "react";
import { ConfirmDialog, Err, TrendArrow } from "../../components";
import { age, call, cls, money, useAction, useCall, useNav, useNow, useProject } from "../../lib";
import type { TrendInfo } from "../../../shared/trend";
import { byPipelineName, groupByProject } from "../../../shared/pipeline-order";
import { projectGroupIcon } from "../../project-avatar";
import { Count } from "./Count";
import { updateTitle, type SampleUpdate } from "../pipeline/sample-update";
import { drainLabel, drainTitle } from "../pipeline/drain";
import { countLabel, pausable, runBulk, stoppable } from "./bulk";
import { activeOnly, hiddenCounts } from "./active";

/**
 * The overview's pipelines: one row each, in name order (A to Z), grouped under a heading per project (A to Z, then
 * "No project") while all projects are shown, with a state dot (green running, amber paused, red stopped), its description, Start/Stop, Pause/Resume (Pause is disabled while stopped), a strip of the last hour's runs (a tick
 * when one starts, a dot when one ends) that pulses as they happen, items in flight, needs you,
 * today's runs (a count of 0 shows dimmed) and the average cost and run time of a finished item. A row opens the pipeline's canvas.
 * With `activeOnly` (Home), only pipelines with items in flight are listed, with a "Nothing in flight right now" message when none
 * are and an "N more not active" line linking to Pipelines.
 * With `bulk` (the Pipelines page), a bar above the table has Pause all listed and Stop all listed for the rows in view.
 */

export interface OverviewRow {
  id: string;
  name: string;
  /** The pipeline's description; absent from older engines. */
  description?: string;
  project: string | null;
  running: boolean;
  /** Added from a sample or copied and not marked reviewed yet. */
  unreviewed?: boolean;
  /** A newer version of the sample it was made from is available. */
  update?: SampleUpdate;
  /** Paused on its own (not Start/Stop). */
  paused?: boolean;
  /** Paused by an upgrade until it is marked reviewed. */
  pausedForReview?: boolean;
  /** What holds it (`focus`: not in this session's `ns run --only`); absent from older engines. */
  heldBy?: "all" | "project" | "pipeline" | "focus" | null;
  steps: number;
  errors: number;
  inFlight: number;
  needsYou: number;
  today: number;
  avgUsd: number;
  /** Average run time of a finished item (its step runs added up); absent from older engines. */
  avgMs?: number;
  finished: number;
  /** Current version vs the previous one with finished items; null or absent: no arrow. */
  trend?: { current: TrendSide; previous: TrendSide } | null;
  starts: number[];
  ends: { at: number; stage: string }[];
}

interface TrendSide {
  version: number;
  label: string;
  finished: number;
  avgUsd: number;
  avgMs: number;
}

const items = (n: number) => `${n} item${n === 1 ? "" : "s"}`;
/** The tooltip for a row's arrow: both versions' figures and item counts. */
function trendTitle(t: TrendInfo, tr: { current: TrendSide; previous: TrendSide }, key: "avgUsd" | "avgMs") {
  const fmt = key === "avgUsd" ? (n: number) => money(n) : (n: number) => age(n);
  const { current: c, previous: p } = tr;
  const head = t.pct === null ? `Up from ${fmt(p[key])} on ${p.label}` : `${t.dir === "up" ? "Up" : "Down"} ${Math.abs(t.pct).toFixed(Math.abs(t.pct) < 10 ? 1 : 0)}% vs ${p.label}`;
  return `${head}: ${fmt(c[key])} a finished item on ${c.label} (${items(c.finished)}), ${fmt(p[key])} on ${p.label} (${items(p.finished)})`;
}

const focusHeld = (r: OverviewRow) => r.heldBy === "focus" && !r.paused;
const stateOf = (r: OverviewRow): "paused" | "running" | "stopped" => (r.paused || focusHeld(r) ? "paused" : r.running ? "running" : "stopped");
const stateLabel = (r: OverviewRow) => (focusHeld(r) ? "Held (ns run --only)" : r.paused ? (r.running ? (r.pausedForReview ? "Paused until reviewed" : "Paused") : "Paused (stopped)") : r.running ? "Running" : "Stopped");

export function PipelineRows({ bulk = false, activeOnly: onlyActive = false }: { bulk?: boolean; activeOnly?: boolean } = {}) {
  const rows = useCall<OverviewRow[]>("pipeline.overview", {}, ["work.changed", "needs.changed", "config.changed", "app.ready", "app.paused"], 30_000);
  const nav = useNav();
  const project = useProject();
  const now = useNow(15_000);
  const toggle = useAction();
  const [toggling, setToggling] = useState<string | null>(null);
  const pulse = usePulse(rows.data);
  /** The pipelines Stop all listed asks about: the ones it named, whatever the list shows by then. */
  const [stopping, setStopping] = useState<OverviewRow[] | null>(null);

  if (rows.error && !rows.data) return <Err error={rows.error} />;
  const scoped = (rows.data ?? []).filter((r) => project.has(r.id));
  const list = onlyActive ? activeOnly(scoped) : scoped;
  const hide = onlyActive ? hiddenCounts(scoped) : { hidden: 0, withProblems: 0 };
  const problems = hide.withProblems > 0 && (
    <span className="bad" data-testid="ov-hidden-problems">
      {hide.withProblems} with problems to fix
    </span>
  );
  if (rows.data && !scoped.length)
    return (
      <p className="dim">
        No pipelines yet.{" "}
        <button className="link" onClick={() => nav.go("pipelines", { new: "1" })}>
          Make one
        </button>
        .
      </p>
    );
  if (rows.data && onlyActive && !list.length)
    return (
      <p className="dim" data-testid="ov-none-active">
        Nothing in flight right now.{" "}
        <button className="link" onClick={() => nav.go("pipelines")}>
          All pipelines
        </button>
        {problems && <> · {problems}</>}
      </p>
    );
  // Grouped only while all projects are shown and some listed pipeline is in one.
  const grouped = project.id === null && project.projects.length > 0 && list.some((r) => project.of(r.id) !== null);
  const groups = grouped ? groupByProject(list, (id) => project.of(id)) : [{ project: null, rows: [...list].sort(byPipelineName) }];
  const setPaused = (id: string, on: boolean) => {
    setToggling(id);
    void toggle.run(() => call(on ? "pipeline.pause" : "pipeline.resume", { id })).then(() => rows.reload());
  };
  const setRunning = (id: string, on: boolean) => {
    setToggling(id);
    void toggle.run(() => call(on ? "pipeline.start" : "pipeline.stop", { id })).then(() => rows.reload());
  };
  const toStop = stoppable(list);
  const toPause = pausable(list);
  const stopAll = async (these: OverviewRow[]) => {
    setToggling("*bulk");
    const r = await toggle.attempt(() => runBulk(these, "stop", (id) => call("pipeline.stop", { id })));
    if (r.ok) setStopping(null);
    void rows.reload();
  };
  const pauseAll = () => {
    setToggling("*bulk");
    void toggle.run(() => runBulk(toPause, "pause", (id) => call("pipeline.pause", { id }))).then(() => rows.reload());
  };
  return (
    <>
    {bulk && (
      <>
        <div className="row ov-bulk">
          <span className="grow" />
          <button
            disabled={toggle.busy || !toPause.length}
            title={toPause.length ? `Pause the ${toPause.length} running ${countLabel(toPause.length).replace(/^\d+ /, "")} listed: they take in nothing new; items already in them run through to the end. Unlike Pause all at the top, this sets each pipeline's own pause.` : "Nothing listed to pause: only running pipelines that aren't paused can be paused."}
            data-testid="pipelines-pause-all"
            onClick={pauseAll}
          >
            Pause all listed
          </button>
          <button
            disabled={toggle.busy || !toStop.length}
            title={toStop.length ? `Stop the ${toStop.length} running ${countLabel(toStop.length).replace(/^\d+ /, "")} listed: nothing new comes in, and their items wait where they are.` : "Nothing listed to stop: every pipeline listed is already stopped."}
            data-testid="pipelines-stop-all"
            onClick={() => setStopping(toStop)}
          >
            Stop all listed
          </button>
        </div>
        {toggling === "*bulk" && !stopping && <Err error={toggle.error} />}
        {stopping && (
          <ConfirmDialog title={`Stop ${countLabel(stopping.length)}?`} confirm={`Stop ${countLabel(stopping.length)}`} busy={toggle.busy} error={toggling === "*bulk" ? toggle.error : null} onConfirm={() => void stopAll(stopping)} onClose={() => setStopping(null)} testId="pipelines-stop-confirm">
            <p>Nothing new comes in, and their items wait where they are until you start them again:</p>
            <ul>
              {stopping.map((r) => (
                <li key={r.id}>{r.name}</li>
              ))}
            </ul>
          </ConfirmDialog>
        )}
      </>
    )}
    <Err error={rows.error} />
    <table className="ov-rows" data-testid="overview-rows">
      <thead>
        <tr>
          <th scope="col">Pipeline</th>
          <th scope="col" className="ov-strip-h">
            Last hour
          </th>
          <th scope="col" className="num">
            In flight
          </th>
          <th scope="col" className="num">
            Needs you
          </th>
          <th scope="col" className="num">
            Today
          </th>
          <th scope="col" className="num" title="Average AI cost of a finished item (latest 200). The arrow compares this version with the previous one.">
            Avg cost
          </th>
          <th scope="col" className="num" title="Average run time of a finished item: how long its steps ran, added up (waits on you or on a timer don't count). The arrow compares this version with the previous one.">
            Avg run time
          </th>
          <th scope="col" />
        </tr>
      </thead>
      {groups.map((g) => (
      <tbody key={g.project?.id ?? "none"}>
        {grouped && (
          <tr className="ov-group" data-testid={`ov-group-${g.project?.id ?? "none"}`}>
            <th colSpan={8} scope="rowgroup">
              {g.project && projectGroupIcon(g.project, project.icons)}
              <span className="ov-group-name">{g.project ? g.project.name.trim() || g.project.id : "No project"}</span>
              <span className="small dim">
                {" "}
                · {g.rows.length} pipeline{g.rows.length === 1 ? "" : "s"}
              </span>
            </th>
          </tr>
        )}
        {g.rows.map((r) => (
          <tr key={r.id} className={cls("ov-row", pulse[r.id] && `pulse-${pulse[r.id]}`)} data-testid={`ov-${r.id}`} onClick={() => nav.go("pipelines", { id: r.id })}>
            <td>
              <span
                className={cls("ov-dot", r.paused || focusHeld(r) ? "paused" : r.running ? "on" : "off")}
                role="img"
                aria-label={stateLabel(r)}
                title={stateLabel(r)}
                data-testid={`ov-state-${r.id}`}
                data-state={stateOf(r)}
              />
              <button className="link ov-name" onClick={(e) => (e.stopPropagation(), nav.go("pipelines", { id: r.id }))}>
                {r.name}
              </button>{" "}
              {r.unreviewed && (
                <>
                  {" "}
                  <span className="badge warn" title="Go through every step before you start it, then press Mark reviewed on its canvas." data-testid={`ov-unreviewed-${r.id}`}>
                    Not reviewed
                  </span>
                </>
              )}
              {r.update && (
                <>
                  {" "}
                  <span className="badge info" title={updateTitle(r.update)} data-testid="update-available">
                    Update available
                  </span>
                </>
              )}
              {r.description?.trim() && (
                <div className="small dim ov-desc" title={r.description.trim()} data-testid={`ov-desc-${r.id}`}>
                  {r.description.trim().replace(/\s+/g, " ")}
                </div>
              )}
              {r.errors > 0 && (
                <div className="small bad" data-testid={`ov-problems-${r.id}`}>
                  {r.errors} problem{r.errors === 1 ? "" : "s"} to fix
                </div>
              )}
            </td>
            <td>
              <Strip starts={r.starts} ends={r.ends} now={now} />
            </td>
            <td className="num mono" data-testid={`ov-inflight-${r.id}`}>
              <Count n={r.inFlight} />
            </td>
            <td className="num mono">
              {r.needsYou > 0 ? (
                <button className="link warn-text" onClick={(e) => (e.stopPropagation(), nav.go("needs", { pipeline: r.id }))}>
                  {r.needsYou}
                </button>
              ) : (
                <span className="dim">0</span>
              )}
            </td>
            <td className="num mono" data-testid={`ov-today-${r.id}`}>
              <Count n={r.today} />
            </td>
            <td className="num mono" data-testid={`ov-cost-${r.id}`}>
              {r.finished ? money(r.avgUsd) : <span className="dim">–</span>}
              {r.finished > 0 && r.trend && <TrendArrow cur={r.trend.current.avgUsd} prev={r.trend.previous.avgUsd} lowerIsBetter flatBelowPct={1} title={(t) => trendTitle(t, r.trend!, "avgUsd")} testId={`ov-cost-trend-${r.id}`} />}
            </td>
            <td className="num mono" data-testid={`ov-runtime-${r.id}`}>
              {r.finished && r.avgMs !== undefined ? age(r.avgMs) : <span className="dim">–</span>}
              {r.finished > 0 && r.avgMs !== undefined && r.trend && <TrendArrow cur={r.trend.current.avgMs} prev={r.trend.previous.avgMs} lowerIsBetter flatBelowPct={1} title={(t) => trendTitle(t, r.trend!, "avgMs")} testId={`ov-runtime-trend-${r.id}`} />}
            </td>
            <td className="ov-act" onClick={(e) => e.stopPropagation()}>
              <button
                className={r.running ? "" : "primary"}
                disabled={toggle.busy || (!r.running && (r.errors > 0 || !!r.unreviewed))}
                title={!r.running && r.unreviewed ? "Not reviewed: open it, go through every step and press Mark reviewed before you start it." : !r.running && r.errors > 0 ? "Fix its problems first (open it to see them)." : r.running ? "Stop: nothing new comes in; items wait where they are." : "Start: watch its triggers and run its items."}
                data-testid={`ov-toggle-${r.id}`}
                onClick={() => setRunning(r.id, !r.running)}
              >
                {r.running ? "Stop" : "Start"}
              </button>{" "}
              {focusHeld(r) ? (
                <span className="small dim" data-testid={`ov-focus-${r.id}`} title="Not in this session's `ns run --only`. Run all (the banner) lifts it.">
                  Held (ns run --only)
                </span>
              ) : (
              <button
                className={r.paused ? "pause on" : ""}
                disabled={toggle.busy || (!r.running && !r.paused) || (r.paused && !!r.unreviewed)}
                title={!r.running && !r.paused ? "Start it first: a stopped pipeline has nothing to pause." : r.paused && r.unreviewed ? (r.pausedForReview ? "Paused until it is reviewed: open it, go through every step and press Mark reviewed, which resumes it." : "Not reviewed: open it, go through every step and press Mark reviewed before you resume it.") : r.paused ? "Resume: check its triggers and take in new work again." : "Pause: take in nothing new. Items already in it run through to the end. To hold them too, use Stop."}
                data-testid={`ov-pause-${r.id}`}
                onClick={() => setPaused(r.id, !r.paused)}
              >
                {r.paused ? "Resume" : "Pause"}
              </button>
              )}
              {r.heldBy === "pipeline" && r.running && (() => {
                const d = drainLabel(r.inFlight, r.needsYou);
                return (
                  <>
                    {" "}
                    <span className={d.empty ? "small ok-text" : "small dim"} title={drainTitle(r.inFlight, r.needsYou)} data-testid={`ov-drain-${r.id}`}>
                      {d.text}
                    </span>
                  </>
                );
              })()}
              {toggling === r.id && <Err error={toggle.error} />}
            </td>
          </tr>
        ))}
      </tbody>
      ))}
    </table>
    {hide.hidden > 0 && (
      <p className="small dim ov-hidden" data-testid="ov-hidden">
        {hide.hidden} more not active.{" "}
        <button className="link" onClick={() => nav.go("pipelines")}>
          All pipelines
        </button>
        {problems && <> · {problems}</>}
      </p>
    )}
    </>
  );
}

/** The last hour as a strip: ticks where runs started, dots where they ended (red when failed). */
function Strip({ starts, ends, now }: { starts: number[]; ends: { at: number; stage: string }[]; now: number }) {
  const x = (t: number) => Math.max(0, Math.min(100, 100 - ((now - t) / 3_600_000) * 100));
  return (
    <svg className="ov-strip" viewBox="0 0 100 12" preserveAspectRatio="none" aria-label={`${starts.length} started and ${ends.length} ended in the last hour`}>
      <line x1="0" y1="6" x2="100" y2="6" className="ov-strip-base" />
      {starts.map((t, i) => (
        <line key={`s${i}`} x1={x(t)} x2={x(t)} y1="1" y2="11" className="ov-strip-start" />
      ))}
      {ends.map((e, i) => (
        <circle key={`e${i}`} cx={x(e.at)} cy="6" r="1.6" className={cls("ov-strip-end", e.stage === "failed" && "bad")} />
      ))}
    </svg>
  );
}

/** Which rows just had a run start or end, for a short pulse. */
function usePulse(rows: OverviewRow[] | null) {
  const last = useRef<Record<string, { s: number; e: number }>>({});
  const [pulse, setPulse] = useState<Record<string, "in" | "out">>({});
  useEffect(() => {
    if (!rows) return;
    const next: Record<string, "in" | "out"> = {};
    for (const r of rows) {
      const was = last.current[r.id];
      const s = Math.max(0, ...r.starts);
      const e = Math.max(0, ...r.ends.map((x) => x.at));
      if (was && e > was.e) next[r.id] = "out";
      else if (was && s > was.s) next[r.id] = "in";
      last.current[r.id] = { s, e };
    }
    if (!Object.keys(next).length) return;
    setPulse(next);
    const t = setTimeout(() => setPulse({}), 1200);
    return () => clearTimeout(t);
  }, [rows]);
  return pulse;
}
