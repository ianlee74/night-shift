import { useEffect, useState } from "react";
import { Empty, Err, Field, Loading, Modal, SchemaForm, Toggle } from "../../components";
import { call, cls, useAction, useCall } from "../../lib";
import { freeId, Secrets, Split, useModules, type ModuleType } from "./shared";

/**
 * Providers: the AI providers, their status (checked when you press it, since it can use quota),
 * a test question, clearing a usage-limit pause, settings and secrets.
 */

interface Provider {
  id: string;
  name: string;
  type: string;
  config: unknown;
  isDefault: boolean;
}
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
  const problems = useCall<Problem[]>("engine.attention", {});
  const mods = useModules();
  const [sel, setSel] = useState<string | null>(initial ?? null);
  const [draft, setDraft] = useState<Provider | null>(null);
  const [adding, setAdding] = useState(false);
  if (list.error) return <Err error={list.error} />;
  if (!list.data) return <Loading />;
  const types = (mods.data?.types ?? []).filter((t) => t.kind === "provider");
  const current = draft ?? list.data.find((p) => p.id === sel) ?? null;
  const problemOf = (id: string) => (problems.data ?? []).find((p) => p.key === `provider:${id}` || p.key === `limit:${id}`)?.text;
  return (
    <Split
      list={
        <>
          <button className="primary" onClick={() => setAdding(true)}>
            Add provider…
          </button>
          <ul className="pick-list">
            {list.data.map((p) => (
              <li key={p.id}>
                <button className={cls("pick", p.id === current?.id && !draft && "on")} onClick={() => (setDraft(null), setSel(p.id))}>
                  <b>{p.name}</b>
                  <span className="dim small">
                    {p.type}
                    {p.isDefault ? " · default" : ""}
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
        <Empty>Choose a provider, or add one. Providers are the AI services workers use (a subscription CLI or an API).</Empty>
      )}
      {adding && (
        <Modal title="Add a provider" onClose={() => setAdding(false)} wide>
          <Err error={mods.error} />
          <div className="gallery">
            {types.map((t) => (
              <button
                key={t.name}
                className="tile"
                onClick={() => {
                  setDraft({ id: freeId(t.name, list.data!.map((p) => p.id)), name: t.title, type: t.name, config: {}, isDefault: !list.data!.length });
                  setAdding(false);
                }}
              >
                <b>{t.title}</b>
                <span className="dim small">{t.name}</span>
              </button>
            ))}
          </div>
        </Modal>
      )}
    </Split>
  );
}

function ProviderEditor({ p, isNew, type, problem, onSaved, onRemoved, onCancel }: { p: Provider; isNew: boolean; type?: ModuleType; problem?: string; onSaved(id: string): void; onRemoved(): void; onCancel(): void }) {
  const [v, setV] = useState(p);
  const act = useAction();
  const check = useAction();
  const [status, setStatus] = useState<Status | null>(null);
  const [confirm, setConfirm] = useState(false);
  useEffect(() => setV(p), [p]);
  const dirty = isNew || JSON.stringify(v) !== JSON.stringify(p);
  return (
    <div className="stack">
      <section className="card">
        <div className="row">
          <h2 style={{ margin: 0 }}>{isNew ? `New ${type?.title ?? p.type}` : p.name}</h2>
          <span className="badge">{p.type}</span>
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
        <Err error={act.error} />
        {act.done && !dirty && <p className="ok-text small">{act.done}</p>}
        {problem && <p className="bad-box">{problem}</p>}
        {!type && <p className="warn-box">The "{p.type}" provider type isn't installed.</p>}
        <div className="row">
          <Field label="Id">
            <input value={v.id} disabled={!isNew} onChange={(e) => setV({ ...v, id: e.target.value })} />
          </Field>
          <Field label="Name">
            <input value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} />
          </Field>
          <Toggle on={v.isDefault} onChange={(on) => setV({ ...v, isDefault: on })} label="Default provider" />
        </div>
        <SchemaForm schema={type?.schema} value={v.config} onChange={(config) => setV({ ...v, config })} />
      </section>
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
          <p>Workers and model choices that name it will fall back to the next choice or the default provider.</p>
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
