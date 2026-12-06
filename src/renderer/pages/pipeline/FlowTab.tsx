import { useContext, useId, useMemo, useState } from "react";
import type { FlowGraph } from "../../../shared/flow";
import { Err, Field, Suggestions } from "../../components";
import { call, cls, useAction, useCall, useNav } from "../../lib";
import { FlowCanvas } from "./FlowCanvas";
import { setWorkerAutomation } from "./Held";
import { every, layoutFlow } from "./model";
import { NoticeSummary, StepNotices } from "./Notices";
import { NONE_LABEL, WorkerSelect } from "./parts";
import { ROLE_DOES, ROLE_LABEL, type Channel, type Connector, type Pipeline, type Role, type Route, type Worker } from "./types";

/**
 * A pipeline's Flow tab: the pipeline drawn as Triage → Builders → Outlets → Monitors, and edited
 * there. Routes are added and changed from the triage card (triage is the only place a condition
 * lives: the route's kind and its description); a card opens its step with the worker's essentials,
 * its Automatic/Manual switch and its notices. Route and notice edits are a draft until Apply.
 */

type Sel = { kind: "card"; key: string } | { kind: "route"; index: number } | { kind: "new" } | null;

export function FlowTab({ p, saved, set, ws, cs, graph, dirty }: { p: Pipeline; saved: Pipeline; set(patch: Partial<Pipeline>): void; ws: Worker[]; cs: Connector[]; graph: FlowGraph | null; dirty: boolean }) {
  const nav = useNav();
  const channels = useCall<Channel[]>("notifications.channels", {}, ["config.changed", "app.ready"]);
  const [sel, setSel] = useState<Sel>(null);
  const layout = useMemo(() => layoutFlow([p], ws, cs, { edit: true }), [p, ws, cs]);
  const draftPorts = useMemo(() => {
    const was = new Set(saved.routes.map((r) => JSON.stringify(r)));
    return new Set(p.routes.flatMap((r, i) => (was.has(JSON.stringify(r)) ? [] : [`${p.id}#${i}`])));
  }, [p, saved]);
  const notices = useMemo(() => {
    const n: Record<string, number> = {};
    for (const r of p.notify) if (r.worker) n[r.worker] = (n[r.worker] ?? 0) + 1;
    return n;
  }, [p.notify]);

  const card = sel?.kind === "card" ? layout.cards.find((c) => c.key === sel.key) : undefined;
  const route = sel?.kind === "route" ? p.routes[sel.index] : undefined;
  const setRoute = (i: number, patch: Partial<Route>) => set({ routes: p.routes.map((r, j) => (j === i ? { ...r, ...patch } : r)) });
  const settings = (tab: string, id?: string) => nav.go("settings", { tab, id });

  return (
    <div data-testid="flow-editor">
      <div className="pf-legend">
        <span className="key">
          <span className="swatch" />
          named by a route
        </span>
        <span className="key">
          <span className="swatch implied" />
          matched by what the worker accepts
        </span>
        <span className="key">
          <span className="swatch draft" />
          draft, not applied
        </span>
        <span className="grow" />
        <span className="dim">Click a card to open the step and its notices, a route to edit it, or + Add route.</span>
      </div>
      <FlowCanvas
        layout={layout}
        counts={graph?.byPipeline[p.id]}
        notices={notices}
        selectedCard={sel?.kind === "card" ? sel.key : null}
        selectedPort={sel?.kind === "route" ? `${p.id}#${sel.index}` : null}
        draftPorts={draftPorts}
        cardHint="Open this step"
        onCard={(c) => setSel({ kind: "card", key: c.key })}
        onPort={(port) => setSel({ kind: "route", index: port.route })}
        onAddRoute={() => setSel({ kind: "new" })}
      />
      {!p.routes.length && (
        <p className="pl-note" style={{ marginTop: 6 }}>
          This pipeline names no routes, so triage may pick any kind an enabled builder accepts (the dashed ones). Add a route to decide where each kind goes.
        </p>
      )}
      <div className="pf-panels">
        {sel?.kind === "new" ? (
          <RouteForm key="new" p={p} ws={ws} onCancel={() => setSel(null)} onAdd={(r) => (set({ routes: [...p.routes, r] }), setSel({ kind: "route", index: p.routes.length }))} />
        ) : route && sel?.kind === "route" ? (
          <RouteForm
            key={`edit-${sel.index}`}
            p={p}
            ws={ws}
            route={route}
            index={sel.index}
            onChange={(patch) => setRoute(sel.index, patch)}
            onCancel={() => setSel(null)}
            onRemove={() => (set({ routes: p.routes.filter((_, j) => j !== sel.index) }), setSel(null))}
          />
        ) : card ? (
          <StepPanel
            key={card.key}
            p={p}
            set={set}
            role={card.role}
            id={card.id}
            worker={ws.find((w) => w.id === card.id && w.role === card.role)}
            ws={ws}
            cs={cs}
            channels={channels.data}
            dirty={dirty}
            setRoute={setRoute}
            onEditRoute={(i) => setSel({ kind: "route", index: i })}
            onAddRoute={() => setSel({ kind: "new" })}
            onSettings={settings}
          />
        ) : (
          <section className="card pf-panel dim" data-testid="flow-hint">
            Nothing is selected. Click a card for the step's worker, its Automatic/Manual switch and its notices. Click a route on the triage card to change where that kind of work goes, or “+ Add route” to add a kind.
          </section>
        )}
        <NoticeSummary p={p} workers={ws} channels={channels.data ?? []} />
      </div>
    </div>
  );
}

// ───────────────────────── a route ─────────────────────────

function RouteForm({ p, ws, route, index, onChange, onAdd, onCancel, onRemove }: { p: Pipeline; ws: Worker[]; route?: Route; index?: number; onChange?(patch: Partial<Route>): void; onAdd?(r: Route): void; onCancel(): void; onRemove?(): void }) {
  const [fresh, setFresh] = useState<Route>({ type: "" });
  const isNew = !route;
  const r = route ?? fresh;
  const upd = (patch: Partial<Route>) => (isNew ? setFresh({ ...fresh, ...patch }) : onChange!(patch));
  const tri = ws.find((w) => w.id === p.triage);
  const listId = useId();
  const known = useContext(Suggestions).kind ?? [];
  const kinds = [...new Set([...known.map((k) => (typeof k === "string" ? k : k.value)), ...ws.filter((w) => w.role === "builder").flatMap((w) => w.accepts.map((a) => a.type))])].sort();
  const type = r.type.trim();
  const clash = p.routes.findIndex((x, j) => j !== index && x.type === type && (x.target ?? "") === (r.target ?? ""));
  return (
    <section className="card pf-panel sel" data-testid="route-form">
      <div className="row" style={{ alignItems: "baseline", marginBottom: 10 }}>
        <h2 style={{ margin: 0 }}>{isNew ? `New route from ${tri?.name ?? p.triage}` : `${tri?.name ?? p.triage} › ${r.type || "…"}`}</h2>
        <span className="dim small">Nothing changes until you apply the draft.</span>
      </div>
      <div className="pf-fields">
        <Field label="When the work is (kind)" help="The name triage gives this kind of work, e.g. bug or question.">
          <input value={r.type} list={listId} onChange={(e) => upd({ type: e.target.value })} data-testid="route-kind" />
        </Field>
        <Field label="Send it to (builder)">
          <WorkerSelect value={r.builder} onChange={(v) => upd({ builder: v })} ws={ws} role="builder" none={NONE_LABEL.builder} project={p.project} />
        </Field>
        <Field label="Then deliver with (outlet)">
          <WorkerSelect value={r.outlet} onChange={(v) => upd({ outlet: v })} ws={ws} role="outlet" none={NONE_LABEL.outlet} project={p.project} />
        </Field>
        <Field label="Then follow up with (monitor)">
          <WorkerSelect value={r.monitor} onChange={(v) => upd({ monitor: v })} ws={ws} role="monitor" none={NONE_LABEL.monitor} project={p.project} />
        </Field>
        <label className="field wide">
          <span className="field-label">How triage recognises it</span>
          <input value={r.description ?? ""} placeholder="e.g. The customer reports something that used to work and now doesn't." onChange={(e) => upd({ description: e.target.value || undefined })} data-testid="route-description" />
          <span className="field-help dim">Triage reads this when it chooses a kind. This and the kind's name are the only conditions; builders, outlets and monitors have none.</span>
        </label>
      </div>
      <datalist id={listId}>
        {kinds.map((k) => (
          <option key={k} value={k} />
        ))}
      </datalist>
      <details className="advanced" open={!!r.target}>
        <summary>Only for one place (advanced)</summary>
        <Field label="Target" help="Narrows the route to work triage marked for this place, e.g. one repo's connector id. Leave empty for any.">
          <input value={r.target ?? ""} onChange={(e) => upd({ target: e.target.value || undefined })} />
        </Field>
      </details>
      {clash >= 0 && type && <p className="warn-text small">Another route already takes “{type}”. The first match wins, so {clash < (index ?? Infinity) ? "this one would never be used" : "the other one would never be used"}.</p>}
      <div className="row">
        {isNew ? (
          <button className="primary" disabled={!type} onClick={() => onAdd!({ ...fresh, type })} data-testid="route-add">
            Add to draft
          </button>
        ) : (
          <button className="primary" disabled={!type} onClick={onCancel}>
            Done
          </button>
        )}
        {isNew && <button onClick={onCancel}>Cancel</button>}
        <span className="grow" />
        {!isNew && (
          <button className="danger" onClick={onRemove} data-testid="route-remove">
            Remove route
          </button>
        )}
      </div>
    </section>
  );
}

// ───────────────────────── a step (one worker) ─────────────────────────

function StepPanel(props: {
  p: Pipeline;
  set(patch: Partial<Pipeline>): void;
  role: Role;
  id: string;
  worker: Worker | undefined;
  ws: Worker[];
  cs: Connector[];
  channels: Channel[] | null;
  dirty: boolean;
  setRoute(i: number, patch: Partial<Route>): void;
  onEditRoute(i: number): void;
  onAddRoute(): void;
  onSettings(tab: string, id?: string): void;
}) {
  const { p, role, id, worker: w, ws, cs, dirty } = props;
  const act = useAction();
  const cname = (cid: string) => cs.find((c) => c.id === cid)?.name ?? cid;
  const wname = (wid?: string) => (wid ? (ws.find((x) => x.id === wid)?.name ?? wid) : "any");
  const routes = p.routes.map((r, i) => ({ r, i }));
  // The routes this step takes part in: named on the route, or matched by what the worker accepts.
  const mine = role === "triage" ? routes : routes.filter(({ r }) => r[role] === id || (!r[role] && role === "builder" && !!w?.accepts.some((a) => a.type === r.type && (!a.target || !r.target || a.target === r.target))));
  const leave = "Apply or discard the draft first: leaving this page drops it.";

  return (
    <section className="card pf-panel sel" data-testid="step-panel">
      <div className="row" style={{ alignItems: "baseline", marginBottom: 10 }}>
        <h2 style={{ margin: 0 }}>{w?.name ?? id}</h2>
        <span className="dim small">
          {ROLE_LABEL[role]} · {ROLE_DOES[role]}
        </span>
      </div>
      {!w ? (
        <p className="bad">There is no {role} worker “{id}”. Pick another worker on the routes below{role === "triage" ? " (Steps › Understand)" : ""}, or add it in Settings › Workers.</p>
      ) : (
        <>
          <dl className="pf-facts">
            <dt>Module</dt>
            <dd className="mono">{w.module}</dd>
            {role === "triage" && (
              <>
                <dt>Watches</dt>
                <dd>{p.intake.length ? p.intake.map((i) => `${cname(i.connector)} every ${every(i.intervalSec)}`).join(", ") : <span className="dim">nothing yet (Steps › Watch)</span>}</dd>
              </>
            )}
            <dt>May use</dt>
            <dd>{w.grants.length ? w.grants.map((g) => `${cname(g.connector)} (${g.access === "write" ? "read and write" : "read only"})`).join(", ") : <span className="dim">no connectors</span>}</dd>
            {role !== "triage" && (
              <>
                <dt>{role === "builder" ? "Takes" : "Handles"}</dt>
                <dd>{w.accepts.length ? w.accepts.map((a) => (a.target ? `${a.type} · ${a.target}` : a.type)).join(", ") : <span className="dim">nothing listed</span>}</dd>
              </>
            )}
            <dt>At once</dt>
            <dd>
              {w.cap} item{w.cap > 1 ? "s" : ""}
              {role === "monitor" ? ` · checks each every ${every(w.intervalSec)}` : ""}
            </dd>
          </dl>
          <div className="row" style={{ margin: "6px 0 2px" }}>
            <button className="link" disabled={dirty} title={dirty ? leave : undefined} onClick={() => props.onSettings("workers", w.id)} data-testid="step-settings">
              Open {w.name}'s full settings
            </button>
            {dirty && <span className="dim small">{leave}</span>}
          </div>

          <h3>Starting work</h3>
          {!w.enabled ? (
            <div className="row">
              <span className="warn-text">{w.name} is turned off, so work that reaches it stops there.</span>
              <button disabled={act.busy} onClick={() => void act.run(() => call("worker.enable", { id: w.id }))}>
                Turn {w.name} on
              </button>
            </div>
          ) : (
            <div className="row" role="radiogroup" aria-label={`How ${w.name} starts work`}>
              <label className="toggle">
                <input type="radio" name={`auto-${w.id}`} checked={w.automation} disabled={act.busy} onChange={() => void act.run(() => setWorkerAutomation(w.id, true))} data-testid="step-automatic" />
                <span>Automatic: starts on its own</span>
              </label>
              <label className="toggle">
                <input type="radio" name={`auto-${w.id}`} checked={!w.automation} disabled={act.busy} onChange={() => void act.run(() => setWorkerAutomation(w.id, false))} data-testid="step-manual" />
                <span>Manual: holds every item until you start it (for testing)</span>
              </label>
            </div>
          )}
          <p className="pl-note">This switch takes effect at once, in every pipeline that uses {w.name}; it isn't part of the draft.</p>
          <Err error={act.error} />
        </>
      )}

      <h3>{role === "triage" ? "Routes it chooses between" : "Routes that use it"}</h3>
      {mine.length ? (
        <div className="pf-routes">
          {mine.map(({ r, i }) => (
            <div key={i} className="pf-route-line">
              <span className="kind">{r.target ? `${r.type} · ${r.target}` : r.type}</span>
              {role === "triage" ? (
                <>
                  <span className="dim">
                    → {wname(r.builder)} → {wname(r.outlet)} → {wname(r.monitor)}
                  </span>
                  <span className="grow" />
                  <button className="ghost" onClick={() => props.onEditRoute(i)}>
                    Edit
                  </button>
                </>
              ) : (
                <>
                  <span className="dim small">{role}</span>
                  <WorkerSelect value={r[role]} onChange={(v) => props.setRoute(i, { [role]: v })} ws={ws} role={role} none={NONE_LABEL[role]} project={p.project} label={`${ROLE_LABEL[role]} for ${r.type}`} />
                  {!r[role] && <span className="dim small">matched by what it accepts</span>}
                </>
              )}
            </div>
          ))}
        </div>
      ) : (
        <p className="dim small" style={{ margin: 0 }}>
          {role === "triage" ? "No routes yet." : p.routes.length ? "No route names it. Pick it on a route from the triage card." : "The pipeline has no routes; it is used because it accepts the kind of work."}
        </p>
      )}
      {role === "triage" && (
        <div className={cls("row")} style={{ marginTop: 8 }}>
          <button onClick={props.onAddRoute}>+ Add route</button>
        </div>
      )}

      {w && <StepNotices p={p} set={props.set} worker={w} channels={props.channels} onAddChannel={dirty ? undefined : () => props.onSettings("connectors")} />}
    </section>
  );
}
