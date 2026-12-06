import { useEffect, useState } from "react";
import { AUTO_MIN_SAMPLES, DEFAULT_EXPECTED, STAGE_LABELS, type StageStat, type WorkGrid } from "../../shared/ui";
import { Empty, Err, Field, JsonField, Loading, Modal, ModelOverrides, SchemaForm, Toggle, type Choice, type JsonSchema, type ModelsByProvider } from "../components";
import { choicesOf, labelOf } from "../../shared/form";
import { call, cls, useAction, useCall, useNav } from "../lib";
import { DesignChat } from "./DesignChat";
import { SlackChannelPick, SlackChannels } from "./settings/shared";

/**
 * Pipelines: a list with health, a plain-language editor in five steps (Watch → Understand → Do
 * the work → Deliver → Follow up) where each card reads as one sentence, a "Try it" dry run, and
 * the templates gallery.
 */

interface Intake {
  connector: string;
  query?: unknown;
  intervalSec: number;
}
interface Route {
  type: string;
  target?: string;
  description?: string;
  builder?: string;
  outlet?: string;
  monitor?: string;
}
interface Notify {
  on: string[];
  connector: string;
  tool: string;
  input?: Record<string, unknown>;
}
export interface Pipeline {
  id: string;
  name: string;
  automation: boolean;
  intake: Intake[];
  triage: string;
  routes: Route[];
  retries: number[];
  changedItems?: "ignore" | "new" | "append";
  notify: Notify[];
  models?: Record<string, Choice[]>;
  claim?: { method: string };
  expected: Record<string, number | "auto">;
  itemBudgetUsd?: number;
}
interface Worker {
  id: string;
  name: string;
  role: "triage" | "builder" | "outlet" | "monitor";
  enabled: boolean;
  accepts: { type: string; target?: string }[];
}
interface Connector {
  id: string;
  name: string;
  type: string;
}
interface Tool {
  name: string;
  access: "read" | "write";
  description: string;
  input: JsonSchema | null;
}

/** What a connector type reads on each check, as a form (from the module's `intakeQuery`). */
function useQuerySchemas() {
  const mods = useCall<{ types: { kind: string; name: string; querySchema?: JsonSchema | null }[] }>("module.list", {}, []);
  return (type: string) => mods.data?.types.find((t) => t.kind === "connector" && t.name === type)?.querySchema ?? null;
}

/** A query or tool input: a form when the module describes it, JSON only for modules that don't. */
function ValueForm({ schema, value, onChange, label }: { schema: JsonSchema | null; value: Record<string, unknown> | undefined; onChange(v: Record<string, unknown>): void; label: string }) {
  if (schema?.properties && Object.keys(schema.properties).length) return <SchemaForm schema={schema} value={value ?? {}} onChange={(v) => onChange((v ?? {}) as Record<string, unknown>)} />;
  return (
    <details className="advanced">
      <summary>{label} (advanced)</summary>
      <JsonField value={value ?? {}} onChange={(v) => onChange(v && typeof v === "object" ? (v as Record<string, unknown>) : {})} rows={3} label={label} />
    </details>
  );
}

function ToolInput({ connector, tool, value, onChange, omit }: { connector: string; tool: string; value: Record<string, unknown> | undefined; onChange(v: Record<string, unknown> | undefined): void; omit?: string }) {
  const tools = useCall<Tool[]>("connector.tools", { id: connector }, []);
  const t = tools.data?.find((x) => x.name === tool);
  // A field shown elsewhere (a Slack notice's channel, picked by name) is left out of the form.
  let schema = t?.input ?? null;
  if (schema && omit && schema.properties?.[omit]) {
    const { [omit]: _, ...properties } = schema.properties;
    schema = { ...schema, properties, required: (schema.required as string[] | undefined)?.filter((r) => r !== omit) };
  }
  // A notice sent with `send` gets the default message when its text is left empty.
  if (schema && tool === "send") schema = { ...schema, required: (schema.required as string[] | undefined)?.filter((r) => r !== "text") };
  return <ValueForm schema={schema} value={value} onChange={(v) => onChange(Object.keys(v).length ? v : undefined)} label="What to send" />;
}

function ToolSelect({ connector, value, onChange }: { connector: string; value: string; onChange(v: string): void }) {
  const tools = useCall<Tool[]>("connector.tools", { id: connector }, []);
  const ts = (tools.data ?? []).filter((t) => t.access === "write");
  return (
    <select value={value} onChange={(e) => onChange(e.target.value)}>
      {!ts.some((t) => t.name === value) && <option value={value}>{value}</option>}
      {ts.map((t) => (
        <option key={t.name} value={t.name} title={t.description}>
          {t.description ? `${t.name}: ${t.description.split(/[.\n]/)[0]}` : t.name}
        </option>
      ))}
    </select>
  );
}
interface Template {
  id: string;
  title: string;
  description: string;
  fields: {
    name: string;
    label: string;
    required?: boolean;
    default?: unknown;
    help?: string;
    kind?: "text" | "choice" | "list" | "rows";
    options?: Record<string, string>;
    columns?: { name: string; label: string; help?: string }[];
  }[];
}

export function Pipelines() {
  const nav = useNav();
  const [open, setOpen] = useState<string | null>(nav.params.id ?? null);
  const [designing, setDesigning] = useState(nav.params.design === "1");
  if (open) return <Editor id={open} onBack={() => setOpen(null)} />;
  if (designing) return <DesignChat onBack={() => setDesigning(false)} onOpen={(id) => (setDesigning(false), setOpen(id))} />;
  return <List onOpen={setOpen} onDesign={() => setDesigning(true)} />;
}

// ───────────────────────── list ─────────────────────────

function List({ onOpen, onDesign }: { onOpen(id: string): void; onDesign(): void }) {
  const list = useCall<Pipeline[]>("pipeline.list", {}, ["config.changed", "app.ready"]);
  const grid = useCall<WorkGrid>("work.grid", {});
  const [adding, setAdding] = useState(false);
  const act = useAction();
  if (list.error) return <Err error={list.error} />;
  if (!list.data) return <Loading />;
  const rows = new Map((grid.data?.rows ?? []).map((r) => [r.pipeline, r]));
  return (
    <div className="stack">
      <section className="card">
        <div className="row">
          <h2 style={{ margin: 0 }}>Pipelines</h2>
          <span className="grow" />
          <button onClick={onDesign} title="Talk it through with your AI provider; it writes a draft file you import">
            Design a pipeline…
          </button>
          <button onClick={() => setAdding(true)}>New pipeline…</button>
        </div>
        <Err error={act.error} />
        {!list.data.length ? (
          <Empty>No pipelines yet. Start from a template below, or design one by talking it through.</Empty>
        ) : (
          <table className="list" data-testid="pipeline-list">
            <thead>
              <tr>
                <th>Name</th>
                <th>Health</th>
                <th className="num">Active</th>
                <th>Automation</th>
              </tr>
            </thead>
            <tbody>
              {list.data.map((p) => {
                const r = rows.get(p.id);
                const cells = r ? Object.values(r.cells) : [];
                const active = cells.reduce((a, c) => a + c.count, 0) - (r?.cells.failed.count ?? 0);
                const red = cells.some((c) => c.state === "red");
                const amber = cells.some((c) => c.state === "amber");
                return (
                  <tr key={p.id} className="click" onClick={() => onOpen(p.id)}>
                    <td>
                      <button className="link" onClick={(e) => (e.stopPropagation(), onOpen(p.id))}>
                        {p.name}
                      </button>{" "}
                      <span className="dim small">{p.id}</span>
                    </td>
                    <td>{red ? <span className="badge red">needs attention</span> : amber ? <span className="badge amber">slow or waiting on you</span> : <span className="badge ok">healthy</span>}</td>
                    <td className="num">{active}</td>
                    <td onClick={(e) => e.stopPropagation()}>
                      <Toggle on={p.automation} label={p.automation ? "on" : "off"} disabled={act.busy} onChange={(on) => void act.run(() => call("pipeline.automation", { id: p.id, on })).then(() => list.reload())} />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </section>
      <Templates onMade={onOpen} />
      {adding && <NewPipeline onClose={() => setAdding(false)} onMade={onOpen} />}
    </div>
  );
}

function NewPipeline({ onClose, onMade }: { onClose(): void; onMade(id: string): void }) {
  const workers = useCall<Worker[]>("worker.list", {}, ["config.changed"]);
  const [id, setId] = useState("");
  const [name, setName] = useState("");
  const [triage, setTriage] = useState("");
  const act = useAction();
  const triages = (workers.data ?? []).filter((w) => w.role === "triage");
  return (
    <Modal title="New pipeline" onClose={onClose}>
      <Field label="Id" help="Lower-case letters, digits and dashes.">
        <input value={id} onChange={(e) => setId(e.target.value)} />
      </Field>
      <Field label="Name">
        <input value={name} onChange={(e) => setName(e.target.value)} />
      </Field>
      <Field label="Triage worker" help={triages.length ? undefined : "Add a triage worker first (Settings → Workers), or use a template."}>
        <select value={triage} onChange={(e) => setTriage(e.target.value)}>
          <option value="">Choose…</option>
          {triages.map((w) => (
            <option key={w.id} value={w.id}>
              {w.name}
            </option>
          ))}
        </select>
      </Field>
      <Err error={act.error} />
      <div className="row">
        <span className="grow" />
        <button onClick={onClose}>Cancel</button>
        <button
          className="primary"
          disabled={act.busy || !id || !name || !triage}
          onClick={() => void act.run(() => call<Pipeline>("pipeline.put", { config: { id, name, triage, automation: false } })).then((r) => r && (onClose(), onMade(r.id)))}
        >
          Create
        </button>
      </div>
    </Modal>
  );
}

function Templates({ onMade }: { onMade(id: string): void }) {
  const list = useCall<Template[]>("template.list", {}, []);
  const [pick, setPick] = useState<Template | null>(null);
  return (
    <section className="card">
      <h2>Start from a template</h2>
      <Err error={list.error} />
      <div className="gallery" data-testid="templates">
        {(list.data ?? []).map((t) => (
          <button key={t.id} className="tile" onClick={() => setPick(t)}>
            <b>{t.title}</b>
            <span className="dim small">{t.description}</span>
          </button>
        ))}
      </div>
      {pick && <ApplyTemplate t={pick} onClose={() => setPick(null)} onMade={onMade} />}
    </section>
  );
}

/** A template's values as a settings schema, so the dialog draws choices, lists and rows like every form. */
function templateSchema(t: Template): JsonSchema {
  const str = (title: string, description?: string): JsonSchema => ({ type: "string", title, ...(description ? { description } : {}) });
  const prop = (f: Template["fields"][number]): JsonSchema => {
    const base = { title: f.label, ...(f.help ? { description: f.help } : {}), ...(f.default !== undefined ? { default: f.default } : {}) };
    if (f.kind === "choice" && f.options) return { ...base, type: "string", enum: Object.keys(f.options), options: f.options };
    if (f.kind === "list") return { ...base, type: "array", items: { type: "string" } };
    if (f.kind === "rows")
      return { ...base, type: "array", items: { type: "object", title: f.label.replace(/s$/, ""), properties: Object.fromEntries((f.columns ?? []).map((c) => [c.name, str(c.label, c.help)])), required: f.columns?.[0] ? [f.columns[0].name] : [] } };
    return { ...base, type: "string" };
  };
  return { type: "object", properties: Object.fromEntries(t.fields.map((f) => [f.name, prop(f)])), required: t.fields.filter((f) => f.required).map((f) => f.name) };
}

function ApplyTemplate({ t, onClose, onMade }: { t: Template; onClose(): void; onMade(id: string): void }) {
  const [id, setId] = useState(t.id.split("-")[0] ?? "");
  const [values, setValues] = useState<Record<string, unknown>>(() => Object.fromEntries(t.fields.filter((f) => f.default !== undefined).map((f) => [f.name, f.default])));
  const act = useAction();
  return (
    <Modal title={t.title} onClose={onClose}>
      <p className="dim">{t.description}</p>
      <Field label="Id prefix" help="Every connector, worker and pipeline it makes starts with this.">
        <input value={id} onChange={(e) => setId(e.target.value)} />
      </Field>
      <SchemaForm schema={templateSchema(t)} value={values} onChange={(v) => setValues((v ?? {}) as Record<string, unknown>)} />
      <p className="dim small">Everything is made with automation off, so nothing runs until you turn it on.</p>
      <Err error={act.error} />
      <div className="row">
        <span className="grow" />
        <button onClick={onClose}>Cancel</button>
        <button
          className="primary"
          disabled={act.busy || !id}
          onClick={() =>
            void act.run(() => call<{ pipelines: { id: string }[] }>("template.apply", { template: t.id, id, values })).then((r) => {
              if (!r) return;
              onClose();
              if (r.pipelines[0]) onMade(r.pipelines[0].id);
            })
          }
        >
          Make it
        </button>
      </div>
    </Modal>
  );
}

// ───────────────────────── editor ─────────────────────────

type Step = "watch" | "understand" | "work" | "deliver" | "follow";
const STEPS: { id: Step; label: string }[] = [
  { id: "watch", label: "1 · Watch" },
  { id: "understand", label: "2 · Understand" },
  { id: "work", label: "3 · Do the work" },
  { id: "deliver", label: "4 · Deliver" },
  { id: "follow", label: "5 · Follow up" },
];

const every = (sec: number) => (sec % 3600 === 0 ? `${sec / 3600}h` : sec % 60 === 0 ? `${sec / 60}m` : `${sec}s`);
/** What an intake watches, in the connector's own words: "Issues waiting for triage", "label bug". */
function watchWhat(schema: JsonSchema | null, q: Record<string, unknown> | undefined): string {
  if (!schema?.properties || !q) return "";
  const bits: string[] = [];
  for (const [k, raw] of Object.entries(schema.properties)) {
    const v = q[k];
    if (v === undefined || v === null || v === "" || (Array.isArray(v) && !v.length)) continue;
    const choice = choicesOf(raw)?.find((c) => c.value === v);
    if (choice) bits.push(choice.label);
    else bits.push(`${labelOf(k, raw).toLowerCase()} ${Array.isArray(v) ? v.join(", ") : typeof v === "object" ? "(set)" : String(v)}`);
  }
  return bits.join(", ");
}

const list = (xs: string[]) => (xs.length <= 1 ? (xs[0] ?? "") : `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}`);

function Editor({ id, onBack }: { id: string; onBack(): void }) {
  const loaded = useCall<Pipeline>("pipeline.show", { id }, []);
  const workers = useCall<Worker[]>("worker.list", {}, ["config.changed"]);
  const connectors = useCall<Connector[]>("connector.list", {}, ["config.changed"]);
  const models = useCall<ModelsByProvider>("models.list", {}, []);
  const routing = useCall<{ tasks: string[] }>("models.routing", {}, []);
  const querySchema = useQuerySchemas();
  const [p, setP] = useState<Pipeline | null>(null);
  const [step, setStep] = useState<Step>("watch");
  const [trying, setTrying] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const active = useCall<{ id: number }[]>(confirm ? "work.list" : null, { pipeline: id, active: true, limit: 500 });
  const act = useAction();
  useEffect(() => {
    if (loaded.data && !p) setP(loaded.data);
  }, [loaded.data, p]);
  if (loaded.error)
    return (
      <section className="card">
        <button onClick={onBack}>← Pipelines</button>
        <Err error={loaded.error} />
      </section>
    );
  if (!p || !workers.data || !connectors.data) return <Loading />;
  const ws = workers.data;
  const cs = connectors.data;
  const wname = (wid?: string) => ws.find((w) => w.id === wid)?.name ?? wid ?? "";
  const cname = (cid: string) => cs.find((c) => c.id === cid)?.name ?? cid;
  const dirty = JSON.stringify(p) !== JSON.stringify(loaded.data);
  const set = (patch: Partial<Pipeline>) => setP({ ...p, ...patch });

  const sentences: Record<Step, string> = {
    watch: p.intake.length
      ? (() => {
          // One phrase per connector and interval: "GitHub every 5m for issues waiting for triage and …".
          const groups = new Map<string, { c: string; sec: number; what: string[] }>();
          for (const i of p.intake) {
            const key = `${i.connector}|${i.intervalSec}`;
            const g = groups.get(key) ?? { c: i.connector, sec: i.intervalSec, what: [] };
            const what = watchWhat(querySchema(cs.find((c) => c.id === i.connector)?.type ?? ""), i.query as Record<string, unknown> | undefined);
            if (what) g.what.push(what.charAt(0).toLowerCase() + what.slice(1));
            groups.set(key, g);
          }
          return `Watch ${list([...groups.values()].map((g) => `${cname(g.c)} every ${every(g.sec)}${g.what.length ? ` for ${list(g.what)}` : ""}`))}.`;
        })() : "Nothing is watched yet; add an intake.",
    understand: `${wname(p.triage) || "No triage worker"} reads each new item and decides what kind of work it is${p.models?.understand?.length ? ", with its own model choices" : ""}.`,
    work: p.routes.length ? `${list(p.routes.map((r) => `${r.type}${r.target ? ` (${r.target})` : ""} goes to ${r.builder ? wname(r.builder) : "a builder that accepts it"}`))}.` : "Work goes to any enabled builder that accepts its kind.",
    deliver: (() => {
      const outs = [...new Set(p.routes.map((r) => r.outlet).filter(Boolean))] as string[];
      const n = p.notify.length ? ` and send ${p.notify.length} notice${p.notify.length > 1 ? "s" : ""}` : "";
      return outs.length ? `Results go out through ${list(outs.map(wname))}${n}.` : `Results go to an outlet that handles their kind${n}.`;
    })(),
    follow: (() => {
      const mons = [...new Set(p.routes.map((r) => r.monitor).filter(Boolean))] as string[];
      const m = mons.length ? `${list(mons.map(wname))} follows up` : "Follow-up goes to a monitor that handles the result";
      const r = p.retries.length ? `; a failed step is retried after ${list(p.retries.map(every))}` : "; a failed step isn't retried";
      return `${m}${r}.`;
    })(),
  };

  return (
    <div className="stack">
      <section className="card">
        <div className="row">
          <button onClick={onBack}>← Pipelines</button>
          <h2 style={{ margin: 0 }}>{p.name}</h2>
          <span className="dim small">{p.id}</span>
          <span className="grow" />
          <Toggle on={p.automation} onChange={(on) => set({ automation: on })} label="Automation" />
          <button onClick={() => setTrying(true)}>Try it…</button>
          <button disabled={!dirty || act.busy} onClick={() => setP(loaded.data)}>
            Undo changes
          </button>
          <button
            className="primary"
            disabled={!dirty || act.busy}
            onClick={() =>
              void act.run(() => call<Pipeline>("pipeline.put", { config: p }), "Saved.").then((r) => {
                if (!r) return;
                loaded.setData(r);
                setP(r);
              })
            }
          >
            Save
          </button>
          <button className="danger" disabled={act.busy} onClick={() => setConfirm(true)}>
            Remove…
          </button>
        </div>
        <Err error={act.error} />
        {act.done && !dirty && <p className="ok-text small">{act.done}</p>}
        <div className="steps5" role="tablist" aria-label="Pipeline steps">
          {STEPS.map((s) => (
            <button key={s.id} role="tab" aria-selected={step === s.id} className={cls("step-card", step === s.id && "on")} onClick={() => setStep(s.id)}>
              <span className="step-name">{s.label}</span>
              <span>{sentences[s.id]}</span>
            </button>
          ))}
        </div>
      </section>

      <section className="card">
        {step === "watch" && <WatchStep p={p} set={set} cs={cs} />}
        {step === "understand" && <UnderstandStep p={p} set={set} ws={ws} models={models.data} />}
        {step === "work" && <RoutesStep p={p} set={set} ws={ws} />}
        {step === "deliver" && <DeliverStep p={p} set={set} ws={ws} cs={cs} />}
        {step === "follow" && <FollowStep p={p} set={set} ws={ws} />}
      </section>

      <section className="card">
        <h2>Model choices for this pipeline</h2>
        <p className="dim small">These win over the app's lists (Settings → Models); a worker's own choices win over these.</p>
        <ModelOverrides value={p.models} onChange={(v) => set({ models: v })} models={models.data} tasks={routing.data?.tasks ?? ["default"]} />
      </section>
      {trying && <TryIt p={p} onClose={() => setTrying(false)} />}
      {confirm && (
        <Modal title={`Remove ${p.name}?`} onClose={() => setConfirm(false)}>
          <p>
            It stops watching for new work. Its workers and connectors stay, and so does the history of its finished work.
            {active.data?.length ? ` Its ${active.data.length} active item${active.data.length > 1 ? "s stop" : " stops"} where ${active.data.length > 1 ? "they are" : "it is"}; cancel ${active.data.length > 1 ? "them" : "it"} from Work if you no longer need ${active.data.length > 1 ? "them" : "it"}.` : ""}
          </p>
          <div className="row">
            <span className="grow" />
            <button onClick={() => setConfirm(false)}>Keep it</button>
            <button className="primary" disabled={act.busy} onClick={() => void act.run(() => call("pipeline.remove", { id: p.id })).then((r) => (setConfirm(false), r && onBack()))}>
              Remove
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}

type StepProps = { p: Pipeline; set(patch: Partial<Pipeline>): void };

function WatchStep({ p, set, cs }: StepProps & { cs: Connector[] }) {
  const querySchema = useQuerySchemas();
  const upd = (i: number, patch: Partial<Intake>) => set({ intake: p.intake.map((x, j) => (j === i ? { ...x, ...patch } : x)) });
  return (
    <>
      <h2>Watch</h2>
      <p className="dim">Where new work comes from. Each intake reads one connector on a timer.</p>
      <div className="list-rows">
        {p.intake.map((x, i) => (
          <div key={i}>
            <div className="row">
              <Field label="Connector">
                <select value={x.connector} onChange={(e) => upd(i, { connector: e.target.value })}>
                  {!cs.some((c) => c.id === x.connector) && <option value={x.connector}>{x.connector}</option>}
                  {cs.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name} ({c.type})
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Every (seconds)">
                <input type="number" min={5} value={x.intervalSec} onChange={(e) => upd(i, { intervalSec: Number(e.target.value) || 300 })} />
              </Field>
              <span className="grow" />
              <button className="ghost" onClick={() => set({ intake: p.intake.filter((_, j) => j !== i) })}>
                Remove
              </button>
            </div>
            <fieldset className="sub">
              <legend>What to watch</legend>
              <SlackChannels connector={x.connector} type={cs.find((c) => c.id === x.connector)?.type}>
                <ValueForm schema={querySchema(cs.find((c) => c.id === x.connector)?.type ?? "")} value={x.query as Record<string, unknown>} onChange={(v) => upd(i, { query: v })} label="What to watch" />
              </SlackChannels>
            </fieldset>
          </div>
        ))}
      </div>
      <button disabled={!cs.length} onClick={() => set({ intake: [...p.intake, { connector: cs[0]!.id, query: {}, intervalSec: 300 }] })}>
        Add intake
      </button>
      <Field label="When an item changes after it's taken">
        <select value={p.changedItems ?? ""} onChange={(e) => set({ changedItems: (e.target.value || undefined) as Pipeline["changedItems"] })}>
          <option value="">The connector's default</option>
          <option value="ignore">Ignore the change</option>
          <option value="new">Start new work</option>
          <option value="append">Add it to the existing work</option>
        </select>
      </Field>
    </>
  );
}

function UnderstandStep({ p, set, ws, models }: StepProps & { ws: Worker[]; models: ModelsByProvider | null }) {
  const triages = ws.filter((w) => w.role === "triage");
  return (
    <>
      <h2>Understand</h2>
      <p className="dim">The triage worker reads each new item, asks you if it's unclear, and picks the kind of work.</p>
      <Field label="Triage worker">
        <select value={p.triage} onChange={(e) => set({ triage: e.target.value })}>
          {!triages.some((w) => w.id === p.triage) && <option value={p.triage}>{p.triage}</option>}
          {triages.map((w) => (
            <option key={w.id} value={w.id}>
              {w.name}
            </option>
          ))}
        </select>
      </Field>
      <h3>Models for understanding</h3>
      <ModelOverrides
        value={p.models?.understand ? { understand: p.models.understand } : undefined}
        onChange={(v) => {
          const next = { ...(p.models ?? {}) };
          if (v?.understand) next.understand = v.understand;
          else delete next.understand;
          set({ models: Object.keys(next).length ? next : undefined });
        }}
        models={models}
        tasks={["understand"]}
      />
    </>
  );
}

function WorkerSelect({ value, onChange, ws, role, none }: { value?: string; onChange(v?: string): void; ws: Worker[]; role: Worker["role"]; none: string }) {
  const opts = ws.filter((w) => w.role === role);
  return (
    <select value={value ?? ""} onChange={(e) => onChange(e.target.value || undefined)}>
      <option value="">{none}</option>
      {value && !opts.some((w) => w.id === value) && <option value={value}>{value}</option>}
      {opts.map((w) => (
        <option key={w.id} value={w.id}>
          {w.name}
          {w.enabled ? "" : " (off)"}
        </option>
      ))}
    </select>
  );
}

function RoutesStep({ p, set, ws }: StepProps & { ws: Worker[] }) {
  const upd = (i: number, patch: Partial<Route>) => set({ routes: p.routes.map((x, j) => (j === i ? { ...x, ...patch } : x)) });
  return (
    <>
      <h2>Do the work</h2>
      <p className="dim">Kinds of work triage can choose, and who does each. Without a route, any enabled builder that accepts the kind takes it.</p>
      <div className="list-rows">
        {p.routes.map((r, i) => (
          <div key={i}>
            <div className="row top-align">
              <Field label="Kind">
                <input value={r.type} onChange={(e) => upd(i, { type: e.target.value })} />
              </Field>
              <Field label="Target (optional)">
                <input value={r.target ?? ""} onChange={(e) => upd(i, { target: e.target.value || undefined })} />
              </Field>
              <Field label="Builder">
                <WorkerSelect value={r.builder} onChange={(v) => upd(i, { builder: v })} ws={ws} role="builder" none="Any that accepts it" />
              </Field>
              <span className="grow" />
              <button className="ghost" onClick={() => set({ routes: p.routes.filter((_, j) => j !== i) })}>
                Remove
              </button>
            </div>
            <Field label="What this kind of work is" help="Triage reads this when choosing a kind.">
              <input value={r.description ?? ""} onChange={(e) => upd(i, { description: e.target.value || undefined })} />
            </Field>
          </div>
        ))}
      </div>
      <button onClick={() => set({ routes: [...p.routes, { type: "task" }] })}>Add a kind of work</button>
    </>
  );
}

const NOTIFY_ON = ["done", "failed", "needs_you", "cancelled", "monitoring", "waiting"];

function DeliverStep({ p, set, ws, cs }: StepProps & { ws: Worker[]; cs: Connector[] }) {
  const updR = (i: number, patch: Partial<Route>) => set({ routes: p.routes.map((x, j) => (j === i ? { ...x, ...patch } : x)) });
  const updN = (i: number, patch: Partial<Notify>) => set({ notify: p.notify.map((x, j) => (j === i ? { ...x, ...patch } : x)) });
  return (
    <>
      <h2>Deliver</h2>
      <p className="dim">Which outlet sends each kind of result out (e.g. opens a pull request, posts a reply, moves a file).</p>
      {!p.routes.length && <p className="dim small">Add kinds of work in step 3 to choose an outlet per kind.</p>}
      {p.routes.map((r, i) => (
        <div key={i} className="row">
          <span style={{ minWidth: 140 }}>{r.type}</span>
          <WorkerSelect value={r.outlet} onChange={(v) => updR(i, { outlet: v })} ws={ws} role="outlet" none="Any that handles it" />
        </div>
      ))}
      <h3>Notices</h3>
      <p className="dim small">
        Sent when work reaches a stage, through any connector tool. Input may use {"{{id}}, {{title}}, {{stage}}, {{outcome}}, {{reason}}, {{url}}, {{pipeline}}"}.
      </p>
      <div className="list-rows">
        {p.notify.map((n, i) => (
          <div key={i}>
            <div className="row">
              <span>When</span>
              {NOTIFY_ON.map((s) => (
                <Toggle key={s} on={n.on.includes(s)} label={s.replace("_", " ")} onChange={(v) => updN(i, { on: v ? [...n.on, s] : n.on.filter((x) => x !== s) })} />
              ))}
            </div>
            <div className="row">
              <Field label="Connector">
                <select value={n.connector} onChange={(e) => updN(i, { connector: e.target.value })}>
                  {!cs.some((c) => c.id === n.connector) && <option value={n.connector}>{n.connector}</option>}
                  {cs.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Send with">
                <ToolSelect connector={n.connector} value={n.tool} onChange={(v) => updN(i, { tool: v })} />
              </Field>
              <span className="grow" />
              <button className="ghost" onClick={() => set({ notify: p.notify.filter((_, j) => j !== i) })}>
                Remove
              </button>
            </div>
            {cs.find((c) => c.id === n.connector)?.type === "slack" && n.tool === "send" ? (
              <>
                <SlackChannelPick
                  connector={n.connector}
                  value={typeof n.input?.channel === "string" ? n.input.channel : undefined}
                  onChange={(ch) => {
                    const { channel: _, ...rest } = n.input ?? {};
                    const next = ch ? { ...rest, channel: ch } : rest;
                    updN(i, { input: Object.keys(next).length ? next : undefined });
                  }}
                />
                <ToolInput connector={n.connector} tool={n.tool} value={n.input} onChange={(v) => updN(i, { input: v })} omit="channel" />
              </>
            ) : (
              <ToolInput connector={n.connector} tool={n.tool} value={n.input} onChange={(v) => updN(i, { input: v })} />
            )}
          </div>
        ))}
      </div>
      <button disabled={!cs.length} onClick={() => set({ notify: [...p.notify, { on: ["failed"], connector: cs[0]!.id, tool: "send" }] })}>
        Add a notice
      </button>
    </>
  );
}

function FollowStep({ p, set, ws }: StepProps & { ws: Worker[] }) {
  const updR = (i: number, patch: Partial<Route>) => set({ routes: p.routes.map((x, j) => (j === i ? { ...x, ...patch } : x)) });
  return (
    <>
      <h2>Follow up</h2>
      <p className="dim">A monitor watches delivered work (e.g. a pull request's review) and sends it back when something changes.</p>
      {p.routes.map((r, i) => (
        <div key={i} className="row">
          <span style={{ minWidth: 140 }}>{r.type}</span>
          <WorkerSelect value={r.monitor} onChange={(v) => updR(i, { monitor: v })} ws={ws} role="monitor" none="Any that handles it" />
        </div>
      ))}
      <SchemaForm
        schema={{ type: "object", properties: { retries: { type: "array", title: "Retries", description: "How long to wait (in seconds) before each retry. After the last retry the work fails. Remove them all for no retries.", items: { type: "integer", minimum: 0 } } } }}
        value={{ retries: p.retries }}
        onChange={(v) => set({ retries: ((v as { retries?: number[] } | undefined)?.retries ?? []).filter((x) => Number.isInteger(x) && x >= 0) })}
      />
      <Field label="Cost ceiling per item (dollars)" help="When one item's cost reaches it, the item stops and asks you. Empty uses the app's ceiling (Settings → Budgets).">
        <input
          type="number"
          min="0.01"
          step="any"
          style={{ width: 120 }}
          value={p.itemBudgetUsd ?? ""}
          placeholder="app default"
          onChange={(e) => {
            const v = Number(e.target.value);
            set({ itemBudgetUsd: e.target.value === "" || !(v > 0) ? undefined : v });
          }}
        />
      </Field>
      <StageTimes p={p} set={set} />
    </>
  );
}

function TryIt({ p, onClose }: { p: Pipeline; onClose(): void }) {
  const [item, setItem] = useState({ ref: "sample-1", title: "", body: "" });
  const act = useAction();
  const [out, setOut] = useState<unknown>(null);
  return (
    <Modal title={`Try ${p.name}`} onClose={onClose} wide>
      <p className="dim">A dry run of the saved pipeline: triage reads a sample item. Write tools are refused and nothing is saved. It does use your AI provider.</p>
      <Field label="Title">
        <input value={item.title} onChange={(e) => setItem({ ...item, title: e.target.value })} />
      </Field>
      <Field label="Body">
        <textarea rows={6} value={item.body} onChange={(e) => setItem({ ...item, body: e.target.value })} />
      </Field>
      <Err error={act.error} />
      <div className="row">
        <span className="grow" />
        <button className="primary" disabled={act.busy || !item.title} onClick={() => void act.run(() => call("pipeline.try", { id: p.id, item })).then((r) => r !== undefined && setOut(r))}>
          {act.busy ? "Running…" : "Run triage"}
        </button>
      </div>
      {out !== null && <TryResult r={out as { kind: string } & Record<string, unknown>} />}
    </Modal>
  );
}

function TryResult({ r }: { r: { kind: string } & Record<string, unknown> }) {
  const line =
    r.kind === "ready"
      ? `It would be "${String(r.type)}"${r.target ? ` for ${String(r.target)}` : ""}.`
      : r.kind === "close"
        ? `It would be closed: ${String(r.reason)}`
        : r.kind === "needs_you"
          ? `It would ask you: ${String(r.question ?? "")}`
          : `Result: ${r.kind}`;
  return (
    <>
      <p className="summary-line">{line}</p>
      <details>
        <summary className="dim small">Full answer</summary>
        <pre className="raw">{JSON.stringify(r, null, 2)}</pre>
      </details>
    </>
  );
}

type TimeRow = StageStat & { stage: string; setting: number | "auto" | null; expectedSec: number };

/** "12m", "1h 30m", "45s". */
function dur(sec: number) {
  const h = Math.floor(sec / 3600),
    m = Math.round((sec % 3600) / 60);
  return h ? `${h}h${m ? ` ${m}m` : ""}` : m ? `${m}m` : `${Math.round(sec)}s`;
}

/**
 * Expected time per stage (overview colours): a number of minutes, the default, or Auto (the 90th
 * percentile from real runs), with what real runs suggest next to each.
 */
function StageTimes({ p, set }: StepProps) {
  const times = useCall<TimeRow[]>("pipeline.times", { id: p.id });
  const rows: TimeRow[] = times.data ?? [...new Set([...Object.keys(DEFAULT_EXPECTED), ...Object.keys(p.expected)])].map((stage) => ({ stage, setting: p.expected[stage]!, expectedSec: 0, n: 0, medianSec: 0, p90Sec: 0, costN: 0 }));
  const put = (stage: string, v: number | "auto" | undefined) => {
    const next = Object.fromEntries(Object.entries(p.expected).filter(([k]) => k !== stage));
    set({ expected: v === undefined ? next : { ...next, [stage]: v } });
  };
  return (
    <Field label="Expected time per stage" help={`Work in a stage longer than this turns amber on the overview (red at 3x). Auto follows the 90th percentile of finished items once there are ${AUTO_MIN_SAMPLES}.`}>
      <table className="small">
        <thead>
          <tr>
            <th>Stage</th>
            <th>Expected</th>
            <th>From real runs (last 30 days)</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            const v = p.expected[r.stage];
            return (
              <tr key={r.stage}>
                <td>{STAGE_LABELS[r.stage] ?? r.stage}</td>
                <td>
                  <div className="row" style={{ gap: 6 }}>
                    <select
                      value={v === "auto" ? "auto" : v === undefined ? "default" : "set"}
                      onChange={(e) => put(r.stage, e.target.value === "auto" ? "auto" : e.target.value === "default" ? undefined : typeof v === "number" ? v : Math.max(60, r.p90Sec || r.expectedSec || 600))}
                    >
                      <option value="default">Default</option>
                      <option value="set">Minutes</option>
                      <option value="auto">Auto</option>
                    </select>
                    {typeof v === "number" ? (
                      <input type="number" min={0} step="any" style={{ width: 80 }} value={Math.round((v / 60) * 10) / 10} onChange={(e) => put(r.stage, Math.max(0, Number(e.target.value) * 60))} />
                    ) : (
                      <span className="dim">{times.data ? (r.expectedSec ? dur(r.expectedSec) : "no limit") : ""}</span>
                    )}
                  </div>
                </td>
                <td>
                  {r.n ? (
                    <span className="row" style={{ gap: 6 }}>
                      <span className="dim">
                        suggested: {dur(r.p90Sec)} (from {r.n} {r.n === 1 ? "run" : "runs"}; median {dur(r.medianSec)})
                        {r.medianUsd !== undefined ? ` · usually $${r.medianUsd.toFixed(2)}, up to $${r.p90Usd!.toFixed(2)}` : ""}
                      </span>
                      {v !== r.p90Sec && r.p90Sec >= 60 && (
                        <button className="ghost" onClick={() => put(r.stage, r.p90Sec)}>
                          Use it
                        </button>
                      )}
                    </span>
                  ) : (
                    <span className="dim">no finished items yet</span>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </Field>
  );
}
