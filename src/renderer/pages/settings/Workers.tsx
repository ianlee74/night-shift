import { useEffect, useState } from "react";
import { Empty, Err, Field, Loading, Modal, ModelOverrides, SchemaForm, Toggle, type Choice, type ModelsByProvider } from "../../components";
import { call, cls, useAction, useCall, useNav, useProject } from "../../lib";
import type { Connector } from "./Connectors";
import { lineDiff } from "../../../shared/diff";
import { freeId, Secrets, Split, useModules, type ModuleType } from "./shared";
import "./settings.css";

/**
 * Workers: add from a module's preset, then how it starts work (Automatic, or Manual: every item
 * waits for "Start now", meant for testing), its schema form, grants, what it accepts, provider,
 * cap, interval and model overrides. A worker that can both read the open web and
 * write anywhere is flagged: text from a web page could steer its writes. A worker belongs to one
 * project or is shared by all of them; the list follows the project chosen in the switcher.
 */

export interface Worker {
  id: string;
  name: string;
  role: "triage" | "builder" | "outlet" | "monitor";
  module: string;
  config: unknown;
  provider?: string;
  grants: { connector: string; access: "read" | "write" }[];
  accepts: { type: string; target?: string; description?: string }[];
  automation: boolean;
  enabled: boolean;
  cap: number;
  priority: number;
  intervalSec: number;
  models?: Record<string, Choice[]>;
  verify?: VerifySetting;
  /** Prompts read from a file instead of the config, by prompt key. */
  promptFiles?: Record<string, string>;
  /** The project it belongs to; left out for a worker every project shares. */
  project?: string;
}
interface VerifySetting {
  mode: "off" | "always" | "when";
  when: string;
  checklist: string;
  preview?: { command: string; args: string[] };
}
interface Preset {
  module: string;
  role: Worker["role"];
  moduleTitle: string;
  name: string;
  title: string;
  description?: string;
  config: unknown;
  accepts?: Worker["accepts"];
}
interface Provider {
  id: string;
  name: string;
  type: string;
  isDefault: boolean;
}

/** The connector type that reaches the open web (search and page reads). */
const WEB_TYPES = new Set(["web-search"]);

/** True when a worker has a web-search grant and any write grant. */
export function webAndWrite(w: Pick<Worker, "grants">, connectors: Connector[]) {
  const type = (id: string) => connectors.find((c) => c.id === id)?.type;
  return w.grants.some((g) => WEB_TYPES.has(type(g.connector) ?? "")) && w.grants.some((g) => g.access === "write");
}

export function WebWriteBadge() {
  return (
    <span className="badge amber" title="This worker can read the open web and also write. Text on a web page could try to steer what it writes; keep its writes behind approvals, or split it into two workers.">
      web + write
    </span>
  );
}

export function WorkersTab({ initial }: { initial?: string }) {
  const list = useCall<Worker[]>("worker.list", {}, ["config.changed", "app.ready"]);
  const connectors = useCall<Connector[]>("connector.list", {}, ["config.changed"]);
  const mods = useModules();
  const [sel, setSel] = useState<string | null>(initial ?? null);
  const [draft, setDraft] = useState<Worker | null>(null);
  const [adding, setAdding] = useState(false);
  // Unsaved edits in the open worker: leaving the page would drop them.
  const [editing, setEditing] = useState(false);
  const project = useProject();
  const nav = useNav();
  if (list.error) return <Err error={list.error} />;
  if (!list.data) return <Loading />;
  const cs = connectors.data ?? [];
  const current = draft ?? list.data.find((w) => w.id === sel) ?? null;
  // With a project chosen: its workers and the shared ones (and the open one, wherever it is).
  const shown = project.id ? list.data.filter((w) => !w.project || w.project === project.id || w.id === sel) : list.data;
  const hidden = list.data.length - shown.length;
  const pname = (id: string) => project.projects.find((x) => x.id === id)?.name ?? id;
  const byRole = (["triage", "builder", "outlet", "monitor"] as const).map((r) => ({ r, ws: shown.filter((w) => w.role === r) }));
  return (
    <Split
      list={
        <>
          <button className="primary" onClick={() => setAdding(true)}>
            Add worker…
          </button>
          {project.id && (
            <div className="set-scope">
              <span className="dim small" data-testid="project-showing">
                Showing {project.name} and shared workers{hidden ? ` (${hidden} in other projects)` : ""}
              </span>
              {/* The shell opens the page again when the project changes: come back to this tab and worker. */}
              <button
                className="ghost"
                disabled={!!draft || editing}
                title={draft || editing ? "Save the worker first: this opens the page again and would drop your changes." : undefined}
                onClick={() => (project.set(null), nav.go("settings", sel ? { tab: "workers", id: sel } : { tab: "workers" }))}
                data-testid="project-scope"
              >
                Show all projects
              </button>
            </div>
          )}
          {byRole.map(({ r, ws }) =>
            ws.length ? (
              <div key={r}>
                <h3 className="dim small">{r}</h3>
                <ul className="pick-list">
                  {ws.map((w) => (
                    <li key={w.id}>
                      <button className={cls("pick", w.id === current?.id && !draft && "on")} onClick={() => (setDraft(null), setSel(w.id))}>
                        <b>{w.name}</b>
                        <span className="dim small mono">
                          {w.module}
                          {!w.enabled ? " · off" : ""}
                        </span>
                        {w.enabled && !w.automation && (
                          <span className="badge amber" data-testid={`worker-manual-${w.id}`} title="Manual: every item waits for you to press Start now on it, even while its pipeline is running.">
                            Manual
                          </span>
                        )}
                        {w.project && (
                          <span className="badge" data-testid={`worker-project-${w.id}`} title="The project this worker belongs to">
                            {pname(w.project)}
                          </span>
                        )}
                        {webAndWrite(w, cs) && <WebWriteBadge />}
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null,
          )}
        </>
      }
    >
      {current ? (
        <WorkerEditor
          key={draft ? `new:${draft.id}` : current.id}
          w={current}
          isNew={!!draft}
          type={mods.data?.types.find((t) => t.kind === "worker" && t.name === current.module)}
          connectors={cs}
          onDirty={setEditing}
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
        <Empty>Choose a worker, or add one. Workers do the steps: triage understands new items, builders do the work, outlets deliver it and monitors follow up.</Empty>
      )}
      {adding && (
        <AddWorker
          types={(mods.data?.types ?? []).filter((t) => t.kind === "worker")}
          taken={list.data.map((w) => w.id)}
          onClose={() => setAdding(false)}
          onPick={(w) => {
            // A new worker starts in the chosen project.
            setDraft(project.id ? { ...w, project: project.id } : w);
            setAdding(false);
          }}
        />
      )}
    </Split>
  );
}

function blank(id: string, name: string, role: Worker["role"], module: string, config: unknown = {}, accepts: Worker["accepts"] = []): Worker {
  return { id, name, role, module, config, grants: [], accepts, automation: false, enabled: true, cap: 1, priority: 0, intervalSec: 300 };
}

function AddWorker({ types, taken, onClose, onPick }: { types: ModuleType[]; taken: string[]; onClose(): void; onPick(w: Worker): void }) {
  const presets = useCall<Preset[]>("worker.presets", {}, []);
  return (
    <Modal title="Add a worker" onClose={onClose} wide>
      <h3>From a preset</h3>
      <Err error={presets.error} />
      <div className="gallery">
        {(presets.data ?? []).map((p) => (
          <button key={`${p.module}:${p.name}`} className="tile" onClick={() => onPick(blank(freeId(p.name, taken), p.title, p.role, p.module, p.config, p.accepts ?? []))}>
            <b>{p.title}</b>
            <span className="dim small">
              {p.role} · {p.moduleTitle}
            </span>
            {p.description && <span className="dim small">{p.description}</span>}
          </button>
        ))}
      </div>
      <h3>Blank, from a module</h3>
      <div className="gallery">
        {types.map((t) => (
          <button key={t.name} className="tile" onClick={() => onPick(blank(freeId(t.name, taken), t.title, t.role ?? "builder", t.name))}>
            <b>{t.title}</b>
            <span className="dim small">
              {t.role} · {t.name}
            </span>
          </button>
        ))}
      </div>
    </Modal>
  );
}

function WorkerEditor({ w, isNew, type, connectors, onSaved, onRemoved, onCancel, onDirty }: { w: Worker; isNew: boolean; type?: ModuleType; connectors: Connector[]; onSaved(id: string): void; onRemoved(): void; onCancel(): void; onDirty?(dirty: boolean): void }) {
  const [v, setV] = useState(w);
  const act = useAction();
  const [confirm, setConfirm] = useState(false);
  const providers = useCall<Provider[]>("provider.list", {}, ["config.changed"]);
  const models = useCall<ModelsByProvider>("models.list", {}, []);
  const routing = useCall<{ tasks: string[] }>("models.routing", {}, []);
  useEffect(() => setV(w), [w]);
  const dirty = isNew || JSON.stringify(v) !== JSON.stringify(w);
  useEffect(() => {
    onDirty?.(dirty);
    return () => onDirty?.(false);
  }, [dirty, onDirty]);
  const set = (patch: Partial<Worker>) => setV({ ...v, ...patch });
  const updG = (i: number, patch: Partial<Worker["grants"][number]>) => set({ grants: v.grants.map((g, j) => (j === i ? { ...g, ...patch } : g)) });
  const updA = (i: number, patch: Partial<Worker["accepts"][number]>) => set({ accepts: v.accepts.map((a, j) => (j === i ? { ...a, ...patch } : a)) });
  const risky = webAndWrite(v, connectors);
  const project = useProject();
  return (
    <div className="stack">
      <section className="card">
        <div className="row">
          <h2 style={{ margin: 0 }}>{isNew ? `New ${v.role}` : w.name}</h2>
          <span className="badge">{v.role}</span>
          <span className="dim small mono">{v.module}</span>
          {risky && <WebWriteBadge />}
          <span className="grow" />
          {isNew ? (
            <button onClick={onCancel}>Cancel</button>
          ) : (
            <button className="danger" onClick={() => setConfirm(true)}>
              Remove…
            </button>
          )}
          <button className="primary" disabled={!dirty || act.busy} onClick={() => void act.run(() => call<Worker>("worker.put", { config: v }), "Saved.").then((r) => r && onSaved(r.id))}>
            Save
          </button>
        </div>
        <Err error={act.error} />
        {act.done && !dirty && <p className="ok-text small">{act.done}</p>}
        {risky && (
          <p className="warn-box">
            This worker can read the open web (a web-search connector) and also has write access. Text on a web page could try to steer what it writes. Keep its writes behind approvals, or
            split the research and the writing into two workers.
          </p>
        )}
        {!type && <p className="warn-box">The "{v.module}" module isn't installed (a folder module that isn't trusted yet?).</p>}
        {type?.description && <p className="dim">{type.description}</p>}
        <div className="row">
          <Field label="Id">
            <input className="mono" value={v.id} disabled={!isNew} onChange={(e) => set({ id: e.target.value })} />
          </Field>
          <Field label="Name">
            <input value={v.name} onChange={(e) => set({ name: e.target.value })} />
          </Field>
          {(project.projects.length > 0 || v.project) && (
            <Field label="Project" help="Its project's pipelines offer it first; a shared worker is offered to every project.">
              <select value={v.project ?? ""} onChange={(e) => set({ project: e.target.value || undefined })} data-testid="worker-project">
                <option value="">Shared by every project</option>
                {v.project && !project.projects.some((x) => x.id === v.project) && <option value={v.project}>{v.project}</option>}
                {project.projects.map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.name}
                  </option>
                ))}
              </select>
            </Field>
          )}
          <Toggle on={v.enabled} onChange={(on) => set({ enabled: on })} label="Enabled" />
        </div>
        <div className="set-mode">
          <span className="field-label" id="worker-mode-label">
            Starts work
          </span>
          <div className="row">
            <div className="set-seg" role="radiogroup" aria-labelledby="worker-mode-label">
              <button type="button" role="radio" aria-checked={v.automation} data-testid="worker-mode-auto" onClick={() => set({ automation: true })}>
                Automatic
              </button>
              <button type="button" role="radio" aria-checked={!v.automation} className="manual" data-testid="worker-mode-manual" onClick={() => set({ automation: false })}>
                Manual
              </button>
            </div>
            {v.automation !== w.automation && !isNew && <span className="dim small">Save to apply.</span>}
          </div>
          <span className="dim small" data-testid="worker-mode-help">
            {v.automation
              ? "Automatic: it starts each item by itself while its pipeline is running."
              : "Manual: it holds every item until you press Start now on it, even while the pipeline is running. Useful while you test a new pipeline."}
          </span>
        </div>
        <div className="row">
          <Field label="Provider">
            <select value={v.provider ?? ""} onChange={(e) => set({ provider: e.target.value || undefined })}>
              <option value="">The default provider</option>
              {(providers.data ?? []).map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </Field>
          <Field label="At once (cap)">
            <input type="number" min={1} max={50} value={v.cap} onChange={(e) => set({ cap: Math.max(1, Number(e.target.value) || 1) })} />
          </Field>
          <Field label="Priority" help="Higher wins when several builders accept the same work.">
            <input type="number" value={v.priority} onChange={(e) => set({ priority: Number(e.target.value) || 0 })} />
          </Field>
          {v.role === "monitor" && (
            <Field label="Check every (seconds)">
              <input type="number" min={5} value={v.intervalSec} onChange={(e) => set({ intervalSec: Math.max(5, Number(e.target.value) || 300) })} />
            </Field>
          )}
        </div>
      </section>

      <section className="card">
        <h2>Settings</h2>
        <SchemaForm schema={type?.schema} value={v.config} onChange={(config) => set({ config })} />
      </section>

      {((type?.prompts?.length ?? 0) > 0 || (v.verify?.mode === "when" && v.verify.when)) && (
        <PromptsEditor w={v} saved={w} isNew={isNew} keys={type?.prompts ?? []} onChange={(promptFiles) => set({ promptFiles })} onReverted={() => onSaved(w.id)} />
      )}

      <section className="card">
        <h2>Grants</h2>
        <p className="dim small">The connectors this worker may use. Read lets it look; write lets it change things there directly. A write waits for your approval only where the worker's own settings ask for one (e.g. a pull request outlet's "Ask me first").</p>
        {v.grants.map((g, i) => (
          <div key={i} className="row">
            <select aria-label="Connector" value={g.connector} onChange={(e) => updG(i, { connector: e.target.value })}>
              {!connectors.some((c) => c.id === g.connector) && <option value={g.connector}>{g.connector}</option>}
              {connectors.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name} ({c.type})
                </option>
              ))}
            </select>
            <select aria-label="Access" value={g.access} onChange={(e) => updG(i, { access: e.target.value as "read" | "write" })}>
              <option value="read">read</option>
              <option value="write">write</option>
            </select>
            <button className="ghost" onClick={() => set({ grants: v.grants.filter((_, j) => j !== i) })}>
              Remove
            </button>
          </div>
        ))}
        <button disabled={!connectors.length} onClick={() => set({ grants: [...v.grants, { connector: connectors[0]!.id, access: "read" }] })}>
          Add grant
        </button>
      </section>

      {v.role === "builder" && <VerifyEditor v={v.verify} onChange={(verify) => set({ verify })} />}

      {v.role !== "triage" && (
        <section className="card">
          <h2>{v.role === "builder" ? "Kinds of work it takes" : "Kinds of result it handles"}</h2>
          {v.accepts.map((a, i) => (
            <div key={i} className="row">
              <input aria-label="Kind" placeholder="kind" value={a.type} onChange={(e) => updA(i, { type: e.target.value })} />
              <input aria-label="Target" placeholder="target (optional)" value={a.target ?? ""} onChange={(e) => updA(i, { target: e.target.value || undefined })} />
              <input aria-label="Description" className="grow" placeholder="what it is, in plain words" value={a.description ?? ""} onChange={(e) => updA(i, { description: e.target.value || undefined })} />
              <button className="ghost" onClick={() => set({ accepts: v.accepts.filter((_, j) => j !== i) })}>
                Remove
              </button>
            </div>
          ))}
          <button onClick={() => set({ accepts: [...v.accepts, { type: "" }] })}>Add a kind</button>
        </section>
      )}

      <section className="card">
        <h2>Model choices</h2>
        <p className="dim small">These win over the pipeline's and the app's lists.</p>
        <ModelOverrides value={v.models} onChange={(m) => set({ models: m })} models={models.data} tasks={routing.data?.tasks ?? ["default"]} />
      </section>

      {!isNew && (
        <section className="card">
          <Secrets scope="worker" id={w.id} names={type?.secrets ?? []} help={type?.secretHelp} />
        </section>
      )}

      {confirm && (
        <Modal title={`Remove ${w.name}?`} onClose={() => setConfirm(false)}>
          <p>Pipelines and routes that name it will need another worker.</p>
          <div className="row">
            <span className="grow" />
            <button onClick={() => setConfirm(false)}>Keep it</button>
            <button className="primary" onClick={() => void act.run(() => call("worker.remove", { id: w.id })).then((r) => (setConfirm(false), r && onRemoved()))}>
              Remove
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}

/** Splits a command line into words; double quotes keep spaces. No shell is ever involved. */
export function splitArgs(line: string): string[] {
  const out: string[] = [];
  for (const m of line.matchAll(/"([^"]*)"|(\S+)/g)) out.push(m[1] ?? m[2]!);
  return out;
}
const joinArgs = (p?: { command: string; args: string[] }) => (p ? [p.command, ...p.args].map((a) => (/\s/.test(a) ? `"${a}"` : a)).join(" ") : "");

/** The builder's hand check: off, always, or when a rule (a plain sentence) holds for the work. */
function VerifyEditor({ v, onChange }: { v?: VerifySetting; onChange(v: VerifySetting | undefined): void }) {
  const cur: VerifySetting = v ?? { mode: "off", when: "", checklist: "" };
  const [preview, setPreview] = useState(joinArgs(cur.preview));
  const set = (p: Partial<VerifySetting>) => onChange({ ...cur, ...p });
  return (
    <section className="card">
      <h2>Your check</h2>
      <p className="dim small">Stop after the build so you can check the work by hand before it's delivered. The builder can also ask for a check on its own.</p>
      <div className="row">
        <Field label="Check by hand">
          <select value={cur.mode} onChange={(e) => set({ mode: e.target.value as VerifySetting["mode"] })}>
            <option value="off">Only when the builder asks</option>
            <option value="always">Always</option>
            <option value="when">When this is true…</option>
          </select>
        </Field>
      </div>
      {cur.mode === "when" && (
        <Field label="When" help="Plain words, checked by the decision maker before the build starts. Example: the GitHub issue has the needs-manual-verification label.">
          <input className="grow" value={cur.when} onChange={(e) => set({ when: e.target.value })} />
        </Field>
      )}
      <Field label="Checklist" help="What to check, one per line. Shown on the check card.">
        <textarea rows={3} value={cur.checklist} onChange={(e) => set({ checklist: e.target.value })} />
      </Field>
      <Field label="Preview command" help="Optional. Started on request in the work's folder, without a shell. Example: npm run dev">
        <input
          className="grow"
          value={preview}
          onChange={(e) => setPreview(e.target.value)}
          onBlur={() => {
            const a = splitArgs(preview);
            set({ preview: a.length ? { command: a[0]!, args: a.slice(1) } : undefined });
          }}
        />
      </Field>
    </section>
  );
}

interface PromptVersion {
  version: number;
  hash: string;
  text: string;
  source: string;
  at: number;
}
interface PromptInfo {
  key: string;
  file: string | null;
  text: string | null;
  current: number | null;
  versions: PromptVersion[];
}

const VERIFY_PROMPT = "verify.when";
const promptLabel = (key: string) => (key === VERIFY_PROMPT ? "Your check's rule" : key[0]!.toUpperCase() + key.slice(1));

/**
 * Where each prompt comes from (written in the app, or read from a file each time a step starts),
 * and its saved versions with a compare and a revert.
 */
function PromptsEditor({ w, saved, isNew, keys, onChange, onReverted }: { w: Worker; saved: Worker; isNew: boolean; keys: string[]; onChange(f: Record<string, string>): void; onReverted(): void }) {
  const files = w.promptFiles ?? {};
  const [history, setHistory] = useState<string | null>(null);
  const setFile = (key: string, path: string | undefined) => {
    const { [key]: _old, ...rest } = files;
    onChange(path === undefined ? rest : { ...rest, [key]: path });
  };
  const all = [...keys, ...(saved.verify?.mode === "when" && saved.verify.when ? [VERIFY_PROMPT] : [])];
  return (
    <section className="card">
      <h2>Prompts</h2>
      <p className="dim small">Each version is kept. Every AI call records which version it used.</p>
      {all.map((key) => (
        <div key={key} className="stack" style={{ gap: 4 }}>
          <div className="row">
            <strong>{promptLabel(key)}</strong>
            {key !== VERIFY_PROMPT && (
              <select aria-label={`${key} source`} value={files[key] !== undefined ? "file" : "app"} onChange={(e) => setFile(key, e.target.value === "file" ? (files[key] ?? "") : undefined)}>
                <option value="app">Written in the app</option>
                <option value="file">Read from a file</option>
              </select>
            )}
            <span className="grow" />
            {!isNew && <button onClick={() => setHistory(key)}>History…</button>}
          </div>
          {files[key] !== undefined ? (
            <Field label="File" help="Read each time a step starts (up to 256 KB). If it can't be read, the step fails and says why.">
              <input className="grow" placeholder="C:\path\to\instructions.md" value={files[key]} onChange={(e) => setFile(key, e.target.value)} />
            </Field>
          ) : (
            <p className="dim small">{key === VERIFY_PROMPT ? "Edit it under Your check." : "Edit it under Settings above."}</p>
          )}
        </div>
      ))}
      {history && <PromptHistory worker={saved} keyName={history} onClose={() => setHistory(null)} onReverted={() => (setHistory(null), onReverted())} />}
    </section>
  );
}

function PromptHistory({ worker, keyName, onClose, onReverted }: { worker: Worker; keyName: string; onClose(): void; onReverted(): void }) {
  const info = useCall<PromptInfo[]>("worker.prompts", { id: worker.id }, ["config.changed"]);
  const act = useAction();
  const p = info.data?.find((x) => x.key === keyName);
  const [pick, setPick] = useState<number | null>(null);
  const versions = p?.versions ?? [];
  const chosen = versions.find((v) => v.version === pick) ?? versions[1] ?? versions[0];
  const against = versions.find((v) => v.version === p?.current) ?? versions[0];
  return (
    <Modal wide title={`${promptLabel(keyName)}: history`} onClose={onClose}>
      {info.loading && !info.data ? (
        <Loading />
      ) : !versions.length ? (
        <Empty>No saved versions yet.</Empty>
      ) : (
        <div className="stack">
          <div className="row">
            <Field label="Compare">
              <select value={chosen?.version} onChange={(e) => setPick(Number(e.target.value))}>
                {versions.map((v) => (
                  <option key={v.version} value={v.version}>
                    v{v.version} · {new Date(v.at).toLocaleString()} · {v.source === "app" ? "app" : "file"}
                    {v.version === p?.current ? " (in use)" : ""}
                  </option>
                ))}
              </select>
            </Field>
            <span className="dim small">with v{against?.version} (in use)</span>
            <span className="grow" />
            <button className="primary" disabled={!chosen || chosen.version === p?.current || act.busy} onClick={() => void act.run(() => call("worker.prompt-revert", { id: worker.id, key: keyName, version: chosen!.version })).then((r) => r && onReverted())}>
              Use v{chosen?.version} again
            </button>
          </div>
          {chosen?.source.startsWith("file:") && <p className="dim small">Read from {chosen.source.slice(5)}. Using it again copies this text into the app.</p>}
          <Err error={act.error} />
          <LineDiff from={chosen?.text ?? ""} to={against?.text ?? ""} />
        </div>
      )}
    </Modal>
  );
}

function LineDiff({ from, to }: { from: string; to: string }) {
  const d = lineDiff(from, to);
  if (from === to) return <p className="dim small">Same text.</p>;
  return (
    <pre className="diff" style={{ maxHeight: 400, overflow: "auto", whiteSpace: "pre-wrap" }}>
      {d.map((r, k) => (
        <div key={k} className={cls(r.op === "-" && "diff-del", r.op === "+" && "diff-add")}>
          {r.op} {r.line}
        </div>
      ))}
    </pre>
  );
}
