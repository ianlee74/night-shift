import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { groupByRef, parseRefQuery } from "../../shared/reference";
import { PAGE, mergeRows, nextShown, pageOf, wantMore } from "./work/paging";
import { Empty, Err } from "../components";
import { age, cls, money, useCall, useNav, useNow, useProject, useViewing, LIVE, when } from "../lib";
import { ProjectNote, useProjectLabel } from "./home/ProjectNote";
import { Inspector } from "./work/Inspector";
import { StageBadge } from "./work/StageBadge";
import { ApprovalGroup, approvalGroups, groupKey } from "./work/needs";
import { AskCard } from "./work/AskCard";
import { ranFor, refTotals } from "./work/totals";
import { FINAL, type LedgerExtra, type Need, type PipelineLite, type WorkItem } from "./work/types";
import { allLoaded, CHIPS, chipCount, chipFor, defaultChip, needsInView, stageOfChip, type Chip } from "./work/chips";
import { columnsFor, leadColumns } from "./work/columns";
import { LedgerRow } from "./work/LedgerRow";
import "./work/work.css";

/**
 * Work: one screen for everything the pipelines are doing. A dense ledger of work items on the
 * left (filter chips, a text filter and pipeline), and the selected item's inspector on the
 * right: what waits on you, its path and step runs, events, AI calls, links and raw record. Needs
 * you is this screen opened on a filter. With a project chosen in the side menu the ledger
 * lists that project's work only; an item opened by its id still opens, whatever its project.
 * Opened plainly, it starts on Needs you when something waits on you, and on All otherwise.
 */

export { AskCard, StageBadge };
export type { AskCardData } from "./work/types";

const DAY = 86_400_000;
/** The most items asked for at once when a list isn't loaded a page at a time. */
const MOST = 500;

export function Work() {
  const nav = useNav();
  const project = useProject();
  const [chip, setChip] = useState<Chip | null>(() => chipFor(nav));
  /** Only items that changed in the last 24 hours: what Home's figures count. */
  const [recent, setRecent] = useState(nav.params.recent === "1");
  const [picked, setPipeline] = useState(nav.params.pipeline ?? "");
  // A pipeline outside the chosen project isn't on offer, so it isn't a filter either.
  const pipeline = picked && project.has(picked) ? picked : "";
  const [q, setQ] = useState("");
  const [selected, setSelected] = useState<number | null>(nav.params.id ? Number(nav.params.id) || null : null);
  const [cursor, setCursor] = useState<number | null>(selected);
  useViewing(selected !== null ? { work: selected } : null);

  // The shell may keep this screen mounted while it moves between the work and needs views.
  const navKey = `${nav.page}|${JSON.stringify(nav.params)}`;
  const first = useRef(navKey);
  useEffect(() => {
    if (first.current === navKey) return;
    first.current = navKey;
    setChip(chipFor(nav));
    setRecent(nav.params.recent === "1");
    setPipeline(nav.params.pipeline ?? "");
    setShown(PAGE);
    if (nav.params.id) setSelected(Number(nav.params.id) || null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [navKey]);

  const pipelines = useCall<PipelineLite[]>("pipeline.list", {}, ["config.changed"]);
  const status = useCall<{ paused: boolean; pausedProjects?: string[]; pausedPipelines?: string[]; focus?: string[] | null }>("app.status", {}, ["app.status", "app.ready", "app.paused"]);
  // `ref:<value>` searches the whole history in the engine; the value is debounced before it goes into the call.
  const refQuery = parseRefQuery(q);
  const [refArg, setRefArg] = useState<string | undefined>(undefined);
  useEffect(() => {
    if (refQuery === null) return setRefArg(undefined);
    const t = setTimeout(() => setRefArg(refQuery), 300);
    return () => clearTimeout(t);
  }, [refQuery]);
  const refOn = refQuery !== null;
  // The ledger loads PAGE items at a time: one more than shown, to know whether there is more to load as the user scrolls.
  const [shown, setShown] = useState(PAGE);
  useEffect(() => setShown(PAGE), [pipeline, project.id, chip]);
  const [byRef, setByRef] = useState(() => localStorage.getItem("work.groupByRef") === "1");
  useEffect(() => localStorage.setItem("work.groupByRef", byRef ? "1" : "0"), [byRef]);
  const scope = { pipeline: pipeline || undefined, project: project.id ?? undefined, ref: refArg };
  // Items still active are all loaded, always. The others are asked for by stage, so the engine finds
  // the failed ones however far back they are, and only when the open chip lists any.
  const stage = stageOfChip(chip);
  const paged = chip !== null && !allLoaded(chip);
  const about = { ...scope, stage: stage ?? undefined };
  const keep = JSON.stringify(about);
  const limit = recent ? MOST : shown + 1;
  const list = useCall<WorkItem[]>(paged ? "work.list" : null, { ...about, limit }, LIVE, 0, { keep });
  const activeList = useCall<WorkItem[]>("work.list", { ...scope, active: true, limit: MOST });
  const needs = useCall<Need[]>("needs.list", {});
  // Step and cost columns come from an extra command; without it the ledger shows the rest.
  const extra = useCall<LedgerExtra[]>(paged ? "work.ledger" : null, { ...about, limit }, LIVE, 0, { keep });
  const activeExtra = useCall<LedgerExtra[]>(stage ? null : "work.ledger", { ...scope, active: true, limit: MOST });
  const now = useNow();

  const names = useMemo(() => new Map((pipelines.data ?? []).map((p) => [p.id, p.name])), [pipelines.data]);
  const extras = useMemo(() => new Map([...(activeExtra.data ?? []), ...(extra.data ?? [])].map((x) => [x.id, x])), [extra.data, activeExtra.data]);
  const openNeeds = useMemo(() => needsInView(needs.data ?? [], pipeline, project.id, project.has), [needs.data, pipeline, project]);
  // Opened without a filter, the chip is picked once, when the needs first load; after that it stays.
  useEffect(() => {
    if (chip !== null) return;
    const d = defaultChip(needs.data ? openNeeds : null, !!needs.error);
    if (d) setChip(d);
  }, [chip, needs.data, needs.error, openNeeds]);
  const needIds = useMemo(() => new Set(openNeeds.map((n) => n.work_id)), [openNeeds]);

  const inProject = (data: WorkItem[] | null) => (project.id ? (data ?? []).filter((w) => project.has(w.pipeline)) : (data ?? []));
  const page = useMemo(() => pageOf(list.data, limit === MOST ? MOST : shown), [list.data, limit, shown]);
  // Items past the loaded page that still wait on you get a row made from their question. Active items
  // older than the page are merged in too, so they stay under the Active, Running and Waiting chips
  // however far back they are; they don't count toward whether there is more to load.
  const items = useMemo(() => mergeRows(inProject(page.rows), inProject(activeList.data), openNeeds, refArg), [page.rows, activeList.data, openNeeds, project, refArg]);

  const match = (c: Chip, w: WorkItem) => {
    const mine = w.stage === "needs_you" || needIds.has(w.id);
    switch (c) {
      case "all":
        return true;
      case "active":
        return !FINAL.includes(w.stage) && w.stage !== "cancelled";
      case "needs":
        return mine;
      case "running":
        return w.running;
      case "waiting":
        return !FINAL.includes(w.stage) && !w.running && !mine;
      case "failed":
        return w.stage === "failed";
      case "done":
        return w.stage === "done";
      case "cancelled":
        return w.stage === "cancelled";
    }
  };
  const counts = Object.fromEntries(CHIPS.map((c) => [c.id, items.filter((w) => match(c.id, w)).length])) as Record<Chip, number>;
  const badge = (c: Chip) => chipCount(c, chip === c, counts[c], page.more);
  const text = refOn ? "" : q.trim().toLowerCase();
  // With all projects shown, a row names its pipeline's project, so the text filter finds it too.
  const projectLabel = useProjectLabel();
  const rows = items.filter(
    (w) => match(chip ?? "all", w) && (!recent || w.updatedAt >= now - DAY) && (!text || `#${w.id} ${w.title} ${w.type ?? ""} ${w.ref?.label ?? ""} ${w.ref?.full ?? ""} ${names.get(w.pipeline) ?? w.pipeline} ${projectLabel(w.pipeline) ?? ""} ${extras.get(w.id)?.worker ?? ""}`.toLowerCase().includes(text)),
  );
  // Group by ref: each source reference's items together (newest group first), oldest item first in each.
  if (byRef) rows.splice(0, rows.length, ...groupByRef(rows));
  const groups = chip === "needs" ? approvalGroups(openNeeds) : [];
  const hasExtra = !!(extra.data ?? activeExtra.data);
  /** Whether the rows on screen are in: an older engine error keeps the last ones. */
  const ready = chip !== null && (paged ? !!list.data : !!activeList.data);

  const box = useRef<HTMLDivElement>(null);
  const tabId = rows.some((w) => w.id === cursor) ? cursor : (rows[0]?.id ?? null);
  const open = useCallback((id: number) => {
    setSelected(id);
    setCursor(id);
    // A click anywhere on the row leaves focus on its title, so the arrow keys carry on from there.
    box.current?.querySelector<HTMLButtonElement>(`button[data-row="${id}"]`)?.focus();
  }, []);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const cols = columnsFor(width, hasExtra);
  const reloadAll = () => (void list.reload(), void activeList.reload(), void needs.reload(), void extra.reload(), void activeExtra.reload());
  // Scrolling near the end of the list loads the next page. The page scrolls in the shell's `.main`.
  const endRef = useRef<HTMLDivElement>(null);
  const [nearEnd, setNearEnd] = useState(false);
  useEffect(() => {
    const el = endRef.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver((es) => setNearEnd(es[es.length - 1]!.isIntersecting), {
      root: box.current?.closest(".main") ?? null,
      rootMargin: "0px 0px 300px 0px",
    });
    io.observe(el);
    return () => io.disconnect();
  }, []);
  // Typed text is looked for in what's loaded. Going on through the whole history for it is the owner's
  // choice (Look further back): each page is another round of queries that may find nothing.
  const auto = paged && !text && !recent;
  useEffect(() => {
    if (auto && wantMore({ nearEnd, loading: list.loading, loaded: list.data?.length ?? null, shown })) setShown(nextShown(shown));
  }, [auto, nearEnd, list.data, list.loading, shown]);

  /** Up and down move the highlighted row; Enter (or Space) on its title opens it. */
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const t = e.target as HTMLElement;
    if (["INPUT", "TEXTAREA", "SELECT"].includes(t.tagName) || !rows.length) return;
    const at = rows.findIndex((w) => w.id === tabId);
    let to = -1;
    if (e.key === "ArrowDown") to = Math.min(rows.length - 1, at + 1);
    else if (e.key === "ArrowUp") to = Math.max(0, at - 1);
    else if (e.key === "Home") to = 0;
    else if (e.key === "End") to = rows.length - 1;
    else return;
    e.preventDefault();
    const id = rows[to]!.id;
    setCursor(id);
    box.current?.querySelector<HTMLButtonElement>(`button[data-row="${id}"]`)?.focus();
  };

  return (
    <div className={cls("wk", selected !== null && "open")}>
      <section className="wk-ledger" aria-label="Work">
        <ProjectNote />
        <div className="wk-chips" role="group" aria-label="Filter work">
          {CHIPS.map((c) => (
            <button key={c.id} className={cls("wk-chip", chip !== null && chip === c.id && "on")} aria-pressed={chip === c.id} title={c.hint} onClick={() => setChip(c.id)} data-testid={`work-filter-${c.id}`}>
              {c.label}
              {badge(c.id) !== null && (
                <>
                  {" "}
                  <span className={cls("mono", c.id === "needs" && counts[c.id] > 0 && "warn-text", c.id === "failed" && counts[c.id] > 0 && "bad")}>{badge(c.id)}</span>
                </>
              )}
            </button>
          ))}
        </div>
        <div className="wk-tools">
          <input className="grow" type="search" placeholder="Filter by title, id, ref, kind or step; ref:123 searches all work" aria-label="Search work" value={q} onChange={(e) => setQ(e.target.value)} data-testid="work-search" />
          <label>
            <span className="dim small">Pipeline</span>
            <select value={pipeline} onChange={(e) => setPipeline(e.target.value)} data-testid="work-pipeline">
              <option value="">All</option>
              {(pipelines.data ?? [])
                .filter((p) => project.has(p.id))
                .map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                    {projectLabel(p.id) ? ` (${projectLabel(p.id)})` : ""}
                  </option>
                ))}
            </select>
          </label>
          {recent && (
            <button onClick={() => setRecent(false)} title="Show older ones too" data-testid="work-recent">
              Last 24 hours ✕
            </button>
          )}
          <label title="Show each source reference's items together, such as one GitHub issue's items across pipelines">
            <input type="checkbox" checked={byRef} onChange={(e) => setByRef(e.target.checked)} data-testid="work-group-ref" />
            <span className="dim small">Group by ref</span>
          </label>
          <span className="dim small mono" data-testid="work-count">
            {rows.length} shown
          </span>
        </div>
        <Err error={list.error ?? activeList.error ?? needs.error} />

        {groups.map((g) => (
          <ApprovalGroup key={groupKey(g[0]!)} needs={g} now={now} onDone={reloadAll} onOpen={open} />
        ))}

        <div className="wk-scroll" data-testid="work-list" ref={box} onKeyDown={onKey}>
          {!ready ? (
            <p className="dim">Loading…</p>
          ) : !rows.length ? (
            <Empty>{chip === "needs" ? "Nothing needs you right now." : refOn ? "No work has that reference." : project.id && !items.length ? `No work in ${project.name} yet.` : "No work matches."}</Empty>
          ) : (
            <table className="wk-table">
              <thead>
                <tr>
                  <th>#</th>
                  {cols.ref && <th title="The number or tag it has in its source: issue or PR number, release tag, ticket id">Ref</th>}
                  <th>Title</th>
                  <th>Pipeline</th>
                  <th>Stage</th>
                  {cols.step && <th title="The step it is at, or the last one it ran">Step</th>}
                  <th className="num" title="Time in its current state">
                    Age
                  </th>
                  {cols.runTime && (
                    <th className="num" title="How long its steps have run, added up (time waiting on you or on a timer doesn't count)">
                      Run time
                    </th>
                  )}
                  {hasExtra && (
                    <th className="num" title="Recorded cost of its AI calls so far">
                      Cost
                    </th>
                  )}
                </tr>
              </thead>
              <tbody>
                {rows.map((w, i) => {
                  const x = extras.get(w.id);
                  const key = refKey(w);
                  const head = byRef && key && (i === 0 || refKey(rows[i - 1]!) !== key);
                  const members = head ? rows.filter((r) => refKey(r) === key) : [];
                  const size = members.length;
                  const t = head ? refTotals(members.map((r) => extras.get(r.id)), now) : null;
                  return (
                    <Fragment key={w.id}>
                      {head && (
                        <tr className="wk-group" data-testid={`work-group-${key}`}>
                          {/* The label spans every column before Run time and Cost. */}
                          <td colSpan={leadColumns(cols)}>
                            <span className="mono">{w.ref?.label ?? key}</span>{" "}
                            <span className="dim small">
                              {w.ref?.full && w.ref.full !== w.ref.label ? `${w.ref.full} · ` : ""}
                              {size} item{size === 1 ? "" : "s"}
                            </span>
                          </td>
                          {cols.runTime && t && (
                            <td
                              className="num mono"
                              data-testid={`work-group-runtime-${key}`}
                              title={`Run time of the ${size} item${size === 1 ? "" : "s"} shown, added up${t.running ? " · running now" : ""}`}
                            >
                              {t.timed ? age(t.ms) : ""}
                            </td>
                          )}
                          {hasExtra && t && (
                            <td
                              className="num mono"
                              data-testid={`work-group-cost-${key}`}
                              title={
                                t.calls > 0
                                  ? `${t.calls} AI call${t.calls === 1 ? "" : "s"} across the items shown${t.unknown > 0 ? `; ${t.unknown} item${t.unknown === 1 ? "" : "s"} without a known cost` : ""}`
                                  : "No AI calls"
                              }
                            >
                              {t.calls > 0 ? money(t.cost) : ""}
                            </td>
                          )}
                        </tr>
                      )}
                      <LedgerRow
                        {...cols}
                        id={w.id}
                        title={w.title}
                        type={w.type}
                        reason={w.reason}
                        refLabel={w.ref?.label}
                        refFull={w.ref?.full}
                        refUrl={w.ref?.url}
                        pipeline={w.pipeline}
                        pipelineName={names.get(w.pipeline) ?? w.pipeline}
                        stage={w.stage}
                        running={w.running}
                        asked={needIds.has(w.id)}
                        selected={w.id === selected}
                        current={w.id === tabId}
                        extra={hasExtra}
                        worker={x?.worker ?? ""}
                        model={x?.model ?? null}
                        age={age(now - (w.stageSince ?? w.updatedAt))}
                        ageTitle={`In this stage since ${when(w.stageSince ?? w.updatedAt)}; created ${when(w.createdAt)}`}
                        ran={x && (x.runMs || x.runningSince?.length) ? age(ranFor(x, now)) : ""}
                        ranNow={!!x?.runningSince?.length}
                        cost={x?.calls ? money(x.costUsd) : ""}
                        calls={x?.calls ?? 0}
                        onOpen={open}
                        onCursor={setCursor}
                      />
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          )}
          <div className="wk-end dim small" ref={endRef} data-testid="work-end">
            {list.loading && shown > PAGE && <span role="status">Loading…</span>}
            {paged && text && page.more && !list.loading && (
              <div className="wk-more">
                Looked through the newest {page.rows.length}.
                <button className="link" onClick={() => setShown(shown + 4 * PAGE)} data-testid="work-further">
                  Look further back
                </button>
              </div>
            )}
          </div>
        </div>
      </section>

      {selected !== null && (
        <aside className="wk-insp" aria-label={`Item ${selected}`} data-testid="work-inspector">
          <Inspector
            key={selected}
            id={selected}
            paused={status.data?.paused ?? false}
            pausedProjects={project.projects.filter((x) => status.data?.pausedProjects?.includes(x.id))}
            pausedPipelines={status.data?.pausedPipelines}
            focus={status.data?.focus}
            pipelines={pipelines.data ?? []}
            onClose={() => {
              setSelected(null);
              // Focus goes back to the row it came from.
              requestAnimationFrame(() => box.current?.querySelector<HTMLButtonElement>(`button[data-row="${selected}"]`)?.focus());
            }}
            onChanged={reloadAll}
            onOpen={(x) => (setSelected(x), setCursor(x))}
            onOpenPipeline={(pid) => nav.go("pipelines", { id: pid })}
          />
        </aside>
      )}
    </div>
  );
}

/** The key items are grouped by: their source reference, case ignored; none for items without one. */
function refKey(w: WorkItem): string | null {
  return w.ref?.full ? w.ref.full.toLowerCase() : null;
}
