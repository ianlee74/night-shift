import type { FlowNode } from "../../../shared/flow";
import { cls } from "../../lib";
import { ROW, HEAD, type Card, type Layout, type PortRow } from "./model";
import { ROLE_LABEL } from "./types";
import "./pipeline.css";

/**
 * Draws a Flow layout: worker cards in four columns with live counts, a row per route on each
 * triage card, and the right-angled wires. What a click does is up to the page that uses it.
 */

export type Counts = FlowNode["counts"];

export interface CanvasProps {
  layout: Layout;
  /** Live counts by card key (`<role>:<id>`). */
  counts?: Record<string, Counts>;
  /** Notices set on each worker's step, by worker id. */
  notices?: Record<string, number>;
  /** Pipeline names and states, for the rows that name a pipeline on a shared triage card. */
  pipelines?: Record<string, { name: string; automation: boolean }>;
  selectedCard?: string | null;
  selectedPort?: string | null;
  /** Ports and cards changed in a draft that isn't applied yet. */
  draftPorts?: Set<string>;
  flash?: Record<string, "in" | "out">;
  /** Wires of other pipelines are drawn quieter than this one's. */
  focus?: string;
  cardHint: string;
  onCard(card: Card): void;
  /** Left out: ports are plain labels. `impliedToo` makes the matched-by-accepts ones clickable as well. */
  onPort?(port: PortRow): void;
  impliedToo?: boolean;
  onAddRoute?(pipeline: string): void;
  onPipeline?(pipeline: string): void;
}

const ZERO: Counts = { active: 0, needsYou: 0, waiting: 0, failed: 0, done24h: 0 };

export function Bell() {
  return (
    <svg aria-hidden="true" width="12" height="12" viewBox="0 0 24 24" className="pf-bell-icon">
      <path d="M6 9a6 6 0 0 1 12 0c0 6 2 7 2 7H4s2-1 2-7" />
      <path d="M10 20a2 2 0 0 0 4 0" />
    </svg>
  );
}

function CountLine({ c, role }: { c: Counts; role: Card["role"] }) {
  const bits: { text: string; tone?: string }[] = [];
  if (c.active) bits.push({ text: `${c.active} ${role === "monitor" ? "following" : "active"}`, tone: "on" });
  if (c.waiting) bits.push({ text: `${c.waiting} waiting`, tone: "on" });
  if (c.needsYou) bits.push({ text: `${c.needsYou} need${c.needsYou === 1 ? "s" : ""} you`, tone: "warn" });
  if (c.failed) bits.push({ text: `${c.failed} failed`, tone: "bad" });
  if (c.done24h) bits.push({ text: `${c.done24h} done today` });
  if (!bits.length) return <span className="pf-counts dim">idle</span>;
  return (
    <span className="pf-counts">
      {bits.map((b, i) => (
        <span key={b.text}>
          {i > 0 && <span className="dim"> · </span>}
          <span className={b.tone ? `pf-${b.tone}` : "pf-quiet"}>{b.text}</span>
        </span>
      ))}
    </span>
  );
}

export function FlowCanvas(props: CanvasProps) {
  const { layout, counts, notices, pipelines, selectedCard, selectedPort, draftPorts, flash, focus } = props;
  const quiet = (ps: string[]) => !!focus && !ps.includes(focus);
  return (
    <div className="pf-scroll">
      <div className="pf-canvas" style={{ width: layout.width, height: layout.height }}>
        <svg className="pf-wires" width={layout.width} height={layout.height} aria-hidden="true">
          {layout.wires.map((w) => {
            const c = cls(w.kind, w.implied && "implied", quiet(w.pipelines) && "quiet", w.port && draftPorts?.has(w.port) && "draft", w.port && w.port === selectedPort && "sel");
            return (
              <g key={w.key}>
                <path d={w.d} className={cls("wire", c)}>
                  <title>{w.title}</title>
                </path>
                <path d={w.head} className={cls("pf-head-arrow", c)} />
              </g>
            );
          })}
        </svg>
        {layout.columns.map((col) => (
          <div key={col.role} className="pf-col cap" style={{ left: col.x, width: 220 }}>
            {col.label}
          </div>
        ))}
        {layout.columns.map((col) =>
          layout.cards.some((c) => c.role === col.role) ? null : (
            <div key={col.role} className="pf-none dim small" style={{ left: col.x, top: 26, width: 220, height: HEAD }}>
              none
            </div>
          ),
        )}
        {layout.cards.map((card) => {
          const c = counts?.[card.key] ?? ZERO;
          const bells = notices?.[card.id] ?? 0;
          const state = card.missing ? "missing" : !card.enabled ? "off" : !card.automation ? "manual" : "";
          return (
            <div
              key={card.key}
              className={cls("pf-card", card.missing && "missing", !card.missing && !card.enabled && "off", c.needsYou > 0 && "has-needs", c.failed > 0 && "has-failed", selectedCard === card.key && "sel", flash?.[card.key] && `flash-${flash[card.key]}`)}
              style={{ left: card.x, top: card.y, width: card.w, height: card.h }}
              data-testid={`flow-${card.role}-${card.id}`}
              data-active={c.active}
              data-waiting={c.waiting}
              data-needs={c.needsYou}
              data-failed={c.failed}
              data-done={c.done24h}
            >
              <button
                className="pf-head"
                style={{ height: HEAD }}
                onClick={() => props.onCard(card)}
                aria-pressed={selectedCard === undefined ? undefined : selectedCard === card.key}
                title={props.cardHint}
                aria-label={`${card.name}, ${ROLE_LABEL[card.role].toLowerCase()}${state ? `, ${state === "manual" ? "set to manual" : state === "off" ? "turned off" : "missing"}` : ""}${bells ? `, ${bells} notice${bells > 1 ? "s" : ""}` : ""}. ${props.cardHint}`}
              >
                <span className="pf-name-row">
                  <b className="pf-name">{card.name}</b>
                  {state === "manual" && <span className="badge amber">Manual</span>}
                  {state === "off" && <span className="badge">Off</span>}
                  {state === "missing" && <span className="badge red">Missing</span>}
                  {bells > 0 && (
                    <span className="pf-bell" title={`${bells} notice${bells > 1 ? "s" : ""} set on this step`}>
                      <Bell />
                      {bells}
                    </span>
                  )}
                </span>
                <span className="pf-sub mono dim">{card.module}</span>
                <span className="pf-sub mono dim">{card.uses}</span>
                <CountLine c={c} role={card.role} />
              </button>
              {card.rows.map((r, i) => {
                const style = { height: ROW - 4 };
                if (r.kind === "group") {
                  const p = pipelines?.[r.pipeline];
                  const text = (
                    <>
                      <span className="pf-group-name">{p?.name ?? r.pipeline}</span>
                      {p && <span className={cls("pf-state", p.automation && "on")}>{p.automation ? "Running" : "Stopped"}</span>}
                    </>
                  );
                  return props.onPipeline ? (
                    <button key={`g${i}`} className="pf-row pf-group" style={style} onClick={() => props.onPipeline!(r.pipeline)} title="Open this pipeline">
                      {text}
                    </button>
                  ) : (
                    <span key={`g${i}`} className="pf-row pf-group" style={style}>
                      {text}
                    </span>
                  );
                }
                if (r.kind === "add")
                  return props.onAddRoute ? (
                    <button key={`a${i}`} className="pf-row pf-add" style={style} onClick={() => props.onAddRoute!(r.pipeline)} data-testid="flow-add-route">
                      + Add route
                    </button>
                  ) : null;
                const k = cls("pf-row pf-port", r.implied && "implied", draftPorts?.has(r.key) && "draft", selectedPort === r.key && "sel", quiet([r.pipeline]) && "quiet");
                const label = (
                  <>
                    <span className="pf-port-label">{r.label}</span>
                    <span aria-hidden="true">→</span>
                  </>
                );
                const tip = [r.title, r.implied ? "Matched by what a builder accepts; no route names it." : ""].filter(Boolean).join(" ");
                return props.onPort && (!r.implied || props.impliedToo) ? (
                  <button key={r.key} className={k} style={style} onClick={() => props.onPort!(r)} title={tip || undefined} aria-label={`Route ${r.label}`} aria-pressed={selectedPort === undefined ? undefined : selectedPort === r.key} data-testid={`flow-port-${r.label}`}>
                    {label}
                  </button>
                ) : (
                  <span key={r.key} className={k} style={style} title={tip || undefined}>
                    {label}
                  </span>
                );
              })}
            </div>
          );
        })}
      </div>
    </div>
  );
}
