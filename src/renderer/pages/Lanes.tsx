import { useEffect, useRef, useState } from "react";
import { STAGE_LABELS, type WorkGrid } from "../../shared/ui";
import { Empty, Err, Loading } from "../components";
import { age, cls, useCall, useNav, useNow, useProject } from "../lib";
import { ProjectNote, ProjectTag, useProjectLabel } from "./home/ProjectNote";

/**
 * Lanes: a live board for one pipeline, one column per stage; cards flash when they arrive. With a
 * project chosen in the side menu, only its pipelines are on offer.
 */

interface WorkItem {
  id: number;
  pipeline: string;
  stage: string;
  title: string;
  type: string | null;
  running: boolean;
  updatedAt: number;
  stageSince: number;
}

const LANES = ["intake", "triaging", "ready", "waiting", "building", "verifying", "delivering", "monitoring", "needs_you", "failed", "done"];
const DAY = 86_400_000;

export function Lanes() {
  const nav = useNav();
  const grid = useCall<WorkGrid>("work.grid", {});
  const [pipeline, setPipeline] = useState(nav.params.pipeline ?? "");
  const project = useProject();
  const projectLabel = useProjectLabel();
  const rows = (grid.data?.rows ?? []).filter((r) => project.has(r.pipeline));
  // A pipeline outside the chosen project isn't shown: the project's first one is.
  const pid = (project.has(pipeline) ? pipeline : "") || rows[0]?.pipeline || "";
  const work = useCall<WorkItem[]>(pid ? "work.list" : null, { pipeline: pid, limit: 500 });
  const now = useNow(15_000);
  const seen = useRef<Set<number> | null>(null);
  const [fresh, setFresh] = useState<Set<number>>(new Set());

  // Cards that weren't on the board (or were in another lane) last time flash once.
  const keyOf = (w: WorkItem) => w.id * 100 + LANES.indexOf(w.stage);
  useEffect(() => {
    if (!work.data) return;
    const keys = new Set(work.data.map(keyOf));
    if (seen.current) {
      const n = new Set([...keys].filter((k) => !seen.current!.has(k)).map((k) => Math.floor(k / 100)));
      if (n.size) {
        setFresh(n);
        const t = setTimeout(() => setFresh(new Set()), 1300);
        seen.current = keys;
        return () => clearTimeout(t);
      }
    }
    seen.current = keys;
  }, [work.data]); // eslint-disable-line react-hooks/exhaustive-deps

  if (grid.error) return <Err error={grid.error} />;
  if (!grid.data) return <Loading />;
  if (!rows.length)
    return (
      <div className="stack">
        <ProjectNote />
        <Empty>{project.id ? `No pipelines in ${project.name} yet.` : "No pipelines yet."}</Empty>
      </div>
    );
  const row = rows.find((r) => r.pipeline === pid);
  const items = (work.data ?? []).filter((w) => w.stage !== "cancelled" && (w.stage !== "done" || now - w.updatedAt < DAY));
  return (
    <div className="stack">
      <ProjectNote />
      <section className="card filters">
        <label>
          Pipeline
          <select value={pid} onChange={(e) => ((seen.current = null), setPipeline(e.target.value))}>
            {rows.map((r) => (
              <option key={r.pipeline} value={r.pipeline}>
                {r.name}
                {projectLabel(r.pipeline) ? ` (${projectLabel(r.pipeline)})` : ""}
              </option>
            ))}
          </select>
        </label>
        <ProjectTag pipeline={pid} />
        {row && (
          <button className="ghost" onClick={() => nav.go("pipelines", { id: row.pipeline })} title="Open this pipeline to start or stop it">
            {row.automation ? "Running" : "Stopped: nothing here starts on its own"}
          </button>
        )}
        <span className="grow" />
        <span className="dim small">Done shows the last 24 hours.</span>
      </section>
      <Err error={work.error} />
      <div className="lanes" data-testid="lanes">
        {LANES.map((s) => {
          const cards = items.filter((w) => w.stage === s).sort((a, b) => a.stageSince - b.stageSince);
          const state = row?.cells[s as keyof typeof row.cells]?.state;
          return (
            <div key={s} className="lane">
              <h2>
                <span>{STAGE_LABELS[s] ?? s}</span>
                <span className={cls(state === "red" && "bad", state === "amber" && "warn")}>{cards.length}</span>
              </h2>
              {cards.map((w) => {
                const tone = s === "failed" ? "red" : s === "needs_you" ? (now - w.stageSince > DAY ? "red" : "amber") : "";
                return (
                  <button key={w.id} className={cls("lane-card", tone, fresh.has(w.id) && (s === "failed" ? "flash-bad" : "flash-in"))} onClick={() => nav.go("work", { id: String(w.id) })}>
                    <div className="t">
                      #{w.id} {w.title}
                    </div>
                    <div className="dim small">
                      {w.type ?? ""}
                      {w.running ? " · running" : ""} · {age(now - (w.stageSince ?? w.updatedAt))}
                    </div>
                  </button>
                );
              })}
            </div>
          );
        })}
      </div>
    </div>
  );
}
