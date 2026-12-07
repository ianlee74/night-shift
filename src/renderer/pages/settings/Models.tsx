import { useEffect, useState } from "react";
import { ChoiceList, Err, Field, Loading, Toggle, type Choice, type ModelInfoLite, type ModelsByProvider } from "../../components";
import { call, useAction, useCall } from "../../lib";
import "./settings.css";

/**
 * Models: each provider's models (from the vendor, cached a day) with editable capability tags and
 * prices, the ranked choices per task kind, and a test for the decision maker.
 */

const CAPS = ["agent", "ask", "decide", "vision", "image-generation", "long-context", "fast", "cheap"] as const;
const PRICE_KEYS = [
  { k: "input", label: "In" },
  { k: "output", label: "Out" },
  { k: "cacheRead", label: "Cache read" },
  { k: "cacheWrite", label: "Cache write" },
  { k: "image", label: "Image" },
] as const;
type PriceKey = (typeof PRICE_KEYS)[number]["k"];

const TASK_HELP: Record<string, string> = {
  default: "Every task without its own list.",
  understand: "AI Decide steps (method AI): reading new items.",
  build: "AI Work steps' agent runs (needs an agent model).",
  quick: "Small structured answers.",
  deliver: "Delivering (nothing built in uses it yet).",
  monitor: "Monitor checks (nothing built in uses it yet).",
  summarize: "Summaries.",
  decide: "AI Decision Maker steps: pick-one and yes/no questions (a decide or ask model).",
  image: "Making images. Every model is listed; pick one that makes images.",
};

export function ModelsTab() {
  const models = useCall<ModelsByProvider>("models.list", {}, []);
  const refresh = useAction();
  const routing = useCall<{ tasks: string[]; routing: Record<string, Choice[]> }>("models.routing", {}, ["config.changed"]);
  return (
    <div className="stack">
      <section className="card">
        <div className="row">
          <h2 style={{ margin: 0 }}>Choices by task</h2>
          <span className="grow" />
        </div>
        <p className="dim small">The first available choice is used; the next is the fallback. A choice with no model uses that provider's default model.</p>
        <Err error={routing.error} />
        {!routing.data ? (
          <Loading />
        ) : (
          routing.data.tasks.map((t) => <TaskRow key={t} task={t} saved={routing.data!.routing[t]} models={models.data} onSaved={() => void routing.reload()} />)
        )}
      </section>

      <DecideTest />

      <section className="card">
        <div className="row">
          <h2 style={{ margin: 0 }}>Models by provider</h2>
          <span className="grow" />
          <button disabled={refresh.busy} onClick={() => void refresh.run(() => call<ModelsByProvider>("models.list", { refresh: true })).then((r) => r && models.setData(r))}>
            {refresh.busy ? "Loading…" : "Refresh from vendors"}
          </button>
        </div>
        <Err error={refresh.error} />
        <p className="dim small">Prices are dollars per million tokens (per image for images). A model without a price records its calls as "cost unknown".</p>
        <Err error={models.error} />
        {!models.data ? (
          <Loading />
        ) : !Object.keys(models.data).length ? (
          <p className="dim">No providers yet (AI Providers tab).</p>
        ) : (
          Object.entries(models.data).map(([pid, p]) => (
            <div key={pid} data-testid={`models-${pid}`}>
              <h3>
                {p.name} <span className="dim small mono">{p.type}</span>
              </h3>
              {p.error && <p className="bad">{p.error}</p>}
              {!p.models.length && !p.error && <p className="dim small">This provider lists no models.</p>}
              {p.models.length > 0 && (
                <details className="set-details">
                  <summary>
                    Details: {p.models.length} model{p.models.length === 1 ? "" : "s"}, what each can do and its price
                    {p.models.some((m) => !m.price || !Object.values(m.price).some((x) => typeof x === "number")) ? " (some with cost unknown)" : ""}
                  </summary>
                  <table className="list models-table">
                    <thead>
                      <tr>
                        <th>Model</th>
                        <th>Can do</th>
                        <th>Price</th>
                      </tr>
                    </thead>
                    <tbody>
                      {p.models.map((m) => (
                        <ModelRow key={m.id} provider={pid} m={m} onSaved={() => void models.reload()} />
                      ))}
                    </tbody>
                  </table>
                </details>
              )}
            </div>
          ))
        )}
      </section>
    </div>
  );
}

function TaskRow({ task, saved, models, onSaved }: { task: string; saved: Choice[] | undefined; models: ModelsByProvider | null; onSaved(): void }) {
  const act = useAction();
  const off = Array.isArray(saved) && saved.length === 0;
  const save = (choices: Choice[], turnOff = false) => void act.run(() => call("models.set-routing", turnOff ? { task, off: true } : { task, choices })).then((r) => r && onSaved());
  return (
    <div className="override-row" data-testid={`routing-${task}`}>
      <div className="override-task">
        {task}
        <div className="dim small" style={{ fontWeight: 400 }}>
          {TASK_HELP[task]}
        </div>
      </div>
      <div>
        {task === "image" && <Toggle on={off} onChange={(v) => save([], v)} label="None (turn off)" disabled={act.busy} />}
        {off ? (
          <p className="dim small">Turned off: nothing makes images.</p>
        ) : (
          <ChoiceList task={task} models={models} value={saved ?? []} onChange={(c) => save(c)} emptyText={task === "default" ? "Uses the default provider's default model." : "Uses the default."} />
        )}
        <Err error={act.error} />
      </div>
    </div>
  );
}

function ModelRow({ provider, m, onSaved }: { provider: string; m: ModelInfoLite; onSaved(): void }) {
  const act = useAction();
  const [price, setPrice] = useState<Record<string, string>>({});
  const reset = () => setPrice(Object.fromEntries(PRICE_KEYS.map(({ k }) => [k, m.price?.[k] !== undefined ? String(m.price[k]) : ""])));
  useEffect(reset, [JSON.stringify(m.price)]); // eslint-disable-line react-hooks/exhaustive-deps
  const known = !!m.price && Object.values(m.price).some((x) => typeof x === "number");
  const dirty = PRICE_KEYS.some(({ k }) => (price[k] ?? "") !== (m.price?.[k] !== undefined ? String(m.price[k]) : ""));
  const tag = (cap: string, on: boolean) => {
    const caps = on ? [...m.capabilities, cap] : m.capabilities.filter((c) => c !== cap);
    void act.run(() => call("models.tag", { provider, model: m.id, capabilities: caps })).then((r) => r && onSaved());
  };
  const savePrice = () => {
    const p: Partial<Record<PriceKey, number>> = {};
    for (const { k } of PRICE_KEYS) if (price[k] !== "" && price[k] !== undefined && Number.isFinite(Number(price[k]))) p[k] = Number(price[k]);
    void act.run(() => call("models.price", { provider, model: m.id, price: Object.keys(p).length ? p : null })).then((r) => r && onSaved());
  };
  return (
    <tr>
      <td>
        <div className="mono">{m.id}</div>
        {m.title && m.title !== m.id && <div className="dim small">{m.title}</div>}
        {!known && <span className="badge amber">cost unknown</span>}
      </td>
      <td>
        <div className="caps">
          {CAPS.map((c) => (
            <label key={c}>
              <input type="checkbox" checked={m.capabilities.includes(c)} disabled={act.busy} onChange={(e) => tag(c, e.target.checked)} /> {c}
            </label>
          ))}
        </div>
        <button className="ghost small" disabled={act.busy} onClick={() => void act.run(() => call("models.tag", { provider, model: m.id, capabilities: null })).then((r) => r && onSaved())}>
          Use the vendor's tags
        </button>
      </td>
      <td>
        <div className="row">
          {PRICE_KEYS.map(({ k, label }) => (
            <label key={k} className="small">
              {label}
              <br />
              <input type="number" min={0} step="any" aria-label={`${label} price for ${m.id}`} value={price[k] ?? ""} onChange={(e) => setPrice({ ...price, [k]: e.target.value })} />
            </label>
          ))}
          <button disabled={!dirty || act.busy} onClick={savePrice}>
            Save price
          </button>
        </div>
        <Err error={act.error} />
      </td>
    </tr>
  );
}

function DecideTest() {
  const [q, setQ] = useState("Is this message a bug report?");
  const [choices, setChoices] = useState("yes\nno");
  const [context, setContext] = useState("The app crashes when I click Save.");
  const act = useAction();
  const [out, setOut] = useState<{ choice: string; confidence?: number } | null>(null);
  return (
    <section className="card">
      <h2>Test the decision maker</h2>
      <p className="dim small">Asks the "decide" task's models one question (uses a little of your quota).</p>
      <div className="row top-align">
        <Field label="Question">
          <input value={q} onChange={(e) => setQ(e.target.value)} />
        </Field>
        <Field label="Choices (one per line)">
          <textarea rows={3} value={choices} onChange={(e) => setChoices(e.target.value)} />
        </Field>
        <Field label="Context">
          <textarea rows={3} value={context} onChange={(e) => setContext(e.target.value)} />
        </Field>
      </div>
      <div className="row">
        <button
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
          {act.busy ? "Asking…" : "Test decision maker"}
        </button>
        {out && (
          <span>
            Answer: <b>{out.choice}</b>
            {out.confidence !== undefined ? ` (confidence ${Math.round(out.confidence * 100)}%)` : ""}
          </span>
        )}
      </div>
      <Err error={act.error} />
    </section>
  );
}
