import { useEffect, useState } from "react";
import { Err, Field, Loading, Toggle } from "../../components";
import { call, useAction, useCall, useProject } from "../../lib";
import { freeId } from "./shared";
import "./settings.css";

/**
 * Budgets: optional spending limits. A budget covers the app, one project (all its pipelines), one
 * pipeline or one provider for a day, week or month; at its limit new AI work there waits. The
 * per-item ceiling stops one work item and asks you. With a project chosen in the switcher, its
 * budgets and its pipelines' come first.
 */

interface Budget {
  id: string;
  scope: "app" | "project" | "pipeline" | "provider";
  target?: string;
  period: "day" | "week" | "month";
  limitUsd: number;
  warnAt: number;
  includeEquivalent: boolean;
  enabled: boolean;
}
interface BudgetRow extends Budget {
  spent: number;
  unknownCalls: number;
  resetsAt: number;
  state: "ok" | "warn" | "over" | "off";
  text: string;
}
interface List {
  budgets: BudgetRow[];
  item: { usd: number | null; includeEquivalent: boolean };
}
type Named = { id: string; name: string; project?: string };

const strip = ({ id, scope, target, period, limitUsd, warnAt, includeEquivalent, enabled }: Budget): Budget => ({ id, scope, ...(scope === "app" ? {} : { target }), period, limitUsd, warnAt, includeEquivalent, enabled });

export function BudgetsTab() {
  const list = useCall<List>("budgets.list", {}, ["config.changed", "app.ready", "work.changed"]);
  const pipelines = useCall<Named[]>("pipeline.list", {}, ["config.changed", "app.ready"]);
  const providers = useCall<Named[]>("provider.list", {}, ["config.changed", "app.ready"]);
  const [draft, setDraft] = useState<Budget[] | null>(null);
  const [item, setItem] = useState<string | null>(null);
  const [itemEq, setItemEq] = useState(false);
  const save = useAction();
  const project = useProject();
  useEffect(() => {
    if (list.data && draft === null) {
      setDraft(list.data.budgets.map(strip));
      setItem(list.data.item.usd == null ? "" : String(list.data.item.usd));
      setItemEq(list.data.item.includeEquivalent);
    }
  }, [list.data, draft]);

  if (list.error) return <Err error={list.error} />;
  if (!list.data || !draft || item === null) return <Loading />;
  const ps = pipelines.data ?? [];
  const pv = providers.data ?? [];
  const live = new Map(list.data.budgets.map((b) => [b.id, b]));
  const saved = { b: list.data.budgets.map(strip), i: list.data.item.usd == null ? "" : String(list.data.item.usd), e: list.data.item.includeEquivalent };
  const dirty = JSON.stringify(draft) !== JSON.stringify(saved.b) || item !== saved.i || itemEq !== saved.e;
  const upd = (i: number, patch: Partial<Budget>) => setDraft(draft.map((b, j) => (j === i ? { ...b, ...patch } : b)));
  const itemOk = item === "" || Number(item.replace(/^\$/, "")) > 0;
  const pj = project.projects;
  const targets = (scope: Budget["scope"]): Named[] => (scope === "project" ? pj : scope === "pipeline" ? ps : scope === "provider" ? pv : []);
  // With a project chosen: its own budgets and its pipelines' first, the rest after.
  const mine = (b: Budget) => (b.scope === "project" ? b.target === project.id : b.scope === "pipeline" && ps.find((p) => p.id === b.target)?.project === project.id);
  const rows = draft.map((b, i) => ({ b, i }));
  const first = project.id ? rows.filter(({ b }) => mine(b)) : rows;
  const rest = project.id ? rows.filter(({ b }) => !mine(b)) : [];
  // A budget added while a project is chosen starts as that project's.
  const add = () =>
    setDraft([...draft, { id: freeId("budget", draft.map((b) => b.id)), scope: project.id ? "project" : "app", ...(project.id ? { target: project.id } : {}), period: "month", limitUsd: 50, warnAt: 0.8, includeEquivalent: false, enabled: true }]);

  const card = ({ b, i }: { b: Budget; i: number }) => {
    const s = live.get(b.id);
    const pct = s ? Math.min(100, (s.spent / b.limitUsd) * 100) : 0;
    const list = targets(b.scope);
    return (
      <div key={b.id} className="card inner stack" data-testid={`budget-${b.id}`}>
        <div className="row">
          <select value={b.scope} onChange={(e) => upd(i, { scope: e.target.value as Budget["scope"], target: e.target.value === "project" ? (project.id ?? pj[0]?.id) : targets(e.target.value as Budget["scope"])[0]?.id })} aria-label="Scope" data-testid="budget-scope">
            <option value="app">Whole app</option>
            {(pj.length > 0 || b.scope === "project") && <option value="project">A project</option>}
            <option value="pipeline">Pipeline</option>
            <option value="provider">Provider</option>
          </select>
          {b.scope !== "app" && (
            <select value={b.target ?? ""} onChange={(e) => upd(i, { target: e.target.value })} aria-label="Which" data-testid="budget-target">
              {b.target && !list.some((x) => x.id === b.target) && <option value={b.target}>{b.target}</option>}
              {list.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.name}
                </option>
              ))}
            </select>
          )}
          <select value={b.period} onChange={(e) => upd(i, { period: e.target.value as Budget["period"] })} aria-label="Period">
            <option value="day">per day</option>
            <option value="week">per week</option>
            <option value="month">per month</option>
          </select>
          <label>
            $
            <input type="number" className="mono" min="0.01" step="any" style={{ width: 90 }} value={b.limitUsd} onChange={(e) => upd(i, { limitUsd: Number(e.target.value) })} aria-label="Limit in dollars" />
          </label>
          <label>
            warn at
            <input type="number" className="mono" min="5" max="100" style={{ width: 60 }} value={Math.round(b.warnAt * 100)} onChange={(e) => upd(i, { warnAt: Math.min(1, Math.max(0.05, Number(e.target.value) / 100)) })} aria-label="Warn at percent" />%
          </label>
          <Toggle on={b.includeEquivalent} onChange={(v) => upd(i, { includeEquivalent: v })} label="Count API-equivalent" />
          <Toggle on={b.enabled} onChange={(v) => upd(i, { enabled: v })} label="On" />
          <button className="link" onClick={() => setDraft(draft.filter((_, j) => j !== i))}>
            Remove
          </button>
        </div>
        {s && (
          <div className="stack">
            <div className="meter" role="progressbar" aria-valuenow={Math.round(pct)} aria-valuemin={0} aria-valuemax={100}>
              <div className={`fill ${s.state}`} style={{ width: `${pct}%` }} />
            </div>
            <span className="dim small mono">
              {s.text}; resets {new Date(s.resetsAt).toLocaleString()}
              {s.unknownCalls ? `; ${s.unknownCalls} call${s.unknownCalls === 1 ? "" : "s"} with unknown cost` : ""}
            </span>
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="stack">
      <section className="card">
        <h2>Budgets</h2>
        <p className="dim">All optional. At a budget's limit, new AI work in its scope waits until the period resets or you raise it; a call already running finishes.</p>
        <details className="set-details">
          <summary>Details: what counts toward a budget</summary>
          <p className="dim small">
            Only billed cost counts (reported by the vendor, or priced from tokens). A subscription's API-equivalent cost counts only when you tick it. Calls with no known cost are counted and shown, never guessed. Weeks start on Monday.
          </p>
        </details>
        {project.id && (
          <>
            <h3 className="cap set-group" data-testid="budgets-project">
              {project.name}
            </h3>
            {!first.length && <p className="dim small">No budget for {project.name} or its pipelines yet.</p>}
          </>
        )}
        {first.map(card)}
        {rest.length > 0 && (
          <>
            <h3 className="cap set-group" data-testid="budgets-other">
              Other budgets
            </h3>
            {rest.map(card)}
          </>
        )}
        <div className="row">
          <button onClick={add} data-testid="budget-add">
            Add a budget
          </button>
          {project.name && <span className="dim small">It starts as a budget for {project.name}; change its scope for another.</span>}
        </div>
      </section>
      <section className="card">
        <h2>Per work item</h2>
        <Field label="Cost ceiling for one item (dollars)" help="When one item's cost reaches it, the item stops and asks you whether to continue, raise it or stop. A pipeline can set its own. Empty for none.">
          <input className="mono" value={item} onChange={(e) => setItem(e.target.value)} placeholder="none" style={{ width: 120 }} />
        </Field>
        <Toggle on={itemEq} onChange={setItemEq} label="Count API-equivalent cost toward it" />
      </section>
      <div className="row">
        <button
          className="primary"
          disabled={!dirty || save.busy || !itemOk || draft.some((b) => !(b.limitUsd > 0) || (b.scope !== "app" && !b.target))}
          onClick={() =>
            void save
              .run(() => call("budgets.set", { budgets: draft.map(strip), itemUsd: item === "" ? null : Number(item.replace(/^\$/, "")), itemIncludesEquivalent: itemEq }), "Saved.")
              .then((r) => r && list.reload().then(() => setDraft(null)))
          }
        >
          Save
        </button>
        <Err error={save.error} />
        {save.done && !dirty && <p className="ok-text small">{save.done}</p>}
      </div>
    </div>
  );
}
