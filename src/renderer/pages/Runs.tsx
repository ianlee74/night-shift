import { useState, type ChangeEvent } from "react";
import type { AiCallRow, RunsList } from "../../shared/ui";
import { Empty, Err, Loading } from "../components";
import { age, cls, money, ms, tokens, useCall, useNav, useNow, when } from "../lib";

/**
 * Runs: what's running now, then recent AI calls with the provider, model, why it was chosen,
 * task, tokens, cost (and where the cost came from), time and outcome.
 */

const SOURCE: Record<string, string> = { vendor: "from the vendor", price: "from the price list", "api-equivalent": "API-equivalent", unknown: "cost unknown" };

export function Runs() {
  const nav = useNav();
  const [f, setF] = useState({ pipeline: nav.params.pipeline ?? "", worker: "", model: "", outcome: "" });
  const [limit, setLimit] = useState(200);
  const args = { pipeline: f.pipeline || undefined, worker: f.worker || undefined, model: f.model || undefined, outcome: f.outcome || undefined, limit };
  const r = useCall<RunsList>("runs.list", args, ["work.changed", "config.changed", "app.ready"], 30_000);
  const now = useNow(5000);
  const set = (k: keyof typeof f) => (e: ChangeEvent<HTMLSelectElement>) => setF({ ...f, [k]: e.target.value });
  if (r.error && !r.data) return <Err error={r.error} />;
  if (!r.data) return <Loading />;
  const d = r.data;
  return (
    <div className="stack">
      <section className="card">
        <h2>Running now</h2>
        {!d.running.length ? (
          <p className="dim">Nothing is running.</p>
        ) : (
          <table className="list" data-testid="running">
            <thead>
              <tr>
                <th>Work</th>
                <th>Pipeline</th>
                <th>Step</th>
                <th>Worker</th>
                <th className="num">For</th>
                <th className="num">Cost so far</th>
              </tr>
            </thead>
            <tbody>
              {d.running.map((x) => (
                <tr key={x.workId} className="click" onClick={() => nav.go("work", { id: String(x.workId) })}>
                  <td>
                    #{x.workId} {x.title}
                  </td>
                  <td>{x.pipeline}</td>
                  <td>{x.stage}</td>
                  <td>{x.worker}</td>
                  <td className="num">{age(now - x.startedAt)}</td>
                  <td className="num">
                    {money(x.costSoFar)} <span className="dim small">({x.calls} calls)</span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <section className="card">
        <div className="filters">
          <h2 style={{ margin: 0 }}>Recent calls</h2>
          <span className="grow" />
          <Select label="Pipeline" value={f.pipeline} onChange={set("pipeline")} options={d.options.pipelines} />
          <Select label="Worker" value={f.worker} onChange={set("worker")} options={d.options.workers} />
          <Select label="Model" value={f.model} onChange={set("model")} options={d.options.models} />
          <Select label="Outcome" value={f.outcome} onChange={set("outcome")} options={["ok", "error"]} />
        </div>
        <Err error={r.error} />
        {!d.calls.length ? (
          <Empty>No AI calls match.</Empty>
        ) : (
          <table className="list" data-testid="calls">
            <thead>
              <tr>
                <th>When</th>
                <th>Provider and model</th>
                <th>Why this model</th>
                <th>Task</th>
                <th>Work</th>
                <th className="num">Tokens</th>
                <th className="num">Cost</th>
                <th className="num">Time</th>
                <th>Result</th>
              </tr>
            </thead>
            <tbody>
              {d.calls.map((c) => (
                <CallRow key={c.id} c={c} />
              ))}
            </tbody>
          </table>
        )}
        {d.calls.length >= limit && (
          <button className="ghost" onClick={() => setLimit(limit + 200)}>
            Show more
          </button>
        )}
      </section>
    </div>
  );
}

function Select({ label, value, onChange, options }: { label: string; value: string; onChange(e: ChangeEvent<HTMLSelectElement>): void; options: string[] }) {
  return (
    <label>
      {label}
      <select value={value} onChange={onChange}>
        <option value="">All</option>
        {options.map((o) => (
          <option key={o}>{o}</option>
        ))}
      </select>
    </label>
  );
}

function CallRow({ c }: { c: AiCallRow }) {
  const nav = useNav();
  const t = (c.input_tokens ?? 0) + (c.output_tokens ?? 0) + (c.cache_read ?? 0) + (c.cache_write ?? 0);
  const src = c.cost_source ?? (c.cost_usd === null ? "unknown" : "vendor");
  return (
    <tr>
      <td className="dim">{when(c.at)}</td>
      <td>
        {c.providerName ?? c.provider}
        {c.model && <div className="mono small">{c.model}</div>}
      </td>
      <td className="small">{c.reason}</td>
      <td>{c.task ?? c.kind}</td>
      <td>
        {c.work_id ? (
          <button className="link" onClick={() => nav.go("work", { id: String(c.work_id) })}>
            #{c.work_id} {c.workTitle ?? ""}
          </button>
        ) : (
          <span className="dim">—</span>
        )}
        {c.worker && <div className="dim small">{c.worker}</div>}
      </td>
      <td className="num" title={`in ${c.input_tokens ?? 0} · out ${c.output_tokens ?? 0} · cache read ${c.cache_read ?? 0} · cache write ${c.cache_write ?? 0}`}>
        {tokens(t)}
        {c.images ? <div className="dim small">{c.images} images</div> : null}
      </td>
      <td className="num">
        {money(c.cost_usd)}
        <div className={cls("small", src === "unknown" ? "warn" : "dim")}>{SOURCE[src] ?? src}</div>
      </td>
      <td className="num">{ms(c.duration_ms)}</td>
      <td>{c.ok ? <span className="badge ok">ok</span> : <span className="badge red" title={c.error ?? ""}>error</span>}{!c.ok && c.error && <div className="bad small">{c.error}</div>}</td>
    </tr>
  );
}
