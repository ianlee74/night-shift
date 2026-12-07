import { useEffect, useState } from "react";
import { Empty, Err, Field, Loading, Modal, ModelChoices, ModelPick, SchemaForm, Toggle, type ModelsByProvider } from "../../components";
import { call, cls, LIVE, useAction, useCall } from "../../lib";
import { ProviderIcon } from "./ProviderIcon";
import { freeId, Secrets, Split, useModules, type ModuleType } from "./shared";
import "./settings.css";
import "./wizard/wizard.css";

/**
 * Providers: the AI providers, a gallery of types to add (in place of the list, like Connectors), their status (checked when you press it, since it can use quota),
 * a test question, clearing a usage-limit pause, settings and secrets.
 */

interface Provider {
  id: string;
  name: string;
  type: string;
  config: unknown;
  isDefault: boolean;
  failover?: Failover[];
}
interface Failover {
  to: string;
  model?: string;
  tasks: string[];
  maxDailyUsd?: number;
  switchBack: boolean;
}
/** Task kinds an entry can be limited to (Settings → Models uses the same names). */
const TASKS = ["understand", "build", "quick", "deliver", "monitor", "summarize", "decide", "image"];
interface Status {
  ok: boolean;
  detail?: string;
  pausedUntil?: string;
}
interface Problem {
  key: string;
  text: string;
}

export function ProvidersTab({ initial }: { initial?: string }) {
  const list = useCall<Provider[]>("provider.list", {}, ["config.changed", "app.ready"]);
  const problems = useCall<Problem[]>("engine.attention", {}, [...LIVE, "provider.signed-out"]);
  const mods = useModules();
  const [sel, setSel] = useState<string | null>(initial ?? null);
  const [draft, setDraft] = useState<Provider | null>(null);
  const [adding, setAdding] = useState(false);
  if (list.error) return <Err error={list.error} />;
  if (!list.data) return <Loading />;
  const types = (mods.data?.types ?? []).filter((t) => t.kind === "provider");
  const current = draft ?? list.data.find((p) => p.id === sel) ?? null;
  const problemOf = (id: string) => (problems.data ?? []).find((p) => p.key === `provider:${id}` || p.key === `limit:${id}`)?.text;

  if (adding) {
    return (
      <section className="card conn-gallery" data-testid="provider-gallery">
        <div className="conn-gallery-head">
          <nav className="wiz-crumbs small dim" aria-label="Where you are">
            <button className="link" onClick={() => setAdding(false)}>
              AI Providers
            </button>
            <span aria-hidden="true"> › </span>
            <span>Add</span>
          </nav>
          <h2>Which AI service should pipelines use?</h2>
          <p className="dim">Pick one to set it up. You can add several and choose which one each kind of work uses, or fall back to another when one hits a limit.</p>
        </div>
        <Err error={mods.error} />
        {!mods.data && !mods.error && <p className="dim">Loading…</p>}
        <div className="gallery">
          {types.map((t) => (
            <button
              key={t.name}
              className="tile"
              data-testid={`provider-gallery-${t.name}`}
              onClick={() => {
                setDraft({ id: freeId(t.name, list.data!.map((p) => p.id)), name: t.title, type: t.name, config: {}, isDefault: !list.data!.length });
                setAdding(false);
              }}
            >
              <span className="tile-head">
                <span className="connector-badge">
                  <ProviderIcon type={t.name} size={20} />
                </span>
                <b>{t.title}</b>
              </span>
              <span className="dim small">{t.description ?? t.name}</span>
              <span className="tile-foot small">
                <span className="grow" />
                <span className="tile-go">Set up</span>
              </span>
            </button>
          ))}
        </div>
      </section>
    );
  }

  return (
    <Split
      list={
        <>
          <button className="primary" onClick={() => setAdding(true)} data-testid="provider-add">
            Add provider…
          </button>
          <ul className="pick-list">
            {draft && (
              <li>
                <button className="pick pick-icon on">
                  <span className="connector-badge">
                    <ProviderIcon type={draft.type} />
                  </span>
                  <span className="pick-text">
                    <b>{draft.name || "New provider"}</b>
                    <span className="dim small">{draft.type} · not saved</span>
                  </span>
                </button>
              </li>
            )}
            {list.data.map((p) => (
              <li key={p.id}>
                <button className={cls("pick", "pick-icon", p.id === current?.id && !draft && "on")} onClick={() => (setDraft(null), setSel(p.id))} data-testid={`provider-${p.id}`}>
                  <span className="connector-badge">
                    <ProviderIcon type={p.type} />
                  </span>
                  <span className="pick-text">
                    <b>{p.name}</b>
                    <span className="dim small">
                      {p.type}
                      {p.isDefault ? " · default" : ""}
                    </span>
                  </span>
                  {problemOf(p.id) && <span className="badge red">problem</span>}
                </button>
              </li>
            ))}
          </ul>
        </>
      }
    >
      {current ? (
        <ProviderEditor
          key={draft ? `new:${draft.id}` : current.id}
          p={current}
          isNew={!!draft}
          others={list.data.filter((x) => x.id !== current.id)}
          problem={problemOf(current.id)}
          type={types.find((t) => t.name === current.type)}
          onSaved={(id) => {
            setDraft(null);
            setSel(id);
            void list.reload();
          }}
          onRemoved={() => {
            setSel(null);
            void list.reload();
          }}
          onCancel={() => setDraft(null)}
        />
      ) : (
        <Empty>Choose a provider, or add one. Providers are the AI services pipeline steps use (a subscription CLI or an API).</Empty>
      )}
    </Split>
  );
}

function ProviderEditor({ p, isNew, others, type, problem, onSaved, onRemoved, onCancel }: { p: Provider; isNew: boolean; others: Provider[]; type?: ModuleType; problem?: string; onSaved(id: string): void; onRemoved(): void; onCancel(): void }) {
  const [v, setV] = useState(p);
  const act = useAction();
  const check = useAction();
  const [status, setStatus] = useState<Status | null>(null);
  const [confirm, setConfirm] = useState(false);
  // Every provider's listed models: this one's fill its own model fields, the others' its failover models.
  const models = useCall<ModelsByProvider>("models.list", {}, ["config.changed", "app.ready"]);
  const own = isNew ? null : (models.data?.[p.id]?.models ?? null);
  useEffect(() => setV(p), [p]);
  const dirty = isNew || JSON.stringify(v) !== JSON.stringify(p);
  return (
    <div className="stack">
      <section className="card">
        <div className="row">
          <span className="connector-badge">
            <ProviderIcon type={p.type} size={20} />
          </span>
          <h2 style={{ margin: 0 }}>{isNew ? `New ${type?.title ?? p.type}` : p.name}</h2>
          <span className="badge mono">{p.type}</span>
          <span className="grow" />
          {isNew ? (
            <button onClick={onCancel}>Cancel</button>
          ) : (
            <button className="danger" onClick={() => setConfirm(true)}>
              Remove…
            </button>
          )}
          <button className="primary" disabled={!dirty || act.busy} onClick={() => void act.run(() => call<Provider>("provider.put", { config: v }), "Saved.").then((r) => r && onSaved(r.id))}>
            Save
          </button>
        </div>
        {type?.description && <p className="dim">{type.description}</p>}
        <Err error={act.error} />
        {act.done && !dirty && <p className="ok-text small">{act.done}</p>}
        {problem && <p className="bad-box">{problem}</p>}
        {!type && <p className="warn-box">The "{p.type}" provider type isn't installed.</p>}
        <div className="row">
          <Field label="Id">
            <input className="mono" value={v.id} disabled={!isNew} onChange={(e) => setV({ ...v, id: e.target.value })} />
          </Field>
          <Field label="Name">
            <input value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} />
          </Field>
          <Toggle on={v.isDefault} onChange={(on) => setV({ ...v, isDefault: on })} label="Default provider" />
        </div>
        <ModelChoices.Provider value={own}>
          <SchemaForm schema={type?.schema} value={v.config} onChange={(config) => setV({ ...v, config })} />
        </ModelChoices.Provider>
      </section>
      <FailoverList value={v.failover ?? []} others={others} models={models.data} name={v.name} onChange={(failover) => setV({ ...v, failover })} />
      {type && type.secrets.length > 0 && (
        <section className="card">
          {isNew ? (
            <>
              <h2>Secrets</h2>
              <p className="dim">Save first, then set {type.secrets.join(" and ")} here.</p>
            </>
          ) : (
            <Secrets scope="provider" id={p.id} names={type.secrets} help={type.secretHelp} />
          )}
        </section>
      )}
      {!isNew && (
        <section className="card">
          <h2>Status</h2>
          <div className="row">
            <button disabled={check.busy} onClick={() => void check.run(() => call<Record<string, Status>>("provider.status", { name: p.id })).then((r) => r && setStatus(r[p.id] ?? null))}>
              Check sign-in
            </button>
            <button
              disabled={check.busy}
              title="Asks one tiny question; uses a little of your quota."
              onClick={() =>
                void check.run(
                  () => call<{ status: Status; answer: unknown }>("provider.test", { name: p.id }),
                  (r) => {
                    setStatus(r.status);
                    return r.answer ? "It answered the test question." : "";
                  },
                )
              }
            >
              {check.busy ? "Testing…" : "Test (asks one question)"}
            </button>
            <button disabled={check.busy} onClick={() => void check.run(() => call("provider.clear-pause", { name: p.id }), "Pause cleared.")}>
              Clear usage-limit pause
            </button>
          </div>
          <Err error={check.error} />
          {status && (
            <p className={status.ok ? "ok-text" : "bad"}>
              {status.ok ? "Signed in and working." : "Not working."} {status.detail}
              {status.pausedUntil ? ` Paused until ${new Date(status.pausedUntil).toLocaleString()}.` : ""}
            </p>
          )}
          {check.done && <p className="ok-text small">{check.done}</p>}
        </section>
      )}
      {confirm && (
        <Modal title={`Remove ${p.name}?`} onClose={() => setConfirm(false)}>
          <p>Model choices that name it will fall back to the next choice or the default provider.</p>
          <div className="row">
            <span className="grow" />
            <button onClick={() => setConfirm(false)}>Keep it</button>
            <button className="primary" onClick={() => void act.run(() => call("provider.remove", { id: p.id })).then((r) => (setConfirm(false), r && onRemoved()))}>
              Remove
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}

/**
 * What happens when this provider hits a usage limit or a budget: try each entry in order, then
 * pause until it resets (always the last step).
 */
function FailoverList({ value, others, models, name, onChange }: { value: Failover[]; others: Provider[]; models: ModelsByProvider | null; name: string; onChange(v: Failover[]): void }) {
  const set = (i: number, f: Partial<Failover>) => onChange(value.map((x, j) => (j === i ? { ...x, ...f } : x)));
  const move = (i: number, d: number) => {
    const v = [...value];
    const [x] = v.splice(i, 1);
    v.splice(i + d, 0, x!);
    onChange(v);
  };
  const free = others.filter((o) => !value.some((f) => f.to === o.id));
  return (
    <section className="card">
      <h2>When it hits a limit</h2>
      <p className="dim small">
        If {name || "this provider"} reaches its usage limit or a budget, Night Shift tries these in order, then pauses until it resets. Use only accounts you're entitled to use under
        the vendor's terms; Night Shift doesn't hide or rotate accounts to get around limits.
      </p>
      {value.length === 0 && <p className="dim">Pause until it resets.</p>}
      <ol className="stack">
        {value.map((f, i) => {
          const to = others.find((o) => o.id === f.to);
          return (
            <li key={f.to} className="card inner">
              <div className="row">
                <b>{to?.name ?? `${f.to} (missing)`}</b>
                <span className="grow" />
                <button disabled={i === 0} onClick={() => move(i, -1)} title="Earlier">
                  ↑
                </button>
                <button disabled={i === value.length - 1} onClick={() => move(i, 1)} title="Later">
                  ↓
                </button>
                <button onClick={() => onChange(value.filter((_, j) => j !== i))}>Remove</button>
              </div>
              <div className="row">
                <Field label="Model">
                  {models?.[f.to]?.models.length ? (
                    <ModelPick value={f.model} models={models[f.to]!.models} blank="Its own routing" label="Model" onChange={(model) => set(i, { model })} />
                  ) : (
                    <input className="mono" placeholder="Blank: its own routing" value={f.model ?? ""} onChange={(e) => set(i, { model: e.target.value || undefined })} />
                  )}
                </Field>
                <Field label="Only while today's failover spend is under ($, blank: no limit)">
                  <input
                    type="number"
                    min={0}
                    step="0.01"
                    value={f.maxDailyUsd ?? ""}
                    onChange={(e) => set(i, { maxDailyUsd: e.target.value === "" ? undefined : Number(e.target.value) })}
                  />
                </Field>
                <Toggle on={f.switchBack} onChange={(on) => set(i, { switchBack: on })} label={`Switch back to ${name || "it"} when it resets`} />
              </div>
              <div className="row small">
                <span className="dim">For:</span>
                <Toggle on={f.tasks.length === 0} onChange={(on) => set(i, { tasks: on ? [] : ["understand"] })} label="every kind of work" />
                {f.tasks.length > 0 &&
                  TASKS.map((t) => (
                    <label key={t} className="row" style={{ gap: 4 }}>
                      <input type="checkbox" checked={f.tasks.includes(t)} onChange={(e) => set(i, { tasks: e.target.checked ? [...f.tasks, t] : f.tasks.filter((x) => x !== t) })} />
                      {t}
                    </label>
                  ))}
              </div>
            </li>
          );
        })}
      </ol>
      {free.length > 0 && (
        <select value="" onChange={(e) => e.target.value && onChange([...value, { to: e.target.value, tasks: [], switchBack: true }])}>
          <option value="">Add a provider to fail over to…</option>
          {free.map((o) => (
            <option key={o.id} value={o.id}>
              {o.name}
            </option>
          ))}
        </select>
      )}
      {value.length > 0 && <p className="dim small">Then: pause until it resets.</p>}
    </section>
  );
}
