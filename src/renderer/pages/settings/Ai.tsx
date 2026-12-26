import { useEffect, useState } from "react";
import { JOBS, jobLabel, planOf, withFallback, withFirst, type Plan, type Step } from "../../../shared/plan";
import { capsFor, Err, Field, Loading, Modal, Toggle, type ModelInfoLite, type ModelsByProvider } from "../../components";
import { call, money, useAction, useCall } from "../../lib";
import { rove } from "../../roving";
import { clearUnsaved, leaving, useUnsaved } from "../../unsaved";
import { sameConfig } from "../../draft";
import { AccountsView } from "./Providers";
import "./settings.css";

/**
 * Settings → AI: one place for the AI services and their models, in three views of the same
 * settings. Per job holds them: each job (task kind) has a chain of account/model steps, tried in
 * order. Plan is the short version of those chains, and Accounts & models is the services
 * themselves (sign-in, keys, their model lists, prices and what each model can do).
 */

export type AiView = "plan" | "jobs" | "accounts";
const VIEWS: { id: AiView; label: string }[] = [
  { id: "plan", label: "Plan" },
  { id: "jobs", label: "Per job" },
  { id: "accounts", label: "Accounts & models" },
];

export interface Routing {
  tasks: string[];
  routing: Record<string, Step[]>;
  chains: Record<string, Step[]>;
}

export function AiTab({ view, initial }: { view?: string; initial?: string }) {
  const [v, setV] = useState<AiView>(VIEWS.some((x) => x.id === view) ? (view as AiView) : initial ? "accounts" : "plan");
  return (
    <div className="stack">
      <div className="row">
        <div className="set-seg" role="radiogroup" aria-label="View" onKeyDown={(e) => rove(e, "radio")}>
          {VIEWS.map((x) => (
            <button key={x.id} role="radio" aria-checked={v === x.id} tabIndex={v === x.id ? 0 : -1} onClick={() => leaving(() => setV(x.id))} data-testid={`ai-view-${x.id}`}>
              {x.label}
            </button>
          ))}
        </div>
        <span className="dim small">
          {v === "plan" && "The short version of Per job. A change here changes the jobs' chains."}
          {v === "jobs" && "Each job tries its chain in order. A later step stands in while an earlier one is signed out, at its usage limit or over a budget."}
          {v === "accounts" && "The AI services you've connected and the models each offers. Which job uses which model is set in Per job."}
        </span>
      </div>
      {v === "plan" && <PlanView go={setV} />}
      {v === "jobs" && <JobsView />}
      {v !== "accounts" && <Describing />}
      {v === "accounts" && <AccountsView initial={initial} />}
    </div>
  );
}

/** The one AI job that runs without a pipeline asking for it: describing steps that have no description. */
export function Describing() {
  const set = useCall<{ auto: boolean }>("describe.settings", {}, ["config.changed", "app.ready"]);
  const act = useAction();
  if (!set.data) return set.error ? <Err error={set.error} /> : null;
  return (
    <section className="card" data-testid="ai-describe">
      <Toggle on={set.data.auto} disabled={act.busy} onChange={(auto) => void act.attempt(() => call("describe.set", { auto })).then(set.reload)} label="Write missing step descriptions" />
      <p className="field-help dim">
        AI writes a description for each step that has none, a few seconds after a pipeline is saved and every ten minutes. Each time costs a small AI call. Off, only <span className="mono">ns pipeline describe</span> does it.
      </p>
      <Err error={act.error} />
    </section>
  );
}

/** The job chains and every account's models, reloaded together. */
export function useAiData() {
  const models = useCall<ModelsByProvider>("models.list", {}, ["config.changed", "app.ready"]);
  const routing = useCall<Routing>("models.routing", {}, ["config.changed", "app.ready"]);
  return { models, routing, reload: () => void (routing.reload(), models.reload()) };
}

const enc = (s: Step) => `${s.provider}|${s.model ?? ""}`;
const dec = (v: string): Step => {
  const [provider, ...rest] = v.split("|");
  const model = rest.join("|");
  return { provider: provider!, ...(model ? { model } : {}) };
};

/** "Claude Code · sonnet". */
export function stepName(s: Step, models: ModelsByProvider | null) {
  return `${models?.[s.provider]?.name ?? s.provider} · ${s.model ?? "its default model"}`;
}

/** An account and model, from the models each account offers that can do this job. */
function StepSelect({ task, value, models, label, onChange, extra, selected }: { task: string; value: Step | null; models: ModelsByProvider | null; label: string; onChange(v: string): void; extra?: { value: string; label: string }[]; selected?: string }) {
  const need = capsFor(task);
  const cur = selected ?? (value ? enc(value) : "");
  const known = new Set<string>();
  const groups = Object.entries(models ?? {}).map(([pid, p]) => {
    const ms = p.models.filter((m) => (!m.hidden || (value?.provider === pid && value.model === m.id)) && (!need || m.capabilities.some((c) => need.includes(c))));
    for (const m of ms) known.add(`${pid}|${m.id}`);
    if (!p.models.length) known.add(`${pid}|`);
    return { pid, name: p.name, ms, none: !p.models.length };
  });
  return (
    <select aria-label={label} value={cur} onChange={(e) => onChange(e.target.value)}>
      {!value && !extra?.length && <option value="">Choose…</option>}
      {extra?.map((x) => (
        <option key={x.value} value={x.value}>
          {x.label}
        </option>
      ))}
      {value && selected === undefined && !known.has(cur) && <option value={cur}>{`${stepName(value, models)} (saved)`}</option>}
      {groups.map((g) => (
        <optgroup key={g.pid} label={g.name}>
          {g.none && <option value={`${g.pid}|`}>{`${g.name}: its default model`}</option>}
          {g.ms.map((m) => (
            <option key={m.id} value={`${g.pid}|${m.id}`} title={m.title}>
              {m.aliasOf ? `${g.name} · ${m.id} (newest, now ${m.aliasOf})` : `${g.name} · ${m.id}`}
            </option>
          ))}
        </optgroup>
      ))}
    </select>
  );
}

// ───────────────────────── Plan ─────────────────────────

function PlanView({ go }: { go(v: AiView): void }) {
  const { models, routing, reload } = useAiData();
  const act = useAction();
  if (routing.error && !routing.data) return <Err error={routing.error} />;
  if (!routing.data || !models.data) return <Loading />;
  const r = routing.data;
  if (!Object.keys(models.data).length)
    return (
      <section className="card">
        <p>No AI service is connected yet.</p>
        <button className="primary" onClick={() => go("accounts")}>
          Add an account…
        </button>
      </section>
    );
  const plan = planOf(r.routing, r.chains);
  const save = (sets: { task: string; chain: Step[] | null | "off" }[]) =>
    void act
      .run(async () => {
        for (const x of sets) await call("models.set-routing", x.chain === "off" ? { task: x.task, off: true } : { task: x.task, choices: x.chain ?? [] });
        return true;
      })
      .then(reload);
  const pick = (task: string, val: string) => save([{ task, chain: val === "same" ? null : val === "off" ? "off" : withFirst(task, dec(val), r.routing, r.chains) }]);
  const custom = plan.jobs.filter((j) => !j.fits);
  const primaryName = plan.primary ? (models.data[plan.primary.provider]?.name ?? plan.primary.provider) : "";
  return (
    <div className="stack">
      <section className="card ai-plan" data-testid="ai-plan">
        <p>
          Use{" "}
          <StepSelect task="default" label="Most work" value={plan.primary} models={models.data} onChange={(v) => v && pick("default", v)} /> for <b>most work</b>.
          {!plan.defaultFits && <span className="dim small"> Most work has more steps than this shows (Per job).</span>}
        </p>
        {plan.jobs
          .filter((j) => !JOBS.find((x) => x.task === j.task)?.unused || j.own || j.off)
          .map((j) => (
            <p key={j.task}>
              For <b>{jobLabel(j.task).toLowerCase()}</b>, use{" "}
              <StepSelect
                task={j.task}
                label={jobLabel(j.task)}
                value={j.own ? j.first : null}
                selected={j.off && !JOBS.find((x) => x.task === j.task)?.optIn ? "off" : j.own ? undefined : "same"}
                models={models.data}
                onChange={(v) => pick(j.task, v)}
                extra={JOBS.find((x) => x.task === j.task)?.optIn ? [{ value: "same", label: "no advisor" }] : [{ value: "same", label: "the same as most work" }, ...(j.task === "image" || j.off ? [{ value: "off", label: "nothing (off)" }] : [])]}
              />
              {j.off && j.task !== "image" && !JOBS.find((x) => x.task === j.task)?.optIn && <span className="dim small"> (turned off)</span>}
              {!j.fits && <span className="dim small"> then {j.more === 1 ? "1 more step" : `${j.more} more steps`} (Per job)</span>}.
            </p>
          ))}
        {plan.fallback ? (
          <FallbackLine plan={plan} primary={primaryName} models={models.data} onSave={(patch) => save(Object.entries(withFallback(patch, r.routing, plan)).map(([task, chain]) => ({ task, chain })))} />
        ) : (
          <p className="dim">
            When {primaryName || "it"} hits a limit, work waits until it resets. To switch to another account meanwhile, add a step to <b>Most work</b> in{" "}
            <button className="link" onClick={() => go("jobs")}>
              Per job
            </button>
            .
          </p>
        )}
      </section>
      <Err error={act.error} />
      {custom.length > 0 && (
        <p className="dim small">
          {custom.map((j) => jobLabel(j.task)).join(", ")} {custom.length === 1 ? "has" : "have"} fallbacks of {custom.length === 1 ? "its" : "their"} own: see{" "}
          <button className="link" onClick={() => go("jobs")}>
            Per job
          </button>
          .
        </p>
      )}
    </div>
  );
}

function FallbackLine({ plan, primary, models, onSave }: { plan: Plan; primary: string; models: ModelsByProvider; onSave(p: { maxDailyUsd?: number | null; switchBack?: boolean }): void }) {
  const f = plan.fallback!;
  const [cap, setCap] = useState(f.maxDailyUsd !== undefined ? String(f.maxDailyUsd) : "");
  useEffect(() => setCap(f.maxDailyUsd !== undefined ? String(f.maxDailyUsd) : ""), [f.maxDailyUsd]);
  const commit = () => {
    const n = cap.trim() === "" ? null : Number(cap);
    if (n !== null && !(n > 0)) return setCap(f.maxDailyUsd !== undefined ? String(f.maxDailyUsd) : "");
    if (n !== (f.maxDailyUsd ?? null)) onSave({ maxDailyUsd: n });
  };
  return (
    <p data-testid="ai-plan-fallback">
      When {primary} can't be used (a usage limit, a budget or sign-in), switch to <b>{stepName(f, models)}</b> while it costs under $
      <input className="ai-cap" type="number" min={0} step="0.5" aria-label="Daily cap in dollars" placeholder="no cap" value={cap} onChange={(e) => setCap(e.target.value)} onBlur={commit} onKeyDown={(e) => e.key === "Enter" && commit()} /> a
      day, then{" "}
      <select aria-label="When it's free again" value={f.switchBack === false ? "stay" : "back"} onChange={(e) => onSave({ switchBack: e.target.value === "back" })}>
        <option value="back">switch back when {primary} is free</option>
        <option value="stay">stay there</option>
      </select>
      .
    </p>
  );
}

// ───────────────────────── Per job ─────────────────────────

function JobsView() {
  const { models, routing, reload } = useAiData();
  const [editing, setEditing] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);
  if (routing.error && !routing.data) return <Err error={routing.error} />;
  if (!routing.data || !models.data) return <Loading />;
  const r = routing.data;
  const card = (task: string) => {
    const j = JOBS.find((x) => x.task === task)!;
    const saved = r.routing[task];
    const off = !!saved && saved.length === 0;
    const chain = r.chains[task] ?? [];
    if (editing === task)
      return <ChainEditor key={task} task={task} saved={saved} chain={chain} models={models.data!} onDone={() => (setEditing(null), reload())} />;
    return (
      <div key={task} className="ai-job" data-testid={`job-${task}`}>
        <div className="row">
          <b>{j.label}</b>
          <span className="mono dim small">{task}</span>
          <span className="grow" />
          {task === "decide" && (
            <button className="link small" onClick={() => setTesting(true)}>
              Try a question
            </button>
          )}
          <button className="link small" onClick={() => leaving(() => setEditing(task))}>
            Edit
          </button>
        </div>
        <span className="dim small">{j.help}</span>
        <div className="ai-chain">
          {off ? (
            <span className="ai-pill dim">Off: nothing does this</span>
          ) : task !== "default" && !saved ? (
            <span className="ai-pill ai-same">{j.optIn ? "Not set: runs have no advisor" : "Same as most work"}</span>
          ) : chain.length ? (
            <>
              {chain.map((s, i) => (
                <span key={i} className="ai-pill">
                  <span className="ai-num">{i + 1}</span>
                  <span>
                    {stepName(s, models.data)}
                    {i > 0 && (
                      <span className="ai-cond">
                        {s.maxDailyUsd !== undefined ? `under ${money(s.maxDailyUsd)} a day` : "no daily cap"} · {s.switchBack === false ? "stays" : "switch back"}
                      </span>
                    )}
                  </span>
                </span>
              ))}
              <span className="dim small">then wait</span>
            </>
          ) : (
            <span className="ai-pill dim">No account yet</span>
          )}
        </div>
      </div>
    );
  };
  const used = JOBS.filter((j) => !j.unused);
  const unused = JOBS.filter((j) => j.unused);
  return (
    <div className="stack">
      <div className="ai-jobs">{used.map((j) => card(j.task))}</div>
      <details className="set-details">
        <summary>{unused.length} more kinds of work no built-in step uses yet</summary>
        <div className="ai-jobs">{unused.map((j) => card(j.task))}</div>
      </details>
      {testing && (
        <Modal title="Try the decision maker" onClose={() => setTesting(false)}>
          <DecideTest />
        </Modal>
      )}
    </div>
  );
}

function ChainEditor({ task, saved, chain, models, onDone }: { task: string; saved: Step[] | undefined; chain: Step[]; models: ModelsByProvider; onDone(): void }) {
  // Each row keeps a key of its own, so a moved step takes its cap box with it.
  const [rows, setRows] = useState(() => chain.map((s, k) => ({ k, s })));
  const [next, setNext] = useState(chain.length);
  const v = rows.map((r) => r.s);
  const act = useAction();
  const j = JOBS.find((x) => x.task === task)!;
  const set = (i: number, s: Partial<Step> | ((x: Step) => Step)) => setRows(rows.map((r, k) => (k === i ? { ...r, s: typeof s === "function" ? s(r.s) : { ...r.s, ...s } } : r)));
  const move = (i: number, d: number) => {
    const n = [...rows];
    const [x] = n.splice(i, 1);
    n.splice(i + d, 0, x!);
    setRows(n);
  };
  const add = (s: Step) => (setRows([...rows, { k: next, s }]), setNext(next + 1));
  // Step 1 is never a stand-in: no cap or switch-back.
  const choices = () => v.map((s, i) => (i === 0 ? { provider: s.provider, ...(s.model ? { model: s.model } : {}) } : s));
  useUnsaved(`chain:${task}`, !sameConfig(v, chain), `the chain of ${j.label}`);
  const save = async (args: object) => {
    const r = await act.attempt(() => call("models.set-routing", { task, ...args }));
    if (!r.ok) return;
    clearUnsaved(`chain:${task}`);
    onDone();
  };
  return (
    <div className="ai-job ai-editing" data-testid={`job-edit-${task}`}>
      <div className="row">
        <b>{j.label}</b>
        <span className="mono dim small">{task}</span>
        <span className="dim small">{j.help}</span>
        <span className="grow" />
        <button onClick={onDone}>Cancel</button>
        <button className="primary" disabled={act.busy || !v.length} onClick={() => void save({ choices: choices() })}>
          Save
        </button>
      </div>
      {task !== "default" && !saved && <p className="dim small">{j.optIn ? "Not set: nothing does this job. Saving sets it." : "This job uses Most work's chain now. Saving gives it its own."}</p>}
      <div className="ai-steps">
        <span className="dim small">#</span>
        <span className="dim small">Account · model</span>
        <span className="dim small">Only while today's spend on it, standing in, is under</span>
        <span className="dim small">When the earlier one is free again</span>
        <span />
        {rows.map((r, i) => (
          <StepRow key={r.k} i={i} n={rows.length} s={r.s} task={task} models={models} set={(x) => set(i, x)} move={(d) => move(i, d)} remove={() => setRows(rows.filter((_, k) => k !== i))} />
        ))}
        <span className="ai-num off">·</span>
        <span className="dim small">then wait until a limit resets</span>
      </div>
      <div className="row">
        <StepSelect task={task} label="Add a step" value={null} models={models} onChange={(x) => x && add(dec(x))} extra={[{ value: "", label: v.length ? "Add a fallback…" : "Choose…" }]} />
        <span className="grow" />
        {task !== "default" && saved && (
          <button disabled={act.busy} onClick={() => void save({ choices: [] })}>
            {j.optIn ? "Remove" : "Use Most work's chain"}
          </button>
        )}
        {task !== "default" && !j.optIn && !(saved && !saved.length) && (
          <button disabled={act.busy} onClick={() => void save({ off: true })}>
            Turn off
          </button>
        )}
      </div>
      <Err error={act.error} />
    </div>
  );
}

function StepRow({ i, n, s, task, models, set, move, remove }: { i: number; n: number; s: Step; task: string; models: ModelsByProvider; set(x: Partial<Step> | ((x: Step) => Step)): void; move(d: number): void; remove(): void }) {
  const [cap, setCap] = useState(s.maxDailyUsd !== undefined ? String(s.maxDailyUsd) : "");
  return (
    <>
      <span className="ai-num">{i + 1}</span>
      <StepSelect task={task} label={`Step ${i + 1}`} value={s} models={models} onChange={(x) => x && set((old) => ({ ...dec(x), ...(old.maxDailyUsd !== undefined ? { maxDailyUsd: old.maxDailyUsd } : {}), ...(old.switchBack === false ? { switchBack: false } : {}) }))} />
      {i === 0 ? (
        <span className="dim small">used whenever it's available</span>
      ) : (
        <span className="row">
          $
          <input
            className="ai-cap"
            type="number"
            min={0}
            step="0.5"
            placeholder="no cap"
            aria-label={`Daily cap for step ${i + 1}`}
            value={cap}
            onChange={(e) => {
              setCap(e.target.value);
              const x = Number(e.target.value);
              set((old) => {
                const { maxDailyUsd: _, ...rest } = old;
                return e.target.value === "" || !(x > 0) ? rest : { ...rest, maxDailyUsd: x };
              });
            }}
          />
        </span>
      )}
      {i === 0 ? (
        <span />
      ) : (
        <label className="toggle">
          <input type="checkbox" checked={s.switchBack !== false} onChange={(e) => set((old) => (e.target.checked ? (({ switchBack: _, ...rest }) => rest)(old) : { ...old, switchBack: false }))} />
          <span>Switch back</span>
        </label>
      )}
      <span className="row" style={{ gap: 2 }}>
        <button className="ghost" disabled={i === 0} onClick={() => move(-1)} aria-label="Move up">
          ↑
        </button>
        <button className="ghost" disabled={i === n - 1} onClick={() => move(1)} aria-label="Move down">
          ↓
        </button>
        <button className="ghost" onClick={remove} aria-label="Remove">
          ✕
        </button>
      </span>
    </>
  );
}

function DecideTest() {
  const [q, setQ] = useState("Is this message a bug report?");
  const [choices, setChoices] = useState("yes\nno");
  const [context, setContext] = useState("The app crashes when I click Save.");
  const act = useAction();
  const [out, setOut] = useState<{ choice: string; confidence?: number } | null>(null);
  return (
    <div className="stack">
      <p className="dim small">Asks the Decisions job's chain one question (uses a little of your quota).</p>
      <Field label="Question">
        <input value={q} onChange={(e) => setQ(e.target.value)} />
      </Field>
      <Field label="Choices (one per line)">
        <textarea rows={3} value={choices} onChange={(e) => setChoices(e.target.value)} />
      </Field>
      <Field label="Context">
        <textarea rows={3} value={context} onChange={(e) => setContext(e.target.value)} />
      </Field>
      <div className="row">
        <button
          className="primary"
          disabled={act.busy || !q}
          onClick={() =>
            void act
              .run(() =>
                call<{ choice: string; confidence?: number }>("models.decide", {
                  question: q,
                  choices: choices
                    .split(/\r?\n/)
                    .map((x) => x.trim())
                    .filter(Boolean),
                  context: context || undefined,
                }),
              )
              .then((r) => r && setOut(r))
          }
        >
          {act.busy ? "Asking…" : "Ask"}
        </button>
        {out && (
          <span>
            Answer: <b>{out.choice}</b>
            {out.confidence !== undefined ? ` (confidence ${Math.round(out.confidence * 100)}%)` : ""}
          </span>
        )}
      </div>
      <Err error={act.error} />
    </div>
  );
}

/** The jobs whose chains use this model (for Accounts & models' Used by). */
export function usedBy(chains: Record<string, Step[]> | undefined, routing: Record<string, Step[]> | undefined, provider: string, model: ModelInfoLite) {
  const out: string[] = [];
  for (const j of JOBS) {
    if (j.task !== "default" && !routing?.[j.task]?.length) continue;
    const i = (chains?.[j.task] ?? []).findIndex((s) => s.provider === provider && s.model === model.id);
    if (i >= 0) out.push(i === 0 ? j.label : `${j.label} (step ${i + 1})`);
  }
  return out;
}

