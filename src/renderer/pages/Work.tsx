import { Fragment, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { groupByRef, parseRefQuery } from "../../shared/reference";
import { PAGE, mergeRows, nextShown, pageOf, wantMore } from "./work/paging";
import { STAGE_LABELS } from "../../shared/ui";
import { Empty, Err } from "../components";
import { age, cls, money, useCall, useNav, useNow, useProject, useViewing, when, type Nav } from "../lib";
import { ProjectNote, ProjectTag, useProjectLabel } from "./home/ProjectNote";
import { Inspector, StageBadge } from "./work/Inspector";
import { ApprovalGroup, approvalGroups } from "./work/needs";
import { AskCard } from "./work/AskCard";
import { ranFor, refTotals } from "./work/totals";
import { FINAL, type LedgerExtra, type Need, type PipelineLite, type WorkItem } from "./work/types";
import { CHIPS, chipFor, defaultChip, needsInView, type Chip } from "./work/chips";
import "./work/work.css";

/**
 * Work: one screen for everything the pipelines are doing. A dense ledger of work items on the
 * left (filter chips, a text filter, pipeline and stage), and the selected item's inspector on the
 * right: what waits on you, its path and step runs, events, AI calls, links and raw record. Needs
 * you is this screen opened on a filter. With a project chosen in the side menu the ledger
 * lists that project's work only; an item opened by its id still opens, whatever its project.
 * Opened plainly, it starts on Needs you when something waits on you, and on All otherwise.
 */

export { AskCard, StageBadge };
export type { AskCardData } from "./work/types";

const STAGES = ["running", "needs_you", "done", "failed", "cancelled"];

const stageFor = (nav: Pick<Nav, "params">) => (nav.params.stage && !["needs_you", "failed", "done"].includes(nav.params.stage) ? nav.params.stage : "");

export function Work() {
  const nav = useNav();
  const project = useProject();
  const [chip, setChip] = useState<Chip | null>(() => chipFor(nav));
  const [stage, setStage] = useState(() => stageFor(nav));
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
    setStage(stageFor(nav));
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
  useEffect(() => setShown(PAGE), [pipeline, project.id]);
  const [byRef, setByRef] = useState(() => localStorage.getItem("work.groupByRef") === "1");
  useEffect(() => localStorage.setItem("work.groupByRef", byRef ? "1" : "0"), [byRef]);
  const scope = { pipeline: pipeline || undefined, project: project.id ?? undefined, ref: refArg };
  const list = useCall<WorkItem[]>("work.list", { ...scope, limit: shown + 1 });
  const activeList = useCall<WorkItem[]>("work.list", { ...scope, active: true, limit: 500 });
  const needs = useCall<Need[]>("needs.list", {});
  // Step and cost columns come from an extra command; without it the ledger shows the rest.
  const extra = useCall<LedgerExtra[]>("work.ledger", { ...scope, limit: shown + 1 });
  const activeExtra = useCall<LedgerExtra[]>("work.ledger", { ...scope, active: true, limit: 500 });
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
  const page = useMemo(() => pageOf(list.data, shown), [list.data, shown]);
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
    }
  };
  const counts = Object.fromEntries(CHIPS.map((c) => [c.id, items.filter((w) => match(c.id, w)).length])) as Record<Chip, number>;
  const text = refOn ? "" : q.trim().toLowerCase();
  // With all projects shown, a row names its pipeline's project, so the text filter finds it too.
  const projectLabel = useProjectLabel();
  const rows = items.filter(
    (w) => match(chip ?? "all", w) && (!stage || w.stage === stage) && (!text || `#${w.id} ${w.title} ${w.type ?? ""} ${w.ref?.label ?? ""} ${w.ref?.full ?? ""} ${names.get(w.pipeline) ?? w.pipeline} ${projectLabel(w.pipeline) ?? ""} ${extras.get(w.id)?.worker ?? ""}`.toLowerCase().includes(text)),
  );
  // Group by ref: each source reference's items together (newest group first), oldest item first in each.
  if (byRef) rows.splice(0, rows.length, ...groupByRef(rows));
  const groups = chip === "needs" ? approvalGroups(openNeeds) : [];
  const hasExtra = !!extra.data;

  const box = useRef<HTMLDivElement>(null);
  const tabId = rows.some((w) => w.id === cursor) ? cursor : (rows[0]?.id ?? null);
  const open = (id: number) => {
    setSelected(id);
    setCursor(id);
    // A click anywhere on the row leaves focus on its title, so the arrow keys carry on from there.
    box.current?.querySelector<HTMLButtonElement>(`button[data-row="${id}"]`)?.focus();
  };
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
  useEffect(() => {
    if (wantMore({ nearEnd, loading: list.loading, loaded: list.data?.length ?? null, shown })) setShown(nextShown(shown));
  }, [nearEnd, list.data, list.loading, shown]);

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
              {c.id !== "all" && (
                <>
                  {" "}
                  <span className={cls("mono", c.id === "needs" && counts[c.id] > 0 && "warn-text", c.id === "failed" && counts[c.id] > 0 && "bad")}>{counts[c.id]}</span>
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
          <label>
            <span className="dim small">Stage</span>
            <select value={stage} onChange={(e) => setStage(e.target.value)} data-testid="work-stage">
              <option value="">Any</option>
              {STAGES.map((s) => (
                <option key={s} value={s}>
                  {STAGE_LABELS[s] ?? s}
                </option>
              ))}
            </select>
          </label>
          <label title="Show each source reference's items together, such as one GitHub issue's items across pipelines">
            <input type="checkbox" checked={byRef} onChange={(e) => setByRef(e.target.checked)} data-testid="work-group-ref" />
            <span className="dim small">Group by ref</span>
          </label>
          <span className="dim small mono" data-testid="work-count">
            {rows.length} shown
          </span>
        </div>
        <Err error={list.error ?? needs.error} />

        {groups.map((g) => (
          <ApprovalGroup key={g.map((n) => n.id).join(",")} needs={g} now={now} onDone={reloadAll} onOpen={open} />
        ))}

        <div className="wk-scroll" data-testid="work-list" ref={box} onKeyDown={onKey}>
          {!list.data || chip === null ? (
            <p className="dim">Loading…</p>
          ) : !rows.length ? (
            <Empty>{chip === "needs" ? "Nothing needs you right now." : refOn ? "No work has that reference." : project.id && !items.length ? `No work in ${project.name} yet.` : "No work matches."}</Empty>
          ) : (
            <table className="wk-table">
              <thead>
                <tr>
                  <th>#</th>
                  <th title="The number or tag it has in its source: issue or PR number, release tag, ticket id">Ref</th>
                  <th>Title</th>
                  <th>Pipeline</th>
                  <th>Stage</th>
                  {hasExtra && <th title="The step it is at, or the last one it ran">Step</th>}
                  <th className="num" title="Time in its current state">
                    Age
                  </th>
                  {hasExtra && (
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
                          {/* With the ledger the label spans #, Ref, Title, Pipeline, Stage, Step and Age (7); Run time and Cost follow. */}
                          <td colSpan={hasExtra ? 7 : 6}>
                            <span className="mono">{w.ref?.label ?? key}</span>{" "}
                            <span className="dim small">
                              {w.ref?.full && w.ref.full !== w.ref.label ? `${w.ref.full} · ` : ""}
                              {size} item{size === 1 ? "" : "s"}
                            </span>
                          </td>
                          {hasExtra && t && (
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
                    <tr className={cls(w.id === selected && "sel", w.id === tabId && "cur")} onClick={() => open(w.id)} data-testid={`work-row-${w.id}`}>
                      <td className="mono dim">{w.id}</td>
                      <td className="mono wk-ref" title={w.ref?.full} data-testid={`work-ref-${w.id}`}>
                        {w.ref &&
                          (w.ref.url ? (
                            <a href={w.ref.url} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()}>
                              {w.ref.label}
                            </a>
                          ) : (
                            w.ref.label
                          ))}
                      </td>
                      <td className="wk-title">
                        <button
                          className="link"
                          data-row={w.id}
                          tabIndex={w.id === tabId ? 0 : -1}
                          aria-current={w.id === selected ? "true" : undefined}
                          title={w.reason ?? undefined}
                          onFocus={() => setCursor(w.id)}
                          onClick={(e) => {
                            e.stopPropagation();
                            open(w.id);
                          }}
                        >
                          {w.title || `#${w.id}`}
                        </button>
                        {w.type && <span className="dim small mono"> {w.type}</span>}
                      </td>
                      <td className="wk-soft">
                        {names.get(w.pipeline) ?? w.pipeline}
                        <ProjectTag pipeline={w.pipeline} />
                      </td>
                      <td>
                        <StageMark stage={w.stage} running={w.running} asked={needIds.has(w.id)} />
                      </td>
                      {hasExtra && (
                        <td className="mono wk-soft" title={x?.model ? `Latest model: ${x.model}` : undefined}>
                          {x?.worker ?? ""}
                        </td>
                      )}
                      <td className="num mono wk-soft" title={`In this stage since ${when(w.stageSince ?? w.updatedAt)}; created ${when(w.createdAt)}`}>
                        {age(now - (w.stageSince ?? w.updatedAt))}
                      </td>
                      {hasExtra && (
                        <td className="num mono wk-soft" data-testid={`work-runtime-${w.id}`} title={x?.runningSince?.length ? "Running now" : undefined}>
                          {x && (x.runMs || x.runningSince?.length) ? age(ranFor(x, now)) : ""}
                        </td>
                      )}
                      {hasExtra && (
                        <td className="num mono" title={x?.calls ? `${x.calls} AI call${x.calls === 1 ? "" : "s"}` : "No AI calls"}>
                          {x?.calls ? money(x.costUsd) : ""}
                        </td>
                      )}
                    </tr>
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          )}
          <div className="wk-end dim small" ref={endRef} data-testid="work-end">
            {list.loading && shown > PAGE && <span role="status">Loading…</span>}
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

/** A stage in the ledger: a dot and its name, coloured by whether it runs, waits on you or failed. */
/** The key items are grouped by: their source reference, case ignored; none for items without one. */
function refKey(w: WorkItem): string | null {
  return w.ref?.full ? w.ref.full.toLowerCase() : null;
}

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
