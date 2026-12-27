import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { STAGE_LABELS } from "../../../shared/ui";
import { age, money, when } from "../../lib";
import { useProjectLabel } from "../home/ProjectNote";
import { leadColumns, type Columns } from "./columns";
import { LedgerRow } from "./LedgerRow";
import { ranFor, refTotals } from "./totals";
import type { LedgerExtra, WorkItem } from "./types";
import { DRAW_ALL, linesOf, offsets, pieces, stretch, type Line } from "./windowing";

/**
 * Work's list as a table. A long one draws only the rows on screen and some either side
 * (windowing.ts), with blank space for the others; the row the keyboard is on is always there.
 */

export function LedgerTable({ rows, byRef, cols, hasExtra, extras, names, needIds, now, selected, current, onOpen, onCursor }: {
  rows: WorkItem[];
  byRef: boolean;
  cols: Columns;
  /** Whether step, run time and cost are known at all. */
  hasExtra: boolean;
  extras: Map<number, LedgerExtra>;
  names: Map<string, string>;
  needIds: Set<number>;
  now: number;
  selected: number | null;
  /** The row the keyboard is on. */
  current: number | null;
  onOpen(id: number): void;
  onCursor(id: number): void;
}) {
  const lines = useMemo(() => linesOf(rows, byRef), [rows, byRef]);
  const body = useRef<HTMLTableSectionElement>(null);
  const [heights, setHeights] = useState({ row: 34, head: 35 });
  const at = useMemo(() => offsets(lines.length, (i) => ("head" in lines[i]! ? heights.head : heights.row)), [lines, heights]);
  const long = lines.length > DRAW_ALL;
  const [view, setView] = useState(() => stretch(0, window.innerHeight));
  /** Works out again which rows are on screen. */
  const look = useRef(() => {});
  look.current = () => {
    const el = body.current;
    const main = el?.closest(".main");
    if (!el || !main || !long) return;
    const top = el.getBoundingClientRect().top;
    const box = main.getBoundingClientRect();
    setView(stretch(box.top - top, box.bottom - top, view));
  };
  // A list that got shorter, or whose rows turned out higher, shows other rows at the same scroll position.
  useLayoutEffect(() => {
    // The average, since the table rounds a row up or down by half a pixel; less than that is no change.
    const height = (kind: string, was: number) => {
      const drawn = [...(body.current?.querySelectorAll(`tr[data-line=${kind}]`) ?? [])].map((r) => r.getBoundingClientRect().height);
      return drawn.reduce((a, h) => a + h, 0) / drawn.length || was;
    };
    const row = height("item", heights.row);
    const head = height("head", heights.head);
    if (long && (Math.abs(row - heights.row) > 0.5 || Math.abs(head - heights.head) > 0.5)) setHeights({ row, head });
    look.current();
  }, [lines, long, heights]);
  useEffect(() => {
    const main = body.current?.closest(".main");
    if (!long || !main) return;
    // Drawn before the browser paints the new position, so fast scrolling doesn't show blank space.
    const onScroll = () => flushSync(() => look.current());
    main.addEventListener("scroll", onScroll, { passive: true });
    // What's above the list (approvals, the filters) can grow and push it down.
    const ro = new ResizeObserver(() => look.current());
    ro.observe(main);
    const section = main.querySelector(".wk-ledger");
    if (section) ro.observe(section);
    return () => (main.removeEventListener("scroll", onScroll), ro.disconnect());
  }, [long]);

  const kept = current === null ? -1 : lines.findIndex((l) => "item" in l && l.item.id === current);
  /** With rows left out, screen readers are told how many there are and which one each is (the header is the first). */
  const rowIndex = (i: number) => (long ? i + 2 : undefined);
  const span = leadColumns(cols) + (cols.runTime ? 1 : 0) + (hasExtra ? 1 : 0);
  return (
    <table className="wk-table" aria-rowcount={long ? lines.length + 1 : undefined}>
      <thead>
        <tr aria-rowindex={long ? 1 : undefined}>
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
      <tbody ref={body}>
        {long && <WidestRow lines={lines} now={now} cols={cols} hasExtra={hasExtra} extras={extras} names={names} />}
        {pieces(at, view, kept < 0 ? [] : [kept]).map((p) => {
          if ("px" in p) {
            const before = lines[p.next];
            return (
              <tr key={before ? `blank-${"head" in before ? before.head : before.item.id}` : "blank-end"} className="wk-blank" aria-hidden="true">
                <td colSpan={span} style={{ height: p.px }} />
              </tr>
            );
          }
          const line = lines[p.line]!;
          if ("head" in line) return <GroupHead key={`ref-${line.head}`} id={line.head} members={line.members} cols={cols} hasExtra={hasExtra} extras={extras} now={now} rowIndex={rowIndex(p.line)} />;
          const w = line.item;
          const x = extras.get(w.id);
          return (
            <LedgerRow
              key={w.id}
              {...cols}
              id={w.id}
              rowIndex={rowIndex(p.line)}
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
              current={w.id === current}
              extra={hasExtra}
              worker={x?.worker ?? ""}
              model={x?.model ?? null}
              age={age(now - (w.stageSince ?? w.updatedAt))}
              ageTitle={`In this stage since ${when(w.stageSince ?? w.updatedAt)}; created ${when(w.createdAt)}`}
              ran={x && (x.runMs || x.runningSince?.length) ? age(ranFor(x, now)) : ""}
              ranNow={!!x?.runningSince?.length}
              cost={x?.calls ? money(x.costUsd) : ""}
              calls={x?.calls ?? 0}
              onOpen={onOpen}
              onCursor={onCursor}
            />
          );
        })}
      </tbody>
    </table>
  );
}

/** The heading of a group: its reference, how many items it has, and their run time and cost added up. */
function GroupHead({ id, members, cols, hasExtra, extras, now, rowIndex }: { id: string; members: WorkItem[]; cols: Columns; hasExtra: boolean; extras: Map<number, LedgerExtra>; now: number; rowIndex?: number }) {
  const ref = members[0]!.ref;
  const size = members.length;
  const t = refTotals(members.map((r) => extras.get(r.id)), now);
  return (
    <tr className="wk-group" data-line="head" aria-rowindex={rowIndex} data-testid={`work-group-${id}`}>
      {/* The label spans every column before Run time and Cost. */}
      <td colSpan={leadColumns(cols)}>
        <span className="mono">{ref?.label ?? id}</span>{" "}
        <span className="dim small">
          {ref?.full && ref.full !== ref.label ? `${ref.full} · ` : ""}
          {size} item{size === 1 ? "" : "s"}
        </span>
      </td>
      {cols.runTime && (
        <td className="num mono" data-testid={`work-group-runtime-${id}`} title={`Run time of the ${size} item${size === 1 ? "" : "s"} shown, added up${t.running ? " · running now" : ""}`}>
          {t.timed ? age(t.ms) : ""}
        </td>
      )}
      {hasExtra && (
        <td
          className="num mono"
          data-testid={`work-group-cost-${id}`}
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
  );
}

/**
 * A row nobody sees, with the longest text of each column, so the columns are as wide as for the whole
 * list and don't move as rows are drawn and left out. (A collapsed row has no height but counts for the widths.)
 */
function WidestRow({ lines, now, cols, hasExtra, extras, names }: { lines: Line[]; now: number; cols: Columns; hasExtra: boolean; extras: Map<number, LedgerExtra>; names: Map<string, string> }) {
  const projectLabel = useProjectLabel();
  const text = useMemo(() => {
    const rows = lines.flatMap((l) => ("item" in l ? [l.item] : []));
    const longest = (f: (w: WorkItem) => string) => rows.map(f).reduce((a, t) => (t.length > a.length ? t : a), "");
    return {
      id: longest((w) => String(w.id)),
      ref: longest((w) => w.ref?.label ?? ""),
      stage: longest((w) => (STAGE_LABELS[w.stage] ?? w.stage) + (w.running && w.stage !== "running" ? " · running" : "")),
      step: longest((w) => extras.get(w.id)?.worker ?? ""),
      cost: longest((w) => (extras.get(w.id)?.calls ? money(extras.get(w.id)!.costUsd) : "")),
      // The pipelines are few, so each is there with its project's tag.
      pipelines: [...new Set(rows.map((w) => w.pipeline))],
      // A group's cost is a sum, so it can be longer than any item's.
      groupCost: lines.map((l) => ("head" in l ? money(refTotals(l.members.map((w) => extras.get(w.id)), now).cost) : "")).reduce((a, t) => (t.length > a.length ? t : a), ""),
    };
    // The clock changes no cost.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lines, extras]);
  return (
    <tr className="wk-widest" aria-hidden="true">
      <td className="mono">{text.id}</td>
      {cols.ref && <td className="mono wk-ref">{text.ref}</td>}
      <td className="wk-title" />
      <td>
        {text.pipelines.map((p) => (
          <div key={p}>
            {names.get(p) ?? p}
            {projectLabel(p) && <span className="proj-tag">{projectLabel(p)}</span>}
          </div>
        ))}
      </td>
      <td>
        <span className="wk-stage">
          <span className="wk-dot" />
          {text.stage}
        </span>
      </td>
      {cols.step && <td className="mono">{text.step}</td>}
      <td className="num mono">9h 59m</td>
      {cols.runTime && <td className="num mono">9h 59m</td>}
      {hasExtra && (
        <td className="num mono">
          <div>{text.cost}</div>
          <b>{text.groupCost}</b>
        </td>
      )}
    </tr>
  );
}
