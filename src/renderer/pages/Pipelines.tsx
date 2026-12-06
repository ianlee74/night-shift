import { useEffect, useState } from "react";
import { AUTO_MIN_SAMPLES, DEFAULT_EXPECTED, STAGE_LABELS, type StageStat, type WorkGrid } from "../../shared/ui";
import type { FlowGraph } from "../../shared/flow";
import { Empty, Err, Field, JsonField, Loading, Modal, ModelOverrides, SchemaForm, Toggle, type JsonSchema, type ModelsByProvider } from "../components";
import { choicesOf, labelOf } from "../../shared/form";
import { call, cls, LIVE, useAction, useCall, useNav, useProject } from "../lib";
import { DesignChat } from "./DesignChat";
import { ExportView, ImportBox } from "./pipeline/FileTab";
import { FlowTab } from "./pipeline/FlowTab";
import { heldBy, heldSummary, HeldWarnings } from "./pipeline/Held";
import { putInProject, WorkerOptions, WorkerSelect } from "./pipeline/parts";
import { namedWorkers, type Connector, type Intake, type Notify, type Pipeline, type Route, type Worker } from "./pipeline/types";
import { SlackChannelPick, SlackChannels } from "./settings/shared";
import "./pipeline/pipeline.css";

export type { Pipeline } from "./pipeline/types";

/**
 * Pipelines: the list with one Start/Stop each, and a pipeline's page with three tabs. Flow draws
 * the pipeline and is where routes and step notices are edited; Steps is the plain-language editor
 * in five steps (Watch → Understand → Do the work → Deliver → Follow up); File shows the pipeline
 * as YAML and imports one. Edits are a draft until Apply. New pipelines always arrive stopped.
 * The list follows the project chosen in the switcher, and new pipelines are put in it.
 */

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

/** Starts or stops a pipeline: the one switch that decides whether it runs. */
function StartStop({ p, busy, onToggle }: { p: Pipeline; busy: boolean; onToggle(on: boolean): void }) {
  return (
    <button
      className={p.automation ? undefined : "primary"}
      disabled={busy}
      onClick={() => onToggle(!p.automation)}
      data-testid={`pipeline-toggle-${p.id}`}
      title={p.automation ? "Stop: nothing new is watched or started. Steps already running finish." : "Start: watch for new work and run every step on its own."}
    >
      {p.automation ? "Stop" : "Start"}
    </button>
  );
}

function List({ onOpen, onDesign }: { onOpen(id: string): void; onDesign(): void }) {
  const list = useCall<Pipeline[]>("pipeline.list", {}, ["config.changed", "app.ready"]);
  const workers = useCall<Worker[]>("worker.list", {}, ["config.changed", "app.ready"]);
  const grid = useCall<WorkGrid>("work.grid", {});
  const graph = useCall<FlowGraph>("flow.graph", {}, LIVE);
  const [adding, setAdding] = useState(false);
  const [importing, setImporting] = useState(false);
  const act = useAction();
  const project = useProject();
  const nav = useNav();
  if (list.error) return <Err error={list.error} />;
  if (!list.data) return <Loading />;
  const rows = new Map((grid.data?.rows ?? []).map((r) => [r.pipeline, r]));
  // One project's pipelines when one is chosen; with all of them, a column says which each is in.
  const shown = project.id ? list.data.filter((p) => p.project === project.id) : list.data;
  const column = !project.id && project.projects.length > 0;
  const pname = (id?: string) => project.projects.find((x) => x.id === id)?.name;
  return (
    <div className="stack">
      <section className="card">
        <div className="row">
          <h2 style={{ margin: 0 }}>Pipelines</h2>
          <span className="grow" />
          {project.id && (
            <>
              <span className="dim small" data-testid="project-showing">
                Showing {project.name}
              </span>
              <button className="ghost" onClick={() => (project.set(null), nav.go("pipelines"))} data-testid="project-scope">
                Show all projects
              </button>
            </>
          )}
        </div>
        <Err error={act.error} />
        {!shown.length ? (
          <Empty>
            {project.id && list.data.length
              ? `No pipelines in ${project.name} yet. Make one below, or set the project on a pipeline's page.`
              : "No pipelines yet. Start from a template below, or design one by talking it through."}
          </Empty>
        ) : (
          <table className="list pl-list" data-testid="pipeline-list">
            <thead>
              <tr>
                <th>Name</th>
                {column && <th>Project</th>}
                <th>State</th>
                <th className="num">Active</th>
                <th>
                  <span className="dim small">Start or stop</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {shown.map((p) => {
                const r = rows.get(p.id);
                const cells = r ? Object.values(r.cells) : [];
                const active = cells.reduce((a, c) => a + c.count, 0) - (r?.cells.failed.count ?? 0);
                const failed = r?.cells.failed.count ?? 0;
                const needs = r?.cells.needs_you?.count ?? 0;
                const held = heldBy(p, workers.data ?? [], graph.data);
                return (
                  <tr key={p.id} data-testid={`pipeline-row-${p.id}`}>
                    <td>
                      <button className="link" onClick={() => onOpen(p.id)}>
                        {p.name}
                      </button>{" "}
                      <span className="dim small mono">{p.id}</span>
                      {held.length > 0 && <HeldWarnings p={p} workers={workers.data ?? []} graph={graph.data} compact onChanged={() => void graph.reload()} />}
                    </td>
                    {column && <td data-testid={`pipeline-project-${p.id}`}>{pname(p.project) ?? <span className="dim">none</span>}</td>}
                    <td>
                      <span className={cls("pl-state", p.automation && "on")} data-testid={`pipeline-state-${p.id}`}>
                        {p.automation ? "Running" : "Stopped"}
                      </span>
                      {held.length > 0 && <span className="warn-text small">, {heldSummary(held)}</span>}
                      {needs > 0 && <span className="warn-text small"> · {needs} need{needs === 1 ? "s" : ""} you</span>}
                      {failed > 0 && <span className="bad small"> · {failed} failed</span>}
                    </td>
                    <td className="num">{active}</td>
                    <td className="act">
                      <StartStop p={p} busy={act.busy} onToggle={(on) => void act.run(() => call("pipeline.automation", { id: p.id, on })).then(() => list.reload())} />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </section>
      <section className="card" data-testid="pipeline-new">
        <h2>New pipeline</h2>
        <p className="dim" style={{ marginTop: 0 }}>
          Every new pipeline arrives stopped, and so do its workers. Review it in the Flow editor, try it on a sample, then press Start.
          {project.name && <span data-testid="pipeline-new-project"> It will be added to {project.name}.</span>}
        </p>
        <div className="pl-new">
          <button onClick={onDesign} title="Talk it through with your AI provider; it writes a draft file you import. AI is used only while you chat.">
            Design a pipeline…
          </button>
          <button onClick={() => setAdding(true)} title="An empty pipeline with a triage worker you already have.">
            Start empty…
          </button>
          <button onClick={() => setImporting(true)} title="A pipeline file written by Night Shift (File tab, or the designer).">
            Import a file…
          </button>
        </div>
        <Templates onMade={onOpen} />
      </section>
      {adding && <NewPipeline onClose={() => setAdding(false)} onMade={onOpen} />}
      {importing && (
        <Modal title="Import a pipeline file" onClose={() => setImporting(false)} wide>
          <ImportBox onMade={(id) => (setImporting(false), onOpen(id))} />
        </Modal>
      )}
    </div>
  );
}

function NewPipeline({ onClose, onMade }: { onClose(): void; onMade(id: string): void }) {
  const workers = useCall<Worker[]>("worker.list", {}, ["config.changed"]);
  const [id, setId] = useState("");
  const [name, setName] = useState("");
  const [triage, setTriage] = useState("");
  const act = useAction();
  const project = useProject();
  const triages = (workers.data ?? []).filter((w) => w.role === "triage");
  return (
    <Modal title="New empty pipeline" onClose={onClose}>
      <p className="dim small">
        It arrives stopped, with no intake and no routes; add them in its Flow and Steps tabs, then press Start.{project.name ? ` It will be added to ${project.name}.` : ""}
      </p>
      <Field label="Id" help="Lower-case letters, digits and dashes.">
        <input value={id} onChange={(e) => setId(e.target.value)} />
      </Field>
      <Field label="Name">
        <input value={name} onChange={(e) => setName(e.target.value)} />
      </Field>
      <Field label="Triage worker" help={triages.length ? undefined : "Add a triage worker first (Settings → Workers), or use a template."}>
        <select value={triage} onChange={(e) => setTriage(e.target.value)}>
          <option value="">Choose…</option>
          <WorkerOptions ws={triages} project={project.id ?? undefined} />
        </select>
      </Field>
      <Err error={act.error} />
      <div className="row">
        <span className="grow" />
        <button onClick={onClose}>Cancel</button>
        <button
          className="primary"
          disabled={act.busy || !id || !name || !triage}
          onClick={() => void act.run(() => call<Pipeline>("pipeline.put", { config: { id, name, triage, automation: false, ...(project.id ? { project: project.id } : {}) } })).then((r) => r && (onClose(), onMade(r.id)))}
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
    <>
      <h3>Start from a template</h3>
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
    </>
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
  const project = useProject();
  // Made, but not all of it could be put in the project: say so and still open it.
  const [made, setMade] = useState<string | null>(null);
  // The template command takes no project, so what it made is put in the chosen one right after.
  const make = async () => {
    const r = await call<{ pipelines: { id: string }[]; workers: { id: string }[] }>("template.apply", { template: t.id, id, values });
    const first = r.pipelines[0]?.id;
    if (project.id) {
      try {
        await putInProject(project.id, { pipelines: r.pipelines.map((x) => x.id), workers: r.workers.map((x) => x.id) });
      } catch (err) {
        setMade(first ?? "");
        throw new Error(`It was made, but couldn't all be added to ${project.name}: ${(err as Error).message}`);
      }
    }
    onClose();
    if (first) onMade(first);
  };
  return (
    <Modal title={t.title} onClose={onClose}>
      <p className="dim">{t.description}</p>
      <Field label="Id prefix" help="Every connector, worker and pipeline it makes starts with this.">
        <input value={id} onChange={(e) => setId(e.target.value)} />
      </Field>
      <SchemaForm schema={templateSchema(t)} value={values} onChange={(v) => setValues((v ?? {}) as Record<string, unknown>)} />
      <p className="dim small">
        It arrives stopped, and its workers are set to Manual: review it, set the workers to Automatic, then press Start.{project.name ? ` It will be added to ${project.name}.` : ""}
      </p>
      <Err error={act.error} />
      <div className="row">
        <span className="grow" />
        {made !== null ? (
          <button className="primary" onClick={() => (onClose(), made && onMade(made))}>
            {made ? "Open it" : "Close"}
          </button>
        ) : (
          <>
            <button onClick={onClose}>Cancel</button>
            <button className="primary" disabled={act.busy || !id} onClick={() => void act.run(make)}>
              Make it
            </button>
          </>
        )}
      </div>
    </Modal>
  );
}

// ───────────────────────── editor ─────────────────────────

type PageTab = "flow" | "steps" | "file";
const PAGE_TABS: { id: PageTab; label: string }[] = [
  { id: "flow", label: "Flow" },
  { id: "steps", label: "Steps" },
  { id: "file", label: "File" },
];

/**
 * What the pipeline uses of its connectors (for GitHub: which repos), one form per connector whose
 * type has something to choose. A connector is only the connection; the pipeline says where in it
 * to work, and its workers reach nothing else. Part of the draft.
 */
function Uses({ p, set, ws, cs }: { p: Pipeline; set(patch: Partial<Pipeline>): void; ws: Worker[]; cs: Connector[] }) {
  const mods = useCall<{ types: { kind: string; name: string; pipelineSchema?: JsonSchema | null }[] }>("module.list", {}, []);
  // The connectors it watches, and the ones its workers may use.
  const named = namedWorkers(p);
  const touched = new Set([...p.intake.map((i) => i.connector), ...ws.filter((w) => named.includes(w.id)).flatMap((w) => w.grants.map((g) => g.connector)), ...Object.keys(p.uses ?? {})]);
  const rows = cs
    .filter((c) => touched.has(c.id))
    .map((c) => ({ c, schema: mods.data?.types.find((t) => t.kind === "connector" && t.name === c.type)?.pipelineSchema ?? null }))
    .filter((x): x is { c: Connector; schema: JsonSchema } => !!x.schema?.properties);
  if (!rows.length) return null;
  return (
    <section className="card" data-testid="pipeline-uses">
      {rows.map(({ c, schema }) => (
        <div key={c.id} data-testid={`pipeline-uses-${c.id}`}>
          <h2>
            {schema.title ?? c.name} <span className="dim small">through {c.name}</span>
          </h2>
          <p className="dim small">{c.name} is only the connection. What this pipeline works in is set here; its workers can't reach anything else. Part of the draft: press Apply to save it.</p>
          <SchemaForm
            schema={schema}
            value={(p.uses?.[c.id] as Record<string, unknown> | undefined) ?? {}}
            onChange={(v) => {
              const { [c.id]: _was, ...rest } = p.uses ?? {};
              const empty = !v || Object.values(v as Record<string, unknown>).every((x) => x === undefined || (Array.isArray(x) && !x.length));
              set({ uses: empty ? rest : { ...rest, [c.id]: v } });
            }}
          />
        </div>
      ))}
    </section>
  );
}

/** What a draft changes, in a few words: "1 route and 2 notices". */
function draftText(p: Pipeline, saved: Pipeline): string {
  // An edited entry counts once, not as one added and one removed.
  const diff = (a: unknown[], b: unknown[]) => {
    const was = b.map((x) => JSON.stringify(x));
    const now = a.map((x) => JSON.stringify(x));
    return Math.max(now.filter((x) => !was.includes(x)).length, was.filter((x) => !now.includes(x)).length);
  };
  const routes = diff(p.routes, saved.routes);
  const notices = diff(p.notify, saved.notify);
  const { routes: _r, notify: _n, ...rest } = p;
  const { routes: _sr, notify: _sn, ...restSaved } = saved;
  const other = JSON.stringify(rest) !== JSON.stringify(restSaved);
  const bits = [routes && `${routes} route${routes > 1 ? "s" : ""}`, notices && `${notices} notice${notices > 1 ? "s" : ""}`, other && "other settings"].filter(Boolean) as string[];
  return bits.length <= 1 ? (bits[0] ?? "changes") : `${bits.slice(0, -1).join(", ")} and ${bits.at(-1)}`;
}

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
  const graph = useCall<FlowGraph>("flow.graph", {}, LIVE, 60_000);
  const [p, setP] = useState<Pipeline | null>(null);
  const [tab, setTab] = useState<PageTab>("flow");
  const [step, setStep] = useState<Step>("watch");
  const [trying, setTrying] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const active = useCall<{ id: number }[]>(confirm ? "work.list" : null, { pipeline: id, active: true, limit: 500 });
  const act = useAction();
  const project = useProject();
  const nav = useNav();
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
  const saved = loaded.data!;
  const dirty = JSON.stringify(p) !== JSON.stringify(saved);
  const set = (patch: Partial<Pipeline>) => setP({ ...p, ...patch });
  // Start and Stop act at once and are never part of the draft.
  const toggle = (on: boolean) =>
    void act.run(() => call<{ automation: boolean }>("pipeline.automation", { id: p.id, on })).then((r) => {
      if (!r) return;
      loaded.setData({ ...saved, automation: r.automation });
      setP({ ...p, automation: r.automation });
    });
  const apply = () =>
    void act.run(() => call<Pipeline>("pipeline.put", { config: p }), "Applied.").then((r) => {
      if (!r) return;
      loaded.setData(r);
      setP(r);
    });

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
    <div className="stack" data-testid="pipeline-page">
      <section className="card">
        <div className="pl-head">
          <button onClick={onBack}>← Pipelines</button>
          <h2>{p.name}</h2>
          <span className="dim small mono">{p.id}</span>
          {p.project && (
            <span className="badge" data-testid="pipeline-project-name" title="The project this pipeline is in">
              {project.projects.find((x) => x.id === p.project)?.name ?? p.project}
            </span>
          )}
          <span className={cls("pl-state", p.automation && "on")} data-testid="pipeline-state">
            {p.automation ? "Running" : "Stopped"}
          </span>
          <StartStop p={p} busy={act.busy} onToggle={toggle} />
          <span className="grow" />
          {project.projects.length > 0 || p.project ? (
            <label className="pl-project" title="Part of the draft: press Apply to save it. Its project's workers and the shared ones are offered first in the Flow editor.">
              <span className="dim small">Project</span>
              <select value={p.project ?? ""} onChange={(e) => set({ project: e.target.value || undefined })} data-testid="pipeline-project">
                <option value="">No project</option>
                {p.project && !project.projects.some((x) => x.id === p.project) && <option value={p.project}>{p.project}</option>}
                {project.projects.map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.name}
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <button className="link" disabled={dirty} title={dirty ? "Apply or discard the draft first: leaving this page drops it." : "Projects group pipelines and workers."} onClick={() => nav.go("settings", { tab: "projects" })} data-testid="pipeline-add-project">
              Add a project…
            </button>
          )}
          <button onClick={() => setTrying(true)} title={dirty ? "Tries the applied pipeline, not your draft." : undefined}>
            Try it…
          </button>
          <button className="danger" disabled={act.busy} onClick={() => setConfirm(true)}>
            Remove…
          </button>
        </div>
        <p className="pl-note" style={{ marginTop: 8 }}>
          {p.automation
            ? "Running: new work is watched for and every step starts on its own. A worker set to Manual shows below as the reason work is waiting."
            : "Stopped: nothing is watched and no step starts on its own. Review it, then press Start."}
        </p>
        {p.automation && (
          <div style={{ marginTop: 8 }}>
            <HeldWarnings p={saved} workers={ws} graph={graph.data} onChanged={() => void graph.reload()} />
          </div>
        )}
      </section>

      <div className="pl-bar">
        <div className="pl-tabs" role="tablist" aria-label="Pipeline views">
          {PAGE_TABS.map((t) => (
            <button key={t.id} role="tab" aria-selected={tab === t.id} onClick={() => setTab(t.id)} data-testid={`pipeline-tab-${t.id}`}>
              {t.label}
            </button>
          ))}
        </div>
        <span className="grow" />
        {dirty && <span className="pl-draft" data-testid="pipeline-draft">Draft: {draftText(p, saved)} not applied</span>}
        {act.done && !dirty && <span className="ok-text small">{act.done}</span>}
        <button disabled={!dirty || act.busy} onClick={() => setP(saved)} data-testid="pipeline-discard">
          Discard
        </button>
        <button className="primary" disabled={!dirty || act.busy} onClick={apply} data-testid="pipeline-apply">
          Apply
        </button>
      </div>
      <Err error={act.error} />
      <Uses p={p} set={set} ws={ws} cs={cs} />

      {tab === "flow" && (
        <section className="card">
          <FlowTab p={p} saved={saved} set={set} ws={ws} cs={cs} graph={graph.data} dirty={dirty} />
        </section>
      )}

      {tab === "steps" && (
        <>
          <section className="card">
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
        </>
      )}

      {tab === "file" && (
        <>
          <section className="card">
            <h2>{p.name} as a file</h2>
            <ExportView id={p.id} dirty={dirty} />
          </section>
          <section className="card">
            <h2>Import a file as a new pipeline</h2>
            <ImportBox />
          </section>
        </>
      )}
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
          <WorkerOptions ws={triages} project={p.project} />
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
                <WorkerSelect value={r.builder} onChange={(v) => upd(i, { builder: v })} ws={ws} role="builder" none="Any that accepts it" project={p.project} />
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
          <WorkerSelect value={r.outlet} onChange={(v) => updR(i, { outlet: v })} ws={ws} role="outlet" none="Any that handles it" project={p.project} />
        </div>
      ))}
      <h3>Notices for the whole pipeline</h3>
      <p className="dim small">
        Sent when any work in this pipeline reaches a stage, through any connector tool. Input may use {"{{id}}, {{title}}, {{stage}}, {{outcome}}, {{reason}}, {{url}}, {{pipeline}}"}. A notice about one step (one worker) is set on its card in the Flow tab
        {p.notify.some((n) => n.worker) ? `; this pipeline has ${p.notify.filter((n) => n.worker).length} there` : ""}.
      </p>
      <div className="list-rows">
        {p.notify.map((n, i) =>
          n.worker ? null : (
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
          ),
        )}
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
          <WorkerSelect value={r.monitor} onChange={(v) => updR(i, { monitor: v })} ws={ws} role="monitor" none="Any that handles it" project={p.project} />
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
