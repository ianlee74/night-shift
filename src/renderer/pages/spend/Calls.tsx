import { useEffect, useState, type ChangeEvent } from "react";
import type { AiCallRow, RunsList } from "../../../shared/ui";
import { Empty, Err, Loading, Modal } from "../../components";
import { age, call, cls, money, ms, useAction, tokens, useCall, useNav, useNow, useProject, when } from "../../lib";
import { ProjectTag, useProjectLabel } from "../home/ProjectNote";
import { addOlder, takeNewest, type Paged } from "../newest-list";
import { usePipelineNames } from "./shared";
import "./spend.css";

/**
 * Spend → AI calls: what's running now, then recent AI calls with the provider, model, why it was
 * chosen, task, tokens, cost (and where the cost came from), time and outcome. A call made for a
 * work item can open that run's transcript.
 */

const SOURCE: Record<string, string> = { vendor: "from the vendor", price: "from the price list", "api-equivalent": "API-equivalent", unknown: "cost unknown" };

/** How many calls are loaded at a time. */
const PAGE = 200;

export function Calls() {
  const nav = useNav();
  const [f, setF] = useState({ pipeline: nav.params.pipeline ?? "", worker: "", model: "", outcome: "" });
  const project = useProject();
  const projectLabel = useProjectLabel();
  const args = { pipeline: f.pipeline || undefined, worker: f.worker || undefined, model: f.model || undefined, outcome: f.outcome || undefined, limit: PAGE, project: project.id ?? undefined };
  const r = useCall<RunsList>("runs.list", args, ["work.changed", "config.changed", "app.ready"], 30_000);
  // The newest calls reload as work goes on; the older ones "Show more" loaded stay below them.
  const key = JSON.stringify(args);
  const [list, setList] = useState<(Paged<AiCallRow> & { key: string }) | null>(null);
  useEffect(() => {
    const d = r.data;
    if (d) setList((c) => ({ key, ...takeNewest(c?.key === key ? c : null, { rows: d.calls, more: d.calls.length >= PAGE }) }));
  }, [r.data, key]);
  const older = useAction();
  const showMore = async (before: number) => {
    const x = await older.attempt(() => call<RunsList>("runs.list", { ...args, before }));
    if (x.ok) setList((c) => (c?.key === key ? { key, ...addOlder(c, before, { rows: x.value.calls, more: x.value.calls.length >= PAGE }) } : c));
  };
  const pipelineName = usePipelineNames();
  const now = useNow(5000);
  const set = (k: keyof typeof f) => (e: ChangeEvent<HTMLSelectElement>) => setF({ ...f, [k]: e.target.value });
  const [shown, setShown] = useState<AiCallRow | null>(null);
  // The choices don't depend on what's picked, so the last ones stay while a change of filter loads, or fails.
  const [options, setOptions] = useState<RunsList["options"]>({ pipelines: [], workers: [], models: [] });
  useEffect(() => {
    if (r.data) setOptions(r.data.options);
  }, [r.data]);
  // The engine narrows the calls to the project; what's running and the pipeline choices are narrowed here.
  const running = r.data?.running.filter((x) => project.has(x.pipeline));
  const calls = list?.key === key ? list : { rows: r.data?.calls ?? [], more: false };
  const waiting = r.error ? null : <Loading />;
  return (
    <div className="stack spend">
      <section className="card">
        <h2>Running now</h2>
        {!running ? (
          waiting
        ) : !running.length ? (
          <p className="dim">Nothing is running.</p>
        ) : (
          <table className="list spend-table" data-testid="running">
            <thead>
              <tr>
                <th>Work</th>
                <th>Pipeline</th>
                <th>Step</th>
                <th>Kind</th>
                <th className="num">For</th>
                <th className="num">Cost so far</th>
              </tr>
            </thead>
            <tbody>
              {running.map((x) => (
                <tr key={x.workId} className="click" onClick={() => nav.go("work", { id: String(x.workId) })}>
                  <td>
                    <button className="link" onClick={(e) => (e.stopPropagation(), nav.go("work", { id: String(x.workId) }))}>
                      #{x.workId} {x.title}
                    </button>
                  </td>
                  <td>
                    {pipelineName(x.pipeline)}
                    <ProjectTag pipeline={x.pipeline} />
                  </td>
                  <td className="mono small">{x.worker}</td>
                  <td>{x.stage}</td>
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
          <Select label="Pipeline" value={f.pipeline} onChange={set("pipeline")} options={options.pipelines.filter((p) => project.has(p))} name={pipelineName} note={projectLabel} />
          <Select label="Step" value={f.worker} onChange={set("worker")} options={options.workers} />
          <Select label="Model" value={f.model} onChange={set("model")} options={options.models} />
          <Select label="Outcome" value={f.outcome} onChange={set("outcome")} options={["ok", "error"]} />
        </div>
        <Err error={r.error} />
        {!r.data ? (
          waiting
        ) : !calls.rows.length ? (
          <Empty>No AI calls match.</Empty>
        ) : (
          <table className="list spend-table" data-testid="calls">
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
                <th />
              </tr>
            </thead>
            <tbody>
              {calls.rows.map((c) => (
                <CallRow key={c.id} c={c} onTranscript={() => setShown(c)} />
              ))}
            </tbody>
          </table>
        )}
        {r.data && calls.more && (
          <button className="ghost" disabled={older.busy} onClick={() => void showMore(calls.rows.at(-1)!.id)}>
            {older.busy ? "Loading…" : "Show more"}
          </button>
        )}
        <Err error={older.error} />
      </section>
      {shown && <Transcript c={shown} onClose={() => setShown(null)} />}
    </div>
  );
}

interface Step {
  type: string;
  text?: string;
}

/** The steps of the run one AI call belonged to: the agent's words and its tool calls. */
function Transcript({ c, onClose }: { c: AiCallRow; onClose(): void }) {
  // The recorded session can be the vendor's own id, which isn't always the file's name: load the
  // item's runs, show the one that matches, or all of them when none does.
  const t = useCall<{ session: string; steps?: Step[] }[]>("work.transcript", { id: c.work_id }, []);
  const all = (t.data ?? []).filter((x) => x.steps?.length);
  const mine = all.filter((x) => !!c.session_id && (x.session === c.session_id || x.session.startsWith(c.session_id) || c.session_id.startsWith(x.session)));
  const shown = mine.length ? mine : all;
  return (
    <Modal wide title={`Transcript: #${c.work_id} ${c.workTitle ?? ""}`} onClose={onClose}>
      <p className="mono small dim" data-testid="transcript-meta">
        {when(c.at)} · {c.providerName ?? c.provider}
        {c.model ? ` / ${c.model}` : ""} · {c.task ?? c.kind} · {tokens(total(c))} tokens · {money(c.cost_usd)} · session {c.session_id}
      </p>
      <Err error={t.error} />
      {!t.data && !t.error ? (
        <Loading />
      ) : !shown.length ? (
        <Empty>No transcript is kept for this work item. A call that isn't an agent run has none, and transcripts of finished work are removed after the days set in Settings → App.</Empty>
      ) : (
        <div className="spend-steps" data-testid="transcript-steps">
          {!mine.length && <p className="dim small">This call's own run isn't among the kept transcripts; these are all the runs of work item #{c.work_id}.</p>}
          {shown.map((x) => (
            <div key={x.session}>
              {shown.length > 1 && <h3 className="mono small dim">session {x.session}</h3>}
              <ul>
                {(x.steps ?? []).map((s, i) => (
                  <li key={i} className={s.type === "tool" ? "tool" : s.type === "result" ? "result" : s.type === "tool_result" ? "bad" : undefined}>
                    {s.type === "tool" ? "▸ " : ""}
                    {s.text}
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      )}
    </Modal>
  );
}

const total = (c: AiCallRow) => (c.input_tokens ?? 0) + (c.output_tokens ?? 0) + (c.cache_read ?? 0) + (c.cache_write ?? 0);

/** A filter dropdown; `name` gives an option's text and `note` adds a word after an option's text (a pipeline's project) without changing its value. */
function Select({ label, value, onChange, options, name = (o) => o, note }: { label: string; value: string; onChange(e: ChangeEvent<HTMLSelectElement>): void; options: string[]; name?(o: string): string; note?(o: string): string | null }) {
  return (
    <label>
      {label}
      <select value={value} onChange={onChange}>
        <option value="">All</option>
        {options.map((o) => {
          const n = note?.(o);
          return (
            <option key={o} value={o}>
              {n ? `${name(o)} (${n})` : name(o)}
            </option>
          );
        })}
      </select>
    </label>
  );
}

function CallRow({ c, onTranscript }: { c: AiCallRow; onTranscript(): void }) {
  const nav = useNav();
  const t = total(c);
  const src = c.cost_source ?? (c.cost_usd === null ? "unknown" : "vendor");
  return (
    <tr>
      <td className="dim mono small">{when(c.at)}</td>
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
        <ProjectTag pipeline={c.pipeline} />
        {c.worker && <div className="dim small mono">{c.worker}</div>}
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
      <td>
        {c.work_id && c.session_id ? (
          <button className="ghost" onClick={onTranscript} data-testid={`call-transcript-${c.id}`}>
            Transcript
          </button>
        ) : null}
      </td>
    </tr>
  );
}
