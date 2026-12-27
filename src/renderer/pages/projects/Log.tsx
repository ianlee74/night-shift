import { useCallback, useEffect, useRef, useState } from "react";
import type { ProjectLogEntry } from "../../../shared/ui";
import { Err } from "../../components";
import { call, cls, useCall, useNav, when } from "../../lib";
import { addOlder, takeNewest, type Paged } from "../newest-list";

/** A project's Log: what its pipelines wrote with "Write to the project log", newest first. Text is shown as plain text, never Markdown. */

const PAGE = 100;
const LEVELS = ["info", "success", "warning", "error"] as const;
const BADGE: Record<string, string> = { info: "badge", success: "badge ok", warning: "badge amber", error: "badge bad" };

export function Log({ id }: { id: string }) {
  const nav = useNav();
  const [level, setLevel] = useState("");
  const [pipeline, setPipeline] = useState("");
  const [q, setQ] = useState("");
  const [search, setSearch] = useState("");
  const [{ rows: entries, more }, setList] = useState<Paged<ProjectLogEntry>>({ rows: [], more: false });
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  /** The newest page asked for last: an earlier one's answer is dropped. */
  const seq = useRef(0);
  /** The filters asked for last: older entries loaded for other ones are dropped. */
  const filters = useRef(0);
  /** The filters changed and nothing has loaded for them yet. */
  const startOver = useRef(true);
  const pipelines = useCall<{ id: string; name: string; project?: string }[]>("pipeline.list", {}, ["config.changed", "app.ready"]);
  const mine = (pipelines.data ?? []).filter((p) => p.project === id);

  // The search box applies after a pause in typing.
  useEffect(() => {
    const t = setTimeout(() => setSearch(q), 250);
    return () => clearTimeout(t);
  }, [q]);

  const filter = useCallback(() => ({ id, limit: PAGE, ...(level ? { level } : {}), ...(pipeline ? { pipeline } : {}), ...(search ? { q: search } : {}) }), [id, level, pipeline, search]);
  /** Loads the newest page: all there is to show when the filters changed (`fresh`), else added to what's there. */
  const reload = useCallback(async (fresh: boolean) => {
    const n = ++seq.current;
    if (fresh) (filters.current++, (startOver.current = true));
    setLoading(true);
    try {
      const r = await call<{ entries: ProjectLogEntry[]; more: boolean }>("project.log", filter());
      if (n !== seq.current) return;
      const page = { rows: r.entries, more: r.more };
      const all = startOver.current;
      startOver.current = false;
      setList((cur) => (all ? page : takeNewest(cur, page)));
      setError(null);
    } catch (e) {
      if (n === seq.current) setError((e as Error).message);
    } finally {
      if (n === seq.current) setLoading(false);
    }
  }, [filter]);
  useEffect(() => {
    void reload(true);
    const off = window.nightShift.on("project.log.changed", (d) => {
      if ((d as { project?: string } | null)?.project === id) void reload(false);
    });
    return () => off();
  }, [reload, id]);

  const loadMore = async () => {
    const last = entries.at(-1);
    if (!last) return;
    // A change of filter meanwhile loads its own page, and this one isn't for it. New entries at the top don't matter.
    const n = filters.current;
    setLoadingMore(true);
    try {
      const r = await call<{ entries: ProjectLogEntry[]; more: boolean }>("project.log", { ...filter(), before: last.id });
      if (n !== filters.current) return;
      setList((cur) => addOlder(cur, last.id, { rows: r.entries, more: r.more }));
      setError(null);
    } catch (e) {
      if (n === filters.current) setError((e as Error).message);
    } finally {
      setLoadingMore(false);
    }
  };

  return (
    <div className="stack" data-testid="project-log">
      <div className="row">
        <label className="small dim" htmlFor="pj-level">
          Level
        </label>
        <select id="pj-level" value={level} onChange={(e) => setLevel(e.target.value)} data-testid="project-log-level">
          <option value="">All</option>
          {LEVELS.map((l) => (
            <option key={l} value={l}>
              {l[0]!.toUpperCase() + l.slice(1)}
            </option>
          ))}
        </select>
        <label className="small dim" htmlFor="pj-pipeline">
          Pipeline
        </label>
        <select id="pj-pipeline" value={pipeline} onChange={(e) => setPipeline(e.target.value)} data-testid="project-log-pipeline">
          <option value="">All</option>
          {mine.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
        <input type="search" placeholder="Search the log" aria-label="Search the log" value={q} onChange={(e) => setQ(e.target.value)} data-testid="project-log-search" />
      </div>
      <Err error={error} />
      {entries.length ? (
        <ul className="pj-log">
          {entries.map((x) => (
            <li key={x.id} className={cls("pj-log-entry", x.level)} data-testid="project-log-entry">
              <div className="row">
                <span className="small dim mono">{when(x.at)}</span>
                <span className={BADGE[x.level] ?? "badge"}>{x.level}</span>
                {x.test && <span className="badge">test</span>}
                {x.title && <b>{x.title}</b>}
                <span className="grow" />
                {x.pipeline && (
                  <button className="link small" onClick={() => nav.go("pipelines", { id: x.pipeline! })}>
                    {x.pipelineName ?? x.pipeline}
                  </button>
                )}
                {x.workId && (
                  <button className="link small" onClick={() => nav.go("work", { id: String(x.workId) })}>
                    #{x.workId}
                    {x.workTitle ? ` ${x.workTitle}` : ""}
                  </button>
                )}
              </div>
              <div className="pj-log-text">{x.text}</div>
            </li>
          ))}
        </ul>
      ) : (
        !loading &&
        !error && (
          <p className="quiet dim">
            {level || pipeline || search ? (
              "No entries match."
            ) : (
              <>
                Nothing logged yet. Add an action that does <b>Write to the project log</b> to a pipeline in this project.
              </>
            )}
          </p>
        )
      )}
      {more && (
        <div>
          <button onClick={() => void loadMore()} disabled={loading || loadingMore} data-testid="project-log-more">
            Load more
          </button>
        </div>
      )}
    </div>
  );
}
