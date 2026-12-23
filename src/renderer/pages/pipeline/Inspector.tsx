import { useEffect, useMemo, useState } from "react";
import { CheckField, Field, FieldOffers, JsonField, SchemaForm, Toggle, type JsonSchema, type ModelsByProvider } from "../../components";
import { FieldText } from "../../FieldText";
import { ToolInput, useTools } from "../../ToolInput";
import { fieldsBefore, groupLabel, type FieldOffer } from "./fields";
import { call, money, ms, useAction, useCall } from "../../lib";
import { SlackChannels } from "../settings/shared";
import { GitHubSearch } from "./GitHubSearch";
import { IntervalPicker } from "./IntervalPicker";
import { nextSlot } from "../../../shared/schedule";
import { canDisable, ERROR, flatEdges, NEEDS_YOU, offOutputs, outOf, outputsOf, STEP_KINDS, SUB_COLORS, subColor, subMembers, subsOf, type Connector, type Edge, type FunctionInfo, type Live, type Pipeline, type Rule, type Step, type Subpipeline, type Tool, type Trigger } from "./types";

/**
 * The selected step's or trigger's settings, its wiring (which step each output goes to) and, in
 * Live mode, its numbers. Every change goes to the page's draft; nothing is saved until Save.
 */

const FIELD_TYPES = ["text", "number", "boolean", "url", "list", "object", "any", "questions"] as const;

export interface InspectorCtx {
  pipeline: Pipeline;
  connectors: Connector[];
  functions: FunctionInfo[];
  querySchema(type: string): JsonSchema | null;
  /** What a connector type's items carry in `data`, field → description (from the module's itemData). */
  itemData?(type: string): Record<string, string> | null;
  /** Whether a connector type is a code host (GitHub, Azure DevOps): git workspaces check its repos out. */
  codeHost?(type: string): boolean;
  /** Whether a connector type's checks return every match, so its triggers can notice items leaving and coming back. */
  wholeResults?(type: string): boolean;
  /** Its triggers have the setting for items by people who can't write to the repo. */
  trustGate?(type: string): boolean;
  /** Whether a connector type can hide what an earlier run posted (GitHub: minimize its comments). */
  hideable?(type: string): boolean;
  /** Whether an Ask me can also ask on a connector type's items, and take replies there (GitHub). */
  answerable?(type: string): boolean;
  edit: boolean;
  /** The draft has unsaved changes. */
  dirty?: boolean;
  live: Live | null;
  setEdges(edges: Edge[]): void;
  /** Every AI provider's models (from models.list); null while loading. */
  models?: ModelsByProvider | null;
}

// ───────────── small editors ─────────────

/** A step's repo: picked from its project's repos, or typed when the project has no boundary to list them. */
function RepoInput({ value, connector, project, onChange }: { value?: string; connector: string; project?: string; onChange(repo: string | undefined): void }) {
  const p = useCall<{ workspace?: { repos: { connector: string; repo: string }[] } }>(project ? "project.show" : null, { id: project }, ["config.changed"]);
  if (!p.data?.workspace) return <input className="mono" value={value ?? ""} onChange={(e) => onChange(e.target.value || undefined)} data-testid="step-repo" />;
  const repos = p.data.workspace.repos.filter((r) => r.connector === connector).map((r) => r.repo);
  const known = value ? repos.find((r) => r.toLowerCase() === value.toLowerCase()) : undefined;
  return (
    <select className="mono" value={known ?? value ?? ""} onChange={(e) => onChange(e.target.value || undefined)} data-testid="step-repo">
      <option value="">The item's repo, else the project's first</option>
      {value && !known && <option value={value}>{value} (not in this project)</option>}
      {repos.map((r) => (
        <option key={r} value={r}>
          {r}
        </option>
      ))}
    </select>
  );
}

/** An agent build, or an AI step with connections to read, runs as an agent: it needs an agent model. */
const needsAgent = (s: Step) => (s.kind === "build" && s.mode === "agent") || (s.grants ?? []).length > 0;

/**
 * A step's model: "auto", a provider ("its default model") or "provider/model", picked from the
 * models every configured AI provider lists. Agent steps list only models tagged "agent". A value
 * saved earlier stays listed even when no provider offers it any more.
 */
/** Which models a step's Model list offers: agents, LLMs that give structured answers, or decision makers. */
type ModelUse = "agent" | "ask" | "decide";
const MODEL_FITS: Record<ModelUse, (caps: string[]) => boolean> = {
  agent: (c) => c.includes("agent"),
  // Language models: every model but decision makers that answer nothing else.
  ask: (c) => !c.includes("decide") || c.includes("ask") || c.includes("agent"),
  decide: (c) => c.includes("decide") || c.includes("ask"),
};

function ModelSelect({ value, models, use, onChange }: { value: string; models: ModelsByProvider | null | undefined; use: ModelUse; onChange(v: string): void }) {
  const groups = Object.entries(models ?? {})
    .map(([pid, p]) => ({ pid, name: p.name, ms: p.models.filter((m) => (!m.hidden || value === `${pid}/${m.id}`) && MODEL_FITS[use](m.capabilities)) }))
    .filter((g) => g.ms.length);
  const known = value === "auto" || groups.some((g) => value === g.pid || g.ms.some((m) => value === `${g.pid}/${m.id}`));
  return (
    <select className="mono" aria-label="Model" data-testid="step-model" value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="auto">Auto (the app chooses)</option>
      {!known && <option value={value}>{`${value} (saved)`}</option>}
      {groups.map((g) => (
        <optgroup key={g.pid} label={g.name}>
          <option value={g.pid}>{`${g.name}: its default model`}</option>
          {g.ms.map((m) => (
            <option key={m.id} value={`${g.pid}/${m.id}`}>
              {m.title && m.title !== m.id ? `${m.title} (${m.id})` : m.id}
            </option>
          ))}
        </optgroup>
      ))}
    </select>
  );
}

function List({ value, onChange, placeholder, testid, fields }: { value: string[]; onChange(v: string[]): void; placeholder?: string; testid?: string; fields?: { offered: FieldOffer[]; known: Set<string> } }) {
  return (
    <div className="pc-rows" data-testid={testid}>
      {value.map((v, i) => (
        <div className="pc-row" key={i}>
          {fields ? (
            <FieldText value={v} placeholder={placeholder} offers={fields.offered} known={fields.known} ariaLabel={`Item ${i + 1}`} onChange={(x) => onChange(value.map((y, j) => (j === i ? x : y)))} />
          ) : (
            <input value={v} placeholder={placeholder} onChange={(e) => onChange(value.map((x, j) => (j === i ? e.target.value : x)))} />
          )}
          <button className="ghost" aria-label="Remove" onClick={() => onChange(value.filter((_, j) => j !== i))}>
            ×
          </button>
        </div>
      ))}
      <div>
        <button className="ghost small" onClick={() => onChange([...value, ""])}>
          + Add
        </button>
      </div>
    </div>
  );
}

interface SkillInfo {
  id: string;
  name: string;
  description: string;
}

/** An agent step's plugin skills: every installed skill, or the ones ticked. */
function SkillPicker({ value, onChange }: { value: string[]; onChange(v: string[]): void }) {
  const list = useCall<{ skills: SkillInfo[] }>("plugin.list");
  const skills = list.data?.skills ?? [];
  const all = value.includes("all");
  // Picks the list doesn't show as a skill (a whole plugin, or one no longer installed) stay as written.
  const other = value.filter((v) => v !== "all" && !skills.some((k) => k.id === v));
  return (
    <div className="pc-rows" data-testid="skill-picker">
      <Toggle on={all} label="Every installed skill" onChange={(on) => onChange(on ? ["all"] : [])} />
      {!all && (
        <>
          {list.error && <span className="bad small">{list.error}</span>}
          {list.data && !skills.length && <span className="dim small">No plugin skills installed. Add a marketplace and install plugins in Settings → Plugins.</span>}
          {skills.map((k) => (
            <label key={k.id} className="toggle" title={k.description}>
              <input type="checkbox" style={{ flexShrink: 0 }} checked={value.includes(k.id)} onChange={(e) => onChange(e.target.checked ? [...value, k.id] : value.filter((v) => v !== k.id))} />
              <span className="mono">{k.name}</span>
              {k.description && <span className="dim small"> {k.description.length > 90 ? `${k.description.slice(0, 87)}...` : k.description}</span>}
            </label>
          ))}
          {other.map((v) => (
            <div className="pc-row" key={v}>
              <span className="mono">{v}</span>
              <button className="ghost" aria-label="Remove" onClick={() => onChange(value.filter((x) => x !== v))}>
                ×
              </button>
            </div>
          ))}
        </>
      )}
    </div>
  );
}

function Rules({ value, onChange }: { value: Rule[]; onChange(v: Rule[]): void }) {
  return (
    <div className="pc-rows">
      {value.map((r, i) => (
        <div className="pc-row" key={i}>
          <input className="mono" value={r.if} placeholder="severity in ['high', 'critical']" onChange={(e) => onChange(value.map((x, j) => (j === i ? { ...x, if: e.target.value } : x)))} />
          <span className="dim small">→</span>
          <input value={r.then} placeholder="output" style={{ maxWidth: 110 }} onChange={(e) => onChange(value.map((x, j) => (j === i ? { ...x, then: e.target.value } : x)))} />
          <button className="ghost" aria-label="Remove rule" onClick={() => onChange(value.filter((_, j) => j !== i))}>
            ×
          </button>
        </div>
      ))}
      <div>
        <button className="ghost small" onClick={() => onChange([...value, { if: "", then: "" }])}>
          + Add rule
        </button>
      </div>
    </div>
  );
}

/**
 * What a rule can read about an item: its own fields, and the `data` its triggers' connections
 * bring (e.g. a GitHub issue's labels), so one trigger can take everything in and a rule sorts it.
 */
function FieldsHere({ fields }: { fields: FieldOffer[] }) {
  const groups = (["item", "trigger", "step"] as const).map((g) => ({ g, rows: fields.filter((o) => o.group === g) })).filter((x) => x.rows.length);
  return (
    <details className="pc-more small" data-testid="item-fields">
      <summary>Fields at this step</summary>
      <p className="dim" style={{ margin: "4px 0" }}>
        What an item can carry when it gets here, by where each field comes from. A field only some paths write may be empty. Rules use the bare name; text boxes use <span className="mono">{"{{name}}"}</span>.
      </p>
      {groups.map(({ g, rows }) => (
        <div key={g}>
          <div className="dim" style={{ marginTop: 4, fontWeight: 600 }}>
            {groupLabel(g)}
          </div>
          {rows.map((o) => (
            <div key={o.name}>
              <span className="mono">{o.name}</span> <span className="dim">{o.hint}</span>
            </div>
          ))}
        </div>
      ))}
      {fields.some((o) => o.name === "data.labels") && (
        <p className="dim" style={{ margin: "4px 0" }}>
          E.g. <span className="mono">data.labels contains 'confirm-intent'</span>
        </p>
      )}
    </details>
  );
}

/** The fields that can exist when a step runs, with where each comes from (see fields.ts). */
function useFieldsBefore(ctx: InspectorCtx, stepId: string) {
  return useMemo(
    () => fieldsBefore(ctx.pipeline, stepId, (ty) => ctx.itemData?.(ty) ?? null, (id) => ctx.connectors.find((c) => c.id === id)?.type),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [ctx.pipeline, ctx.connectors, stepId],
  );
}

/** Fields a step writes: name and type (a list of choices is an enum). */
function Writes({ value, onChange }: { value: Record<string, unknown>; onChange(v: Record<string, unknown>): void }) {
  const rows = Object.entries(value);
  const set = (i: number, name: string, type: unknown) => onChange(Object.fromEntries(rows.map(([k, t], j) => (j === i ? [name, type] : [k, t]))));
  return (
    <div className="pc-rows">
      {rows.map(([k, t], i) => {
        const isEnum = !!t && typeof t === "object" && Array.isArray((t as { enum?: unknown }).enum);
        return (
          <div className="pc-row" key={i}>
            <input className="mono" value={k} placeholder="field_name" onChange={(e) => set(i, e.target.value, t)} />
            <select value={isEnum ? "choices" : String(t)} onChange={(e) => set(i, k, e.target.value === "choices" ? { enum: ["a", "b"] } : e.target.value)} style={{ maxWidth: 100 }}>
              {FIELD_TYPES.map((x) => (
                <option key={x}>{x}</option>
              ))}
              <option value="choices">choices</option>
            </select>
            {isEnum && <input value={(t as { enum: string[] }).enum.join(", ")} onChange={(e) => set(i, k, { enum: e.target.value.split(",").map((x) => x.trim()).filter(Boolean) })} title="Choices, comma separated" />}
            <button className="ghost" aria-label="Remove field" onClick={() => onChange(Object.fromEntries(rows.filter((_, j) => j !== i)))}>
              ×
            </button>
          </div>
        );
      })}
      <div>
        <button className="ghost small" onClick={() => onChange({ ...value, [`field_${rows.length + 1}`]: "text" })}>
          + Add field
        </button>
      </div>
    </div>
  );
}

/** Fields saved from a tool's result: field name → path in the result. */
function Save({ value, onChange }: { value: Record<string, string>; onChange(v: Record<string, string>): void }) {
  const rows = Object.entries(value);
  return (
    <div className="pc-rows">
      {rows.map(([k, v], i) => (
        <div className="pc-row" key={i}>
          <input className="mono" value={k} placeholder="field" onChange={(e) => onChange(Object.fromEntries(rows.map(([a, b], j) => (j === i ? [e.target.value, b] : [a, b]))))} />
          <span className="dim small">←</span>
          <input className="mono" value={v} placeholder="path, e.g. url" onChange={(e) => onChange(Object.fromEntries(rows.map(([a, b], j) => (j === i ? [a, e.target.value] : [a, b]))))} />
          <button className="ghost" aria-label="Remove" onClick={() => onChange(Object.fromEntries(rows.filter((_, j) => j !== i)))}>
            ×
          </button>
        </div>
      ))}
      <div>
        <button className="ghost small" onClick={() => onChange({ ...value, [`field_${rows.length + 1}`]: "" })}>
          + Save a field
        </button>
      </div>
    </div>
  );
}

function ConnectorSelect({ value, onChange, connectors, none = "Choose…" }: { value?: string; onChange(v: string | undefined): void; connectors: Connector[]; none?: string }) {
  return (
    <select value={value ?? ""} onChange={(e) => onChange(e.target.value || undefined)}>
      <option value="">{none}</option>
      {value && !connectors.some((c) => c.id === value) && <option value={value}>{value} (missing)</option>}
      {connectors.map((c) => (
        <option key={c.id} value={c.id}>
          {c.name} ({c.type})
        </option>
      ))}
    </select>
  );
}

function ToolSelect({ connector, value, onChange, access }: { connector?: string; value?: string; onChange(v: string | undefined): void; access?: "read" | "write" }) {
  const tools = useTools(connector);
  const ts = (tools.data ?? []).filter((t) => !access || t.access === access);
  if (!connector) return <select disabled><option>Choose a connection first</option></select>;
  return (
    <>
      <select value={value ?? ""} onChange={(e) => onChange(e.target.value || undefined)} data-testid="tool-select">
        <option value="">Choose…</option>
        {value && !ts.some((t) => t.name === value) && <option value={value}>{value}</option>}
        {ts.map((t) => (
          <option key={t.name} value={t.name} title={t.description}>
            {t.name}
          </option>
        ))}
      </select>
      {tools.error && <span className="bad small">{tools.error}</span>}
    </>
  );
}

// ───────────── wiring ─────────────

function Wiring({ from, outs, ctx }: { from: string; outs: string[]; ctx: InspectorCtx }) {
  const p = ctx.pipeline;
  const steps = p.steps.filter((s) => s.id !== from);
  const subs = subsOf(p);
  const name = (id: string) => p.steps.find((s) => s.id === id)?.name ?? subs.find((x) => x.id === id)?.name ?? id;
  const match = (e: Edge, o: string) => e.from === from && (e.output ?? "") === o;
  return (
    <table className="pc-wired" data-testid="wiring">
      <tbody>
        {outs.map((o) => {
          const wired = p.edges.filter((e) => match(e, o) || (o && !e.output && e.from === from && outs.filter((x) => x !== ERROR && x !== NEEDS_YOU).length === 1 && o === outs[0]));
          const builtin = o === ERROR || o === NEEDS_YOU;
          return (
            <tr key={o || "out"}>
              <td className={builtin ? "dim" : ""}>{o || "items"}</td>
              <td>
                {wired.map((e) => (
                  <span className="pc-chip" key={e.to}>
                    → {subs.some((x) => x.id === e.to) ? `sub-pipeline ${name(e.to)}` : name(e.to)}
                    {ctx.edit && (
                      <button className="link" aria-label={`Unwire from ${name(e.to)}`} onClick={() => ctx.setEdges(p.edges.filter((x) => x !== e))}>
                        ×
                      </button>
                    )}
                  </span>
                ))}
                {!wired.length && <span className="dim small">{builtin ? (o === ERROR ? "comes to you after its retries" : "comes to you") : "not wired: ends here"}</span>}
                {ctx.edit && (
                  <select
                    value=""
                    aria-label={`Wire ${o || "items"} to a step`}
                    onChange={(e) => e.target.value && ctx.setEdges([...p.edges, { from, ...(o ? { output: o } : {}), to: e.target.value }])}
                    style={{ width: "auto", marginLeft: 4 }}
                  >
                    <option value="">+ to…</option>
                    {steps
                      .filter((s) => !wired.some((w) => w.to === s.id))
                      .map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name}
                        </option>
                      ))}
                    {subs.some((x) => !wired.some((w) => w.to === x.id)) && (
                      <optgroup label="Sub-pipelines">
                        {subs
                          .filter((x) => !wired.some((w) => w.to === x.id))
                          .map((x) => (
                            <option key={x.id} value={x.id}>
                              {x.name}
                            </option>
                          ))}
                      </optgroup>
                    )}
                  </select>
                )}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

// ───────────── step ─────────────

export function StepInspector({ step, onChange, onRename, onDelete, onRelease, ctx }: { step: Step; onChange(s: Step): void; onRename(id: string): void; onDelete(): void; onRelease(): void; ctx: InspectorCtx }) {
  const s = step;
  const set = (patch: Partial<Step>) => onChange({ ...s, ...patch });
  const ro = !ctx.edit;
  const [json, setJson] = useState(false);
  const fields = useFieldsBefore(ctx, s.id);
  const kind = STEP_KINDS.find((k) => k.kind === s.kind)!;
  const prInput = (k: string) => String((s.input as Record<string, unknown> | undefined)?.[k] ?? "");
  const setPr = (o: Record<string, unknown>) => set({ input: { ...((s.input as object) ?? {}), ...o } });
  const fnFor = (k: string) => ctx.functions.filter((f) => f.step === k);
  const counts = ctx.live?.live[s.id] ?? {};
  const stat = ctx.live?.stats[s.id];
  const problems = (ctx.live?.problems ?? []).filter((x) => x.at === s.id);
  const aiStep = (s.kind === "decision" && (s.method ?? "ai") === "ai") || s.kind === "build";
  const decider = s.kind === "decision" && s.method === "decider";
  const modelUse: ModelUse = decider ? "decide" : needsAgent(s) ? "agent" : "ask";

  return (
    <div data-testid="step-inspector">
      <h3>
        {s.name} <span className="dim small">{kind.label}</span>
      </h3>
      <p className="dim small">{kind.help}</p>
      {problems.map((x, i) => (
        <p key={i} className={x.level === "error" ? "bad small" : "warn-text small"}>
          {x.message}
        </p>
      ))}
      {!ctx.edit && (
        <section data-testid="step-live">
          <div className="pc-stat">
            <span className="dim">Now</span>
            <span>
              {Object.entries(counts)
                .map(([k, n]) => `${n} ${k.replace("_", " ")}`)
                .join(", ") || "nothing here"}
            </span>
            {stat && (
              <>
                <span className="dim">Runs (30 days)</span>
                <span>{stat.runs}</span>
                <span className="dim">Time</span>
                <span>
                  {ms(Math.round(stat.avgMs))} avg · {ms(Math.round(stat.p90Ms))} p90
                </span>
                <span className="dim">Cost</span>
                <span>
                  {money(stat.avgUsd)} avg · {money(stat.p90Usd)} p90
                </span>
              </>
            )}
          </div>
          {(counts.paused ?? 0) > 0 && (
            <button className="primary" style={{ marginTop: 8 }} onClick={onRelease} data-testid="release-step">
              Let {counts.paused} paused item{counts.paused === 1 ? "" : "s"} go on
            </button>
          )}
        </section>
      )}
      <fieldset disabled={ro} style={{ border: 0, padding: 0, margin: "10px 0 0" }}>
        {json ? (
          <JsonField value={s} onChange={(v) => v && typeof v === "object" && onChange(v as Step)} rows={18} label="Step" />
        ) : (
          <>
            {s.disabled && canDisable(s) && <p className="muted" style={{ margin: "0 0 8px" }}>Turned off.</p>}
            <Field label="Name">
              <input value={s.name} onChange={(e) => set({ name: e.target.value })} data-testid="step-name" />
            </Field>
            <Field label="Id" help="Lines and visits('…') use it; renaming it moves its lines with it.">
              <IdInput value={s.id} onRename={onRename} />
            </Field>
            <Field label="Description" help="Shown when you hover over the step on the canvas. Left empty, AI writes one after you save.">
              <textarea rows={2} maxLength={500} value={s.description ?? ""} onChange={(e) => set({ description: e.target.value || undefined })} data-testid="step-description" />
            </Field>

            {s.kind === "decision" && (
              <Field label="Decides by">
                <select value={s.method ?? "ai"} onChange={(e) => { const method = e.target.value as Step["method"]; const llm = (m?: string) => m === "decider" ? "decider" : m === "ai" || !m ? "ai" : "other"; set({ method, ...(llm(method) !== llm(s.method) ? { model: "auto" } : {}) }); }} data-testid="decision-method">
                  <option value="ai">AI</option>
                  <option value="decider">AI Decision Maker</option>
                  <option value="rule">Rules</option>
                  <option value="code">Code</option>
                </select>
              </Field>
            )}
            {s.kind === "build" && (
              <Field label="Mode">
                <select value={s.mode ?? "text"} onChange={(e) => set({ mode: e.target.value as Step["mode"] })}>
                  <option value="text">One AI answer</option>
                  <option value="agent">Agent run in a workspace</option>
                </select>
              </Field>
            )}

            {decider && (
              <Field label="Question" help="What the decision maker is asked, e.g. Is this a bug report? Its choices are the Outputs; the item is given as context. {{field}} fills in fields. Type {{ to pick one.">
                <FieldText multiline value={s.prompt ?? ""} onChange={(prompt) => set({ prompt })} offers={fields.offered} known={fields.known} placeholder="Which way should this item go?" testid="step-question" />
              </Field>
            )}
            {aiStep && (s.kind !== "decision" || (s.method ?? "ai") === "ai") && (
              <Field label="Prompt" help="{{field}} fills in the item's fields, e.g. {{title}}, {{body}}, {{feedback}}. Item text is marked as untrusted for the AI. Type {{ to pick one.">
                <FieldText multiline value={s.prompt ?? ""} onChange={(prompt) => set({ prompt })} offers={fields.offered} known={fields.known} testid="step-prompt" />
              </Field>
            )}

            {s.kind === "decision" && s.method === "rule" && (
              <>
                <Field label="Rules" help="The first rule that holds picks the output.">
                  <Rules value={s.rules ?? []} onChange={(rules) => set({ rules })} />
                </Field>
                <FieldsHere fields={fields.offered} />
                <Field label="Otherwise">
                  <input value={s.else ?? ""} onChange={(e) => set({ else: e.target.value || undefined })} placeholder="output when no rule holds" />
                </Field>
              </>
            )}
            {s.kind === "decision" && s.method === "code" && (
              <>
                <Field label="Function" help="From an installed module. Or run a script file, sandboxed.">
                  <select value={s.code?.module ?? ""} onChange={(e) => set({ code: { ...s.code, module: e.target.value || undefined } })}>
                    <option value="">A script file…</option>
                    {fnFor("decision").map((f) => (
                      <option key={f.name} value={f.name}>
                        {f.title}
                      </option>
                    ))}
                  </select>
                </Field>
                {!s.code?.module && (
                  <Field label="Script (.mjs)" help="Reads {fields} on stdin, prints {output, fields}. It can read only its own file.">
                    <input className="mono" value={s.code?.script ?? ""} onChange={(e) => set({ code: { ...s.code, script: e.target.value || undefined } })} />
                  </Field>
                )}
                <Field label="Fields it reads">
                  <List value={s.reads ?? []} onChange={(reads) => set({ reads })} placeholder="field" />
                </Field>
              </>
            )}

            {s.kind === "build" && s.mode === "agent" && (
              <>
                <Field label="Workspace">
                  <select
                    value={s.workspace?.type ?? "folder"}
                    onChange={(e) => {
                      const code = ctx.connectors.find((c) => isCodeHost(ctx, c.type))?.id ?? "";
                      const repo = s.workspace && "repo" in s.workspace ? s.workspace.repo : undefined;
                      set({
                        workspace:
                          e.target.value === "git"
                            ? { type: "git", connector: s.workspace && "connector" in s.workspace ? s.workspace.connector : code, ...(repo ? { repo } : {}), branchPrefix: "night-shift/" }
                            : e.target.value === "repo"
                              ? { type: "repo", connector: s.workspace && "connector" in s.workspace ? s.workspace.connector : code, ...(repo ? { repo } : {}) }
                              : { type: "folder" },
                      });
                    }}
                  >
                    <option value="folder">A folder of its own</option>
                    <option value="git">A git worktree of a repo</option>
                    <option value="repo">The repo's local checkout (read only)</option>
                  </select>
                </Field>
                {s.workspace?.type === "repo" && (
                  <>
                    <Field label="Code connection" help="A GitHub or Azure DevOps connection. The step reads the repo's Local checkout from the pipeline's project, as it is, with no worktree. It may not change files there; it writes only in a scratch folder of its own, outside the repo.">
                      <ConnectorSelect value={s.workspace.connector} connectors={ctx.connectors.filter((c) => isCodeHost(ctx, c.type))} onChange={(v) => set({ workspace: { ...(s.workspace as { type: "repo"; connector: string }), connector: v ?? "" } })} />
                    </Field>
                    <Field label="Repo" help="One of the project's repos (owner/name on GitHub, project/repo on Azure DevOps); empty uses the item's repo, else the project's first.">
                      <RepoInput value={s.workspace.repo} connector={s.workspace.connector} project={ctx.pipeline.project} onChange={(repo) => set({ workspace: { ...(s.workspace as { type: "repo"; connector: string }), repo } })} />
                    </Field>
                  </>
                )}
                {s.workspace?.type === "git" && (
                  <>
                    <Field label="Code connection" help="A GitHub or Azure DevOps connection: the repo comes from the pipeline's project.">
                      <ConnectorSelect value={s.workspace.connector} connectors={ctx.connectors.filter((c) => isCodeHost(ctx, c.type))} onChange={(v) => set({ workspace: { ...(s.workspace as object), type: "git", connector: v ?? "" } })} />
                    </Field>
                    <Field label="Repo" help="One of the project's repos (owner/name on GitHub, project/repo on Azure DevOps); empty uses the item's repo, else the project's first.">
                      <RepoInput value={s.workspace.repo} connector={s.workspace.connector} project={ctx.pipeline.project} onChange={(repo) => set({ workspace: { ...(s.workspace as { type: "git"; connector: string }), repo } })} />
                    </Field>
                    <Field
                      label="Shared branch (optional)"
                      help="A branch several items or pipelines take turns on, e.g. sdlc/issue-{{data.number}}: the worktree starts from it when it's on the remote, one item works on it at a time, and pushes merge in what others pushed. Its {{fields}} must hold numbers or plain words. Empty: a branch of the item's own."
                    >
                      <input
                        className="mono"
                        value={s.workspace.branch ?? ""}
                        placeholder="sdlc/issue-{{data.number}}"
                        onChange={(e) => set({ workspace: { ...(s.workspace as { type: "git"; connector: string }), branch: e.target.value.trim() || undefined } })}
                        data-testid="workspace-branch"
                      />
                    </Field>
                    {!s.workspace.branch && (
                      <Field label="Branch prefix">
                        <input className="mono" value={s.workspace.branchPrefix ?? "night-shift/"} onChange={(e) => set({ workspace: { ...(s.workspace as { type: "git"; connector: string }), branchPrefix: e.target.value } })} />
                      </Field>
                    )}
                  </>
                )}
                <Field label="Tools it may use" help="Empty for the defaults (file tools; in a git worktree also git status, diff, add and commit, never push; reading a local checkout: also git diff, log and show; Edit and Write reach only its scratch folder, outside the repo).">
                  <List value={s.tools ?? []} onChange={(tools) => set({ tools: tools.length ? tools : undefined })} placeholder="Bash(npm test:*)" />
                </Field>
                {s.mode === "agent" && (
                  // A div, not a Field (a label): a click on the label or help mustn't tick a skill.
                  <div className="field">
                    <span className="field-label">Skills it may use</span>
                    <SkillPicker value={s.skills ?? []} onChange={(skills) => set({ skills: skills.length ? skills : undefined })} />
                    <span className="field-help dim">Plugin skills from Settings → Plugins. Only the ones picked are loaded, and only Claude Code accounts can use them. A skill still uses only the tools above.</span>
                  </div>
                )}
              </>
            )}

            {(s.kind === "action" || s.kind === "monitor") && (
              <>
                {(s.kind === "action" || fnFor("monitor").length > 0) && (
                  <Field label={s.kind === "monitor" ? "Watches" : "Does"}>
                    <select
                      value={s.function ? `fn:${s.function}` : "tool"}
                      onChange={(e) => (e.target.value === "tool" ? set({ function: undefined }) : set({ function: e.target.value.slice(3), connector: undefined, tool: undefined, ...(e.target.value === "fn:react-to-source" ? { input: { emoji: "eyes" } } : e.target.value === "fn:reply-to-source" ? { input: { text: "" } } : e.target.value === "fn:mark-blocked" ? { input: {} } : e.target.value === "fn:open-prs" ? { input: { title: "{{title}}", body: "{{result}}", closes: "" } } : e.target.value === "fn:watch-prs" || e.target.value === "fn:close-prs" ? { input: {} } : e.target.value === "fn:project-log" ? { input: { text: "" } } : {}) }))}
                      data-testid="action-does"
                    >
                      <option value="tool">{s.kind === "monitor" ? "What a connection's tool reads" : "Call a connection's tool"}</option>
                      {fnFor(s.kind).map((f) => (
                        <option key={f.name} value={`fn:${f.name}`}>
                          {f.title}
                        </option>
                      ))}
                    </select>
                  </Field>
                )}
                {!s.function && (
                  <>
                    <Field label="Connection">
                      <ConnectorSelect value={s.connector} connectors={ctx.connectors} onChange={(connector) => set({ connector, tool: undefined })} />
                    </Field>
                    <Field label={s.kind === "monitor" ? "Read tool" : "Tool"}>
                      <ToolSelect connector={s.connector} value={s.tool} onChange={(tool) => set({ tool })} access={s.kind === "monitor" ? "read" : "write"} />
                    </Field>
                    {s.tool && (
                      <Field label="Input" help="Type {{ or press Insert field to use a field from the item or an earlier step.">
                        <ToolInput connector={s.connector} type={ctx.connectors.find((c) => c.id === s.connector)?.type} tool={s.tool} value={s.input} onChange={(input) => set({ input })} fields={fields} />
                      </Field>
                    )}
                    <Field label="Save from the result">
                      <Save value={s.save ?? {}} onChange={(save) => set({ save })} />
                    </Field>
                  </>
                )}
                {s.function === "reply-to-source" && (
                  <Field label="Reply text" help="Answers where the item came from: the Slack thread, the GitHub issue, the ticket.">
                    <FieldText multiline value={String((s.input as { text?: string } | undefined)?.text ?? "")} onChange={(text) => set({ input: { text } })} offers={fields.offered} known={fields.known} testid="reply-text" />
                  </Field>
                )}
                {s.function === "react-to-source" && (
                  <>
                    <Field label="Emoji" help="Its Slack name without colons, e.g. eyes or white_check_mark. Goes on the message that asked.">
                      <input className="mono" value={String((s.input as { emoji?: string } | undefined)?.emoji ?? "")} onChange={(e) => set({ input: { ...((s.input as object) ?? {}), emoji: e.target.value } })} placeholder="eyes" data-testid="react-emoji" />
                    </Field>
                    <CheckField label="Take it away instead" help="Removes the bot's reaction with this emoji, e.g. :eyes: once the work is done." on={!!(s.input as { remove?: boolean } | undefined)?.remove} onChange={(on) => set({ input: { ...((s.input as object) ?? {}), remove: on || undefined } })} testid="react-remove" />
                  </>
                )}
                {s.function === "mark-blocked" && (
                  <Field label="Blocked by (optional)" help="Issues to link as blocking this one first. Left empty, its blocked-by links as they are now.">
                    <FieldText value={Array.isArray((s.input as { on?: unknown } | undefined)?.on) ? ((s.input as { on: string[] }).on).join(", ") : String((s.input as { on?: string } | undefined)?.on ?? "")} onChange={(on) => set({ input: on.trim() ? { on } : {} })} offers={fields.offered} known={fields.known} testid="blocked-by" />
                  </Field>
                )}
                {s.function === "project-log" && (
                  <>
                    <Field label="Text" help="Written to this project's log as plain text. Type {{ or press Insert field to use a field from the item or an earlier step.">
                      <FieldText multiline value={String((s.input as { text?: string } | undefined)?.text ?? "")} onChange={(text) => set({ input: { ...((s.input as object) ?? {}), text } })} offers={fields.offered} known={fields.known} testid="log-text" />
                    </Field>
                    <Field label="Title (optional)">
                      <FieldText value={String((s.input as { title?: string } | undefined)?.title ?? "")} onChange={(title) => set({ input: { ...((s.input as object) ?? {}), title: title || undefined } })} offers={fields.offered} known={fields.known} testid="log-title" />
                    </Field>
                    <Field label="Level">
                      <select value={String((s.input as { level?: string } | undefined)?.level ?? "info")} onChange={(e) => set({ input: { ...((s.input as object) ?? {}), level: e.target.value === "info" ? undefined : e.target.value } })} data-testid="log-level">
                        <option value="info">Info</option>
                        <option value="success">Success</option>
                        <option value="warning">Warning</option>
                        <option value="error">Error</option>
                      </select>
                    </Field>
                  </>
                )}
                {s.function === "open-prs" && (
                  <>
                    <Field label="Title" help="Opens a pull request in every repo the item changed, the one it started in last.">
                      <FieldText value={prInput("title")} onChange={(title) => setPr({ title })} offers={fields.offered} known={fields.known} testid="prs-title" />
                    </Field>
                    <Field label="Description">
                      <FieldText multiline value={prInput("body")} onChange={(body) => setPr({ body })} offers={fields.offered} known={fields.known} testid="prs-body" />
                    </Field>
                    <Field label="Closes (optional)" help="The issue, e.g. {{ref}}. Only the pull request that merges last closes it; the others say they're part of it.">
                      <FieldText value={prInput("closes")} onChange={(closes) => setPr({ closes: closes || undefined })} offers={fields.offered} known={fields.known} testid="prs-closes" />
                    </Field>
                    <CheckField label="Open as drafts" help="Off: one that is already open as a draft is marked ready." on={(s.input as { draft?: boolean } | undefined)?.draft === true} onChange={(on) => setPr({ draft: on || undefined })} testid="prs-draft" />
                  </>
                )}
                {(s.function === "watch-prs" || s.function === "close-prs") && (
                  <>
                    <Field label={s.function === "watch-prs" ? "Branch (optional)" : "Branch"} help={`The branch the work is on in the repo it started in, e.g. sdlc/issue-{{data.number}}. Its branches in the project's other repos are found too.${s.function === "watch-prs" ? " Empty: the pull requests this item opened." : ""}`}>
                      <FieldText value={prInput("branch")} onChange={(branch) => setPr({ branch: branch || undefined })} offers={fields.offered} known={fields.known} testid="prs-branch" />
                    </Field>
                    <Field label="Repo it started in (optional)" help="Empty: the repo the item came from.">
                      <FieldText value={prInput("repo")} onChange={(repo) => setPr({ repo: repo || undefined })} offers={fields.offered} known={fields.known} testid="prs-repo" />
                    </Field>
                  </>
                )}
                {s.function === "watch-prs" && (
                  <>
                    <Field label="Pull request (optional)" help="The one in the repo it started in, used when none is open from the branch any more, e.g. {{pr}}.">
                      <FieldText value={prInput("pr")} onChange={(pr) => setPr({ pr: pr || undefined })} offers={fields.offered} known={fields.known} testid="prs-pr" />
                    </Field>
                    <Field label="Save from the result">
                      <Save value={s.save ?? {}} onChange={(save) => set({ save })} />
                    </Field>
                  </>
                )}
                {s.function === "close-prs" && (
                  <>
                    <Field label="Comment (optional)">
                      <FieldText multiline value={prInput("comment")} onChange={(comment) => setPr({ comment: comment || undefined })} offers={fields.offered} known={fields.known} testid="prs-comment" />
                    </Field>
                    <CheckField label="Delete the branches too" on={(s.input as { deleteBranches?: boolean } | undefined)?.deleteBranches === true} onChange={(on) => setPr({ deleteBranches: on || undefined })} testid="prs-delete" />
                  </>
                )}
                {s.function === "cancel-items-for-ref" && (
                  <Field label="Reference (optional)" help="Cancels this project's other open items for it, each with its undo, as if you'd cancelled each. Empty: this item's own source (such as its GitHub issue).">
                    <FieldText value={String((s.input as { ref?: string } | undefined)?.ref ?? "")} onChange={(ref) => set({ input: ref.trim() ? { ref } : {} })} offers={fields.offered} known={fields.known} testid="cancel-ref" />
                  </Field>
                )}
                {s.function && s.function !== "reply-to-source" && s.function !== "react-to-source" && s.function !== "git-push" && s.function !== "mark-blocked" && s.function !== "project-log" && s.function !== "cancel-items-for-ref" && !s.function.endsWith("-prs") && (
                  <Field label="Settings">
                    <JsonField value={s.config ?? {}} onChange={(config) => set({ config })} rows={4} label="Settings" />
                  </Field>
                )}
                {s.kind === "monitor" && (
                  <Field label="Check every (seconds)">
                    <input type="number" min={10} value={s.everySec ?? 600} onChange={(e) => set({ everySec: Number(e.target.value) })} />
                  </Field>
                )}
                <Field label={s.kind === "monitor" ? "Rules (pick its output)" : "Rules (optional: pick an output other than done)"}>
                  <Rules value={s.rules ?? []} onChange={(rules) => set({ rules })} />
                </Field>
                <FieldsHere fields={fields.offered} />
              </>
            )}

            {s.kind === "ask" && (
              <>
                <Field label="Question" help="Sent to you (Settings → App → You). {{field}} fills in fields.">
                  <FieldText multiline value={s.question ?? ""} onChange={(question) => set({ question })} offers={fields.offered} known={fields.known} testid="ask-question" />
                </Field>
                {(s.onSource || ctx.pipeline.triggers.some((t) => ctx.answerable?.(ctx.connectors.find((c) => c.id === t.connector)?.type ?? ""))) && (
                  <CheckField
                    label="Also ask on the issue"
                    help="Posts the question as a comment on the GitHub issue or pull request the item came from. It can be answered by a comment there, from anyone who can write to the repo, or in Needs you. An answer given in Needs you is posted on the issue too, with its note."
                    on={!!s.onSource}
                    onChange={(on) => set({ onSource: on || undefined })}
                    testid="ask-on-source"
                  />
                )}
                <Field label="Checklist">
                  <List value={s.checklist ?? []} onChange={(checklist) => set({ checklist })} placeholder="Tests pass" fields={fields} />
                </Field>
                <Field label="Chat with an AI work session" help="While it waits you can talk to that AI work step's session, or open it.">
                  <select value={s.session ?? ""} onChange={(e) => set({ session: e.target.value || undefined })}>
                    <option value="">None</option>
                    {ctx.pipeline.steps
                      .filter((x) => x.kind === "build" && x.mode === "agent")
                      .map((x) => (
                        <option key={x.id} value={x.id}>
                          {x.name}
                        </option>
                      ))}
                  </select>
                </Field>
                <Field label="Questions from field" help="A field of type questions that an AI step wrote. Its questions show as option buttons.">
                  <select value={s.questions ?? ""} onChange={(e) => set({ questions: e.target.value || undefined, ...(e.target.value ? {} : { goOn: undefined }) })} data-testid="ask-questions">
                    <option value="">None</option>
                    {[...new Set(ctx.pipeline.steps.flatMap((x) => Object.entries(x.writes ?? {}).filter(([, t]) => t === "questions").map(([k]) => k)))].map((k) => (
                      <option key={k} value={k}>
                        {k}
                      </option>
                    ))}
                  </select>
                </Field>
                {s.questions && (
                  <Field label="When every question is answered, go on by" help="After a 5 second countdown you can stop. Without one, you press an output yourself.">
                    <select value={s.goOn ?? ""} onChange={(e) => set({ goOn: e.target.value || undefined })} data-testid="ask-go-on">
                      <option value="">Wait for my button</option>
                      {(s.outputs ?? []).map((o) => (
                        <option key={o} value={o}>
                          {o}
                        </option>
                      ))}
                    </select>
                  </Field>
                )}
              </>
            )}

            {s.kind === "join" && (
              <>
                <Field label="Waits for">
                  <select value={s.join ?? "active"} onChange={(e) => set({ join: e.target.value as Step["join"] })}>
                    <option value="active">The branches still running</option>
                    <option value="all">Every incoming line (else: incomplete)</option>
                  </select>
                </Field>
                <Field label="If a branch fails" help="Stop the others: the failed step's error line is followed once, and the other branches stop. An error line that leads on to this Join stops nothing.">
                  <select value={s.onFailure ?? "stop"} onChange={(e) => set({ onFailure: e.target.value === "continue" ? "continue" : undefined })} data-testid="join-on-failure">
                    <option value="stop">Stop the others</option>
                    <option value="continue">Let the others finish</option>
                  </select>
                </Field>
              </>
            )}
            {s.kind === "wait" && (
              <>
                <Field label="Wait (seconds)">
                  <input type="number" min={1} value={s.waitSec ?? ""} onChange={(e) => set({ waitSec: e.target.value ? Number(e.target.value) : undefined })} />
                </Field>
                <Field label="Or until" help="A time, or a {{field}} holding one.">
                  <FieldText value={s.until ?? ""} onChange={(until) => set({ until: until || undefined })} offers={fields.offered} known={fields.known} testid="wait-until" />
                </Field>
                <FieldsHere fields={fields.offered} />
              </>
            )}

            {(s.kind === "ask" || (s.kind === "decision" && s.method !== "rule") || s.kind === "build" || s.kind === "action" || s.kind === "monitor") && (
              <Field label={s.kind === "ask" ? "Choices (its outputs)" : s.kind === "build" ? "Extra outputs" : s.kind === "decision" ? "Outputs" : "Outputs (optional)"} help={s.kind === "build" ? 'An agent picks one with a last line "OUTPUT: <name>"; otherwise "done".' : undefined}>
                <List value={s.outputs ?? []} onChange={(outputs) => set({ outputs })} placeholder="output" testid="step-outputs" />
              </Field>
            )}
            {(aiStep || (s.kind === "decision" && s.method === "code")) && (
              <Field label="Fields it writes" help="AI steps answer in this shape; later steps use them as {{field}}.">
                <Writes value={s.writes ?? {}} onChange={(writes) => set({ writes })} />
              </Field>
            )}
            {aiStep && (
              <>
                <Field label="Connections it may read" help="Read only: only actions write.">
                  <div>
                    {ctx.connectors.map((c) => {
                      const on = (s.grants ?? []).some((g) => g.connector === c.id);
                      return (
                        <Toggle key={c.id} on={on} label={c.name} onChange={(v) => set({ grants: v ? [...(s.grants ?? []), { connector: c.id }] : (s.grants ?? []).filter((g) => g.connector !== c.id) })} />
                      );
                    })}
                  </div>
                </Field>
                <Field label="Model" help={needsAgent(s) ? "Auto lets the app choose. Lists the models of every AI provider that can work as an agent." : "Auto lets the app choose. Lists the language models of every AI provider."}>
                  <ModelSelect value={s.model ?? "auto"} models={ctx.models} use={modelUse} onChange={(model) => set({ model })} />
                </Field>
              </>
            )}
            {decider && (
              <Field label="Model" help="Auto uses the Decisions job's chain (Settings → AI). Lists decision makers, such as TypeSafe.ai's Jev, and models that can answer one.">
                <ModelSelect value={s.model ?? "auto"} models={ctx.models} use="decide" onChange={(model) => set({ model })} />
              </Field>
            )}
            <Toggle on={!!s.pauseBefore} onChange={(pauseBefore) => set({ pauseBefore })} label="Pause before this step (items wait until you let them go on)" />
            {canDisable(s) && (
              <>
                <Toggle on={!!s.disabled} onChange={(on) => set({ disabled: on || undefined })} label="Turn off this step" />
                <p className="muted" style={{ fontSize: 12, margin: "2px 0 8px" }}>
                  {offOutputs(s).length === 1 ? `Items skip it and go on by "${offOutputs(s)[0]}"; it runs nothing and writes no fields.` : "Items wait in Needs you here for you to pick an output."} Items already under way keep the version they started on; use Retry from… to move them.
                  {s.disabled && s.pauseBefore ? " Pause before has no effect while the step is off." : ""}
                </p>
              </>
            )}
          </>
        )}
      </fieldset>
      <h3 style={{ marginTop: 14 }}>Where it goes</h3>
      <Wiring from={s.id} outs={outputsOf(s)} ctx={ctx} />
      {ctx.edit && (
        <div className="row" style={{ marginTop: 14, gap: 8 }}>
          <button className="ghost small" onClick={() => setJson((v) => !v)}>
            {json ? "Back to the form" : "Edit as JSON"}
          </button>
          <span className="grow" />
          <button className="danger small" onClick={onDelete} data-testid="delete-step">
            Delete step
          </button>
        </div>
      )}
    </div>
  );
}

/** A code host connection type (GitHub, Azure DevOps); github counts before the module list loads. */
const isCodeHost = (ctx: InspectorCtx, type: string) => type === "github" || !!ctx.codeHost?.(type);

// ───────────── trigger ─────────────

const DAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"] as const;

/** The next time a schedule with set times fires, worked out from its fields as they are now. */
function NextRun({ t }: { t: Trigger }) {
  if (!t.at?.length) return <span>Add a time</span>;
  const next = nextSlot({ at: t.at, days: t.days ?? [], monthDays: t.monthDays, months: t.months }, Date.now());
  if (next === null) return <span style={{ color: "var(--warn, #c80)" }}>Never: no month in it has those days</span>;
  return <span>{new Date(next).toLocaleString(undefined, { weekday: "short", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" })}</span>;
}

/** The timing fields a schedule and an AI trigger share. */
function ScheduleWhen({ t, set }: { t: Trigger; set(patch: Partial<Trigger>): void }) {
  return (
    <>
      <Field label="Repeat">
        <select
          value={t.everySec ? "every" : "at"}
          data-testid="repeat"
          onChange={(e) =>
            e.target.value === "every"
              ? set({ everySec: 86400, at: [], days: [], monthDays: undefined, months: undefined })
              : set({ everySec: undefined, at: t.at?.length ? t.at : ["09:00"] })
          }
        >
          <option value="every">Every…</option>
          <option value="at">At set times</option>
        </select>
      </Field>
      {t.everySec ? (
        <Field label="Every">
          <IntervalPicker value={t.everySec} min={60} onChange={(everySec) => set({ everySec })} testid="every" />
        </Field>
      ) : (
        <>
          <Field label="At times (HH:MM)">
            <List value={t.at ?? []} onChange={(at) => set({ at })} placeholder="09:00" />
          </Field>
          <Field label="On days (none: every day)">
            <div>
              {DAYS.map((d) => (
                <label key={d} style={{ marginRight: 8 }}>
                  <input type="checkbox" checked={(t.days ?? []).includes(d)} onChange={(e) => set({ days: e.target.checked ? [...(t.days ?? []), d] : (t.days ?? []).filter((x) => x !== d) })} /> {d}
                </label>
              ))}
            </div>
          </Field>
          <Field label="On days of the month (none: any day)" help="A day a month doesn't have is skipped that month. Use Last for the end of every month.">
            <div style={{ display: "grid", gridTemplateColumns: "repeat(7, auto)", gap: 4, justifyContent: "start" }}>
              {[...Array.from({ length: 31 }, (_, i) => i + 1), "last" as const].map((d) => {
                const on = (t.monthDays ?? []).includes(d);
                return (
                  <button
                    key={d}
                    type="button"
                    className={on ? "primary" : ""}
                    aria-pressed={on}
                    onClick={() => {
                      const next = on ? (t.monthDays ?? []).filter((x) => x !== d) : [...(t.monthDays ?? []), d];
                      set({ monthDays: next.length ? next : undefined });
                    }}
                  >
                    {d === "last" ? "Last" : d}
                  </button>
                );
              })}
            </div>
          </Field>
          <Field label="In months (none: every month)">
            <div>
              {MONTHS.map((m) => (
                <label key={m} style={{ marginRight: 8 }}>
                  <input
                    type="checkbox"
                    checked={(t.months ?? []).includes(m)}
                    onChange={(e) => {
                      const next = e.target.checked ? [...(t.months ?? []), m] : (t.months ?? []).filter((x) => x !== m);
                      set({ months: next.length ? next : undefined });
                    }}
                  />{" "}
                  {m}
                </label>
              ))}
            </div>
          </Field>
          <Field label="Next run">
            <NextRun t={t} />
          </Field>
        </>
      )}
    </>
  );
}

export function TriggerInspector({ trigger, onChange, onRename, onDelete, onTest, ctx }: { trigger: Trigger; onChange(t: Trigger): void; onRename(id: string): void; onDelete(): void; onTest(): void; ctx: InspectorCtx }) {
  const t = trigger;
  const set = (patch: Partial<Trigger>) => onChange({ ...t, ...patch });
  const conn = ctx.connectors.find((c) => c.id === t.connector);
  const qs = conn ? ctx.querySchema(conn.type) : null;
  const att = (ctx.live?.attention ?? []).filter((a) => a.key.includes(`:${t.id}`));
  const check = useAction();
  // Check now runs the saved trigger, so only one that's saved, unchanged and able to take work in.
  const saved = !!ctx.live?.triggers?.[t.id];
  // Its connection hears about new work live (Slack's Socket Mode, a watched folder): no interval to set.
  const times = ctx.live?.triggers?.[t.id];
  const live = t.kind === "connector" && !!times?.live && times.connector === t.connector;
  const checkBlock = !saved
    ? "Save the pipeline first."
    : ctx.dirty
      ? "Save your changes first: Check now runs the saved trigger."
      : !ctx.live?.running
        ? "Start the pipeline first."
        : ctx.live?.paused
          ? ctx.live.pausedBy === "all"
            ? "Night Shift is paused."
            : ctx.live.pausedBy === "project"
              ? "This pipeline's project is paused."
              : ctx.live.pausedBy === "focus"
                ? "Held: not in this `ns run --only`."
                : "This pipeline is paused."
          : ctx.live?.triggers[t.id]?.checking
            ? "It's checking now."
            : null;
  // A connector whose query has a search designer (a code host) gets it in place of the plain form.
  const githubMode = conn?.type === "github" && qs?.properties?.mode;
  const releases = githubMode && (t.query as { mode?: string } | undefined)?.mode === "releases";
  const searchKey = Object.entries(qs?.properties ?? {}).find(([, p]) => p.widget === "code-search" || p.widget === "github-search")?.[0] ?? null;
  // Older triggers named one `label` and a `repos` list beside the search: they fold into the
  // search, and the old `queue`/`prs` switches (no longer read) go, the first time it's edited.
  const searchOf = (query: unknown) => {
    const x = (query ?? {}) as Record<string, unknown>;
    let s = typeof x[searchKey ?? "search"] === "string" ? (x[searchKey ?? "search"] as string) : "";
    if (Array.isArray(x.repos) && x.repos.length && !/(^|\s)(repo|org|user):/.test(s)) s = `${x.repos.map((r) => `repo:${r}`).join(" ")} ${s}`;
    if (typeof x.label === "string" && x.label && !s.includes("label:")) s = `${s} label:${/[\s,]/.test(x.label) ? `"${x.label}"` : x.label}`;
    return s.trim();
  };
  const withoutLegacy = (query: unknown) => {
    const { label: _l, repos: _r, queue: _q, prs: _p, ...rest } = (query ?? {}) as Record<string, unknown>;
    return rest;
  };
  return (
    <div data-testid="trigger-inspector">
      <h3>
        {t.name || t.id} <span className="dim small">{t.kind === "ai" ? "AI trigger" : t.kind === "schedule" ? "Schedule" : "Trigger"}</span>
      </h3>
      {att.map((a) => (
        <p key={a.key} className="bad small">
          {a.message ?? a.key}
        </p>
      ))}
      <div className="row" style={{ marginBottom: 10 }}>
        <button
          onClick={() =>
            void check.run(
              () => call<{ started: boolean; new: number }>("trigger.check-now", { pipeline: ctx.pipeline.id, trigger: t.id }),
              (r) => (!r.started ? "It was already checking." : r.new ? `Took in ${r.new} new item${r.new === 1 ? "" : "s"}.` : "Nothing new."),
            )
          }
          disabled={check.busy || !!checkBlock}
          title={checkBlock ?? (t.kind === "ai" ? "Run it now: asks AI once (a paid call); the countdown starts again from now" : live ? "Check for work now, in case anything was missed" : "Check for work now; the countdown starts again from now")}
          data-testid="check-now"
        >
          {check.busy ? "Checking…" : "Check now"}
        </button>
        <button onClick={onTest} data-testid="test-item">
          Run a test item…
        </button>
      </div>
      {check.error && <p className="bad small">{check.error}</p>}
      {check.done && <p className="ok-text small">{check.done}</p>}
      <fieldset disabled={!ctx.edit} style={{ border: 0, padding: 0, margin: 0 }}>
        <Field label="Name">
          <input value={t.name ?? ""} placeholder={t.id} onChange={(e) => set({ name: e.target.value || undefined })} data-testid="trigger-name" />
        </Field>
        <Field label="Description" help="Shown when you hover over the trigger on the canvas.">
          <textarea rows={2} maxLength={500} value={t.description ?? ""} onChange={(e) => set({ description: e.target.value || undefined })} data-testid="trigger-description" />
        </Field>
        <Field label="Id" help="Items' source field and rules like source == '…' use it; renaming it moves its lines with it.">
          <IdInput value={t.id} onRename={onRename} />
        </Field>
        <Field label="Kind">
          <select
            value={t.kind}
            onChange={(e) => {
              const kind = e.target.value as Trigger["kind"];
              if (kind === "ai") set({ kind, connector: undefined, tool: undefined, input: undefined, items: "", filter: undefined, prompt: "" });
              else if (t.kind === "ai") set({ kind, prompt: undefined, model: undefined, perRun: undefined });
              else set({ kind });
            }}
          >
            <option value="connector">Watch a connection</option>
            <option value="schedule">On a schedule</option>
            <option value="ai">AI on a schedule</option>
          </select>
        </Field>
        {t.kind === "connector" && (
          <Field label="Watch">
            <ConnectorSelect value={t.connector} connectors={ctx.connectors} onChange={(connector) => set({ connector, query: undefined })} />
          </Field>
        )}
        {t.kind === "connector" && githubMode && (
          <SchemaForm
            schema={{ type: "object", properties: { mode: githubMode } }}
            value={t.query ?? {}}
            onChange={(query) => set({ query })}
          />
        )}
      </fieldset>
      {/* Outside the fieldset, so Matches now can be checked in Live too; the designer itself is read-only there. */}
      {t.kind === "connector" && conn && searchKey && !releases && (
        <GitHubSearch
          key={`${t.id}:${t.connector}`}
          value={searchOf(t.query)}
          onChange={(search) => set({ query: { ...withoutLegacy(t.query), [searchKey]: search } })}
          connector={conn.id}
          pipeline={ctx.pipeline.id}
          untrusted={t.untrusted}
          edit={ctx.edit}
          itemData={ctx.itemData?.(conn.type) ?? null}
          host={conn.type === "azure-devops" ? "azure-devops" : "github"}
          rest={Object.fromEntries(Object.entries(withoutLegacy(t.query)).filter(([k]) => k !== searchKey))}
        />
      )}
      <fieldset disabled={!ctx.edit} style={{ border: 0, padding: 0, margin: 0 }}>
        {t.kind === "connector" ? (
          <>
            <SlackChannels key={conn?.id} connector={conn?.id ?? null} type={conn?.type} status>
            {conn && searchKey && qs?.properties && Object.keys(qs.properties).length > 1 && (
              // The query's other settings, beside the search designer (e.g. Azure DevOps' WIQL condition).
              <SchemaForm
                schema={{ ...qs, properties: Object.fromEntries(Object.entries(qs.properties).filter(([k]) => k !== searchKey && !(githubMode && k === "mode") && (!releases || (k !== "sort" && k !== "priorityLabels")))) }}
                value={withoutLegacy(t.query)}
                onChange={(rest) => set({ query: { ...(rest as object), [searchKey]: searchOf(t.query) } })}
              />
            )}
            {conn && !searchKey && (
              <Field label="Take in">
                {qs?.properties && Object.keys(qs.properties).length ? <SchemaForm schema={qs} value={t.query ?? {}} onChange={(query) => set({ query })} /> : <JsonField value={t.query ?? {}} onChange={(query) => set({ query })} rows={3} label="Query" />}
              </Field>
            )}
            </SlackChannels>
            {!live && (
              <Field label="Check every">
                <IntervalPicker value={t.intervalSec ?? 300} min={60} onChange={(intervalSec) => set({ intervalSec })} testid="check-every" />
              </Field>
            )}
            {!releases && (
              <Field label="When an item it took changes">
                <select value={t.changedItems ?? ""} onChange={(e) => set({ changedItems: (e.target.value || undefined) as Trigger["changedItems"] })}>
                  <option value="">The connection's default</option>
                  <option value="ignore">Ignore it</option>
                  <option value="new">Start a new item</option>
                  <option value="append">Add it to the item</option>
                </select>
              </Field>
            )}
            {conn && !releases && ctx.wholeResults?.(conn.type) && (
              <Field label="When an item comes back" help="An item this trigger took that leaves its search (for two checks in a row) and later matches it again, e.g. after its label is removed and added back.">
                <select value={t.whenBack ?? "new"} onChange={(e) => set({ whenBack: e.target.value === "new" ? undefined : (e.target.value as Trigger["whenBack"]) })}>
                  <option value="new">Run it again as a new item</option>
                  <option value="ignore">Ignore it</option>
                </select>
              </Field>
            )}
            {conn && !releases && ctx.trustGate?.(conn.type) && (
              <Field label="From people who can't write to the repo" help="An item opened by someone without write access to its repo, and not labelled by someone who has it. Left as it is, they are skipped in a public repo and taken in a private one. A skipped item is taken later if a person who can write labels it.">
                <select value={t.untrusted ?? ""} onChange={(e) => set({ untrusted: (e.target.value || undefined) as Trigger["untrusted"] })} data-testid="untrusted">
                  <option value="">Skip them in a public repo, take them in a private one</option>
                  <option value="skip">Skip them</option>
                  <option value="ask">Ask me first</option>
                  <option value="take">Take them</option>
                </select>
              </Field>
            )}
            {conn && ctx.hideable?.(conn.type) && (
              <CheckField label="On a rerun, hide what the last run posted" help="When an item runs again (it came back, or Run again), the comments the last run posted on it are first hidden as outdated. They stay in the thread, collapsed." on={!!t.hidePrevious} onChange={(on) => set({ hidePrevious: on || undefined })} testid="hide-previous" />
            )}
          </>
        ) : (
          <>
            <ScheduleWhen t={t} set={set} />
            {t.kind === "ai" ? (
              <>
                <Field label="Prompt" help="What to make each time it runs, e.g. Three blog post ideas about our product. {{date}}, {{day}} and {{time}} fill in when it runs.">
                  <textarea rows={6} maxLength={40_000} value={t.prompt ?? ""} onChange={(e) => set({ prompt: e.target.value })} style={t.prompt?.trim() ? undefined : { outline: "1px solid var(--bad, #d33)" }} data-testid="ai-trigger-prompt" />
                </Field>
                <Field label="Fields each item gets" help="The AI fills these in for each item; later steps use them as {{field}}. Every item also gets a title and a body.">
                  <Writes value={t.writes ?? {}} onChange={(writes) => set({ writes })} />
                </Field>
                <Field label="Most items each time" help="The most items one run makes. Fewer when the pipeline is near its Most items at once.">
                  <input type="number" min={1} max={50} placeholder="5" value={t.perRun ?? ""} onChange={(e) => set({ perRun: e.target.value ? Number(e.target.value) : undefined })} data-testid="ai-trigger-per-run" />
                </Field>
                <Field label="Model" help="Auto lets the app choose, from the AI Work (build) job's chain in Settings → AI.">
                  <ModelSelect value={t.model ?? "auto"} models={ctx.models} use="ask" onChange={(model) => set({ model: model === "auto" ? undefined : model })} />
                </Field>
                <Field label="Key" help="Names one item from each answer, e.g. {{title}} or {{slug}}. One open item per key, so the same thing isn't made twice.">
                  <input className="mono" value={t.key ?? ""} onChange={(e) => set({ key: e.target.value || undefined })} />
                </Field>
                <Field label="Item title" help="{{field}} reads the answer row. Left empty: the title the AI gave.">
                  <input value={t.title ?? ""} onChange={(e) => set({ title: e.target.value || undefined })} />
                </Field>
                <Field label="When a key comes up again after its item ended">
                  <select value={t.repeat?.mode ?? "cooldown"} onChange={(e) => set({ repeat: { ...t.repeat, mode: e.target.value as "cooldown" | "needs-you" } })}>
                    <option value="cooldown">Make a new item after a cooldown</option>
                    <option value="needs-you">Ask me</option>
                  </select>
                </Field>
                {(t.repeat?.mode ?? "cooldown") === "cooldown" && (
                  <Field label="Cooldown (minutes)">
                    <input type="number" min={1} value={t.repeat?.cooldownMin ?? 60} onChange={(e) => set({ repeat: { mode: "cooldown", cooldownMin: Number(e.target.value) } })} />
                  </Field>
                )}
              </>
            ) : (
              <>
            <Field label="Connection to read (optional)">
              <ConnectorSelect value={t.connector} connectors={ctx.connectors} none="None: one item each time" onChange={(connector) => set({ connector, tool: undefined })} />
            </Field>
            {t.connector && (
              <>
                <Field label="Read tool">
                  <ToolSelect connector={t.connector} value={t.tool} onChange={(tool) => set({ tool })} access="read" />
                </Field>
                <Field label="Input">
                  <ToolInput connector={t.connector} type={ctx.connectors.find((c) => c.id === t.connector)?.type} tool={t.tool} value={t.input} onChange={(input) => set({ input })} />
                </Field>
                <Field label="List in the result" help="Path to the list; empty when the result is the list.">
                  <input className="mono" value={t.items ?? ""} onChange={(e) => set({ items: e.target.value })} />
                </Field>
                <Field label="Only results where" help="A rule, e.g. age(created_at) > days(3)">
                  <input className="mono" value={t.filter ?? ""} onChange={(e) => set({ filter: e.target.value || undefined })} />
                </Field>
                <Field label="Key" help="Names one thing from each result, e.g. {{number}} or {{html_url}}. One open item per key.">
                  <input className="mono" value={t.key ?? ""} onChange={(e) => set({ key: e.target.value || undefined })} />
                </Field>
                <Field label="Item title" help="{{field}} reads the result row.">
                  <input value={t.title ?? ""} onChange={(e) => set({ title: e.target.value || undefined })} />
                </Field>
                <Field label="Save from each result">
                  <Save value={t.save ?? {}} onChange={(save) => set({ save })} />
                </Field>
                <Field label="When a key comes up again after its item ended">
                  <select value={t.repeat?.mode ?? "cooldown"} onChange={(e) => set({ repeat: { ...t.repeat, mode: e.target.value as "cooldown" | "needs-you" } })}>
                    <option value="cooldown">Make a new item after a cooldown</option>
                    <option value="needs-you">Ask me</option>
                  </select>
                </Field>
                {(t.repeat?.mode ?? "cooldown") === "cooldown" && (
                  <Field label="Cooldown (minutes)">
                    <input type="number" min={1} value={t.repeat?.cooldownMin ?? 60} onChange={(e) => set({ repeat: { mode: "cooldown", cooldownMin: Number(e.target.value) } })} />
                  </Field>
                )}
              </>
            )}
              </>
            )}
          </>
        )}
      </fieldset>
      <h3 style={{ marginTop: 14 }}>Where it goes</h3>
      <Wiring from={t.id} outs={[""]} ctx={ctx} />
      {ctx.edit && (
        <div className="row" style={{ marginTop: 14 }}>
          <span className="grow" />
          <button className="danger small" onClick={onDelete}>
            Delete trigger
          </button>
        </div>
      )}
    </div>
  );
}

/** Whether a sub-pipeline name can be used: an output-like word (graph.ts `outputName`), not taken. */
const subNameProblem = (p: Pipeline, id: string, name: string) =>
  !name.trim() ? "Give it a name." : name !== name.trim() ? "No spaces at the ends." : name.length > 40 ? "40 characters at most." : /[.{}]/.test(name) ? "No dots or braces." : subsOf(p).some((x) => x.id !== id && x.name.toLowerCase() === name.toLowerCase()) ? "Another sub-pipeline has that name." : null;

/** A sub-pipeline's color: one of the suggested colors, or any other from the color picker. */
function SubColorField({ value, disabled, onChange }: { value: string; disabled: boolean; onChange: (color: string) => void }) {
  const v = value.toLowerCase();
  return (
    <Field label="Color" help="Its marker, frame and tags show in this color.">
      <div className="pc-swatches" role="radiogroup" aria-label="Color" data-testid="sub-color">
        {SUB_COLORS.map((c) => (
          <button
            key={c.color}
            type="button"
            role="radio"
            aria-checked={v === c.color}
            aria-label={c.name}
            title={c.name}
            className={v === c.color ? "on" : undefined}
            style={{ background: c.color }}
            disabled={disabled}
            onClick={() => onChange(c.color)}
            data-testid={`sub-color-${c.name.toLowerCase()}`}
          />
        ))}
        <input type="color" aria-label="Other color" title="Other color" value={v} disabled={disabled} onChange={(e) => onChange(e.target.value.toLowerCase())} data-testid="sub-color-custom" />
      </div>
    </Field>
  );
}

export function SubInspector({ sub, ctx, onChange, onDelete }: { sub: Subpipeline; ctx: InspectorCtx; onChange(x: Subpipeline): void; onDelete(): void }) {
  const p = ctx.pipeline;
  const [name, setName] = useState(sub.name);
  useEffect(() => setName(sub.name), [sub.name]);
  const label = (id: string) => p.steps.find((s) => s.id === id)?.name ?? p.triggers.find((t) => t.id === id)?.name ?? id;
  const starts = p.edges.filter((e) => e.from === sub.id);
  const into = p.edges.filter((e) => e.to === sub.id);
  const start = starts.length === 1 ? starts[0]!.to : undefined;
  // Lines drawn straight to the one step it starts at, from outside it: they can go through it instead.
  const inside = new Set(subMembers(p, sub.id));
  const subIds = new Set(subsOf(p).map((x) => x.id));
  const direct = start ? p.edges.filter((e) => e.to === start && !subIds.has(e.from) && !inside.has(e.from)) : [];
  const problem = subNameProblem(p, sub.id, name);
  const flat = flatEdges(p);
  // Counts are for Live; in Edit they'd be about the saved pipeline, not the draft.
  const lines = ctx.edit ? undefined : ctx.live?.lines;
  const count = (e: Edge) => flat.filter((f) => f.from === e.from && outOf(p, f) === outOf(p, e) && starts.some((x) => x.to === f.to)).reduce((n, f) => n + (lines?.[`${f.from}:${outOf(p, f)}->${f.to}`] ?? 0), 0);
  const total = lines ? into.reduce((n, e) => n + count(e), 0) : undefined;
  // In place, so the lines keep their order (the graph's hash depends on it).
  const drawAsLine = (e: Edge) =>
    ctx.setEdges(p.edges.flatMap((x) => (x !== e ? [x] : starts.filter((s) => !p.edges.some((y) => y.from === e.from && outOf(p, y) === outOf(p, e) && y.to === s.to)).map((s) => ({ from: e.from, ...(e.output ? { output: e.output } : {}), to: s.to })))));
  return (
    <div data-testid="sub-inspector">
      <h3>Sub-pipeline</h3>
      <p className="dim small">A named marker. An output sent here shows a tag instead of a line, and its items go on to the step this starts at, just as if the line were drawn.</p>
      <Field label="Name" help="Shown on the marker and on every output sent here.">
        <input value={name} disabled={!ctx.edit} onChange={(e) => setName(e.target.value)} onBlur={() => !problem && name !== sub.name && onChange({ ...sub, name })} onKeyDown={(e) => e.key === "Enter" && !problem && name !== sub.name && onChange({ ...sub, name })} data-testid="sub-name" />
      </Field>
      {problem && <p className="bad small">{problem}</p>}
      <SubColorField value={subColor(p, sub.id)} disabled={!ctx.edit} onChange={(color) => onChange({ ...sub, color })} />
      <label className="small" style={{ display: "flex", gap: 6, alignItems: "flex-start" }}>
        <input
          type="checkbox"
          checked={sub.when === "cancelled"}
          disabled={!ctx.edit || (sub.when !== "cancelled" && (into.length > 0 || subsOf(p).some((x) => x.when === "cancelled")))}
          onChange={(e) => onChange(e.target.checked ? { ...sub, when: "cancelled" } : (({ when: _w, ...rest }) => rest)(sub))}
          data-testid="sub-when-cancelled"
        />
        <span>
          When cancelled
          <span className="dim"> · runs by itself when you cancel an item, after the undo: its actions run one after another (an error ends it). Nothing is sent here. One per pipeline.</span>
        </span>
      </label>
      <h4>Starts at</h4>
      {!starts.length && <p className="dim small">Nothing yet. Drag from its dot onto the first step of the sub-pipeline.</p>}
      {starts.map((e) => (
        <span className="pc-chip" key={e.to}>
          → {label(e.to)}
          {ctx.edit && (
            <button className="link" aria-label={`Unwire from ${label(e.to)}`} onClick={() => ctx.setEdges(p.edges.filter((x) => x !== e))}>
              ×
            </button>
          )}
        </span>
      ))}
      {sub.when !== "cancelled" && <h4>Sent here ({into.length})</h4>}
      {sub.when !== "cancelled" && !into.length && <p className="dim small">No output is sent here, so its steps don't run. Drag an output's dot onto this marker, or onto empty canvas and pick it.</p>}
      <ul className="pc-sub-list">
        {into.map((e) => (
          <li key={`${e.from}:${e.output ?? ""}`}>
            {label(e.from)}
            {e.output ? ` › ${e.output}` : ""}
            {lines && <span className="dim small"> · {count(e)} in the last day</span>}
            {ctx.edit && (
              <>
                {" "}
                <button className="link small" onClick={() => drawAsLine(e)} title="Draw this output's line again instead of the tag" data-testid={`draw-${e.from}-${e.output ?? "out"}`}>
                  Draw as a line
                </button>{" "}
                <button className="link" aria-label={`Unwire ${label(e.from)} ${e.output ?? ""}`} onClick={() => ctx.setEdges(p.edges.filter((x) => x !== e))}>
                  ×
                </button>
              </>
            )}
          </li>
        ))}
      </ul>
      {total !== undefined && <p className="dim small">{total} item(s) sent here in the last day.</p>}
      {ctx.edit && direct.length > 0 && (
        <div className="pc-sub-note">
          <p className="small">
            {direct.length} line{direct.length === 1 ? "" : "s"} still go{direct.length === 1 ? "es" : ""} straight to {label(start!)}.
          </p>
          <button
            className="small"
            onClick={() => {
              // In place, so the lines keep their order; an output already sent here just loses its line.
              ctx.setEdges(p.edges.flatMap((e) => (!direct.includes(e) ? [e] : into.some((x) => x.from === e.from && outOf(p, x) === outOf(p, e)) ? [] : [{ ...e, to: sub.id }])));
            }}
            data-testid="sub-take-over"
          >
            Send {direct.length === 1 ? "it" : "them"} through {sub.name}
          </button>
        </div>
      )}
      {ctx.edit && (
        <p>
          <button className="danger small" onClick={onDelete} title="Takes the marker away and draws every line sent here again" data-testid="delete-sub">
            Delete sub-pipeline
          </button>
        </p>
      )}
    </div>
  );
}

export function EdgeInspector({ edge, ctx, onDelete }: { edge: Edge; ctx: InspectorCtx; onDelete(): void }) {
  const name = (id: string) => ctx.pipeline.steps.find((s) => s.id === id)?.name ?? ctx.pipeline.triggers.find((t) => t.id === id)?.name ?? id;
  const n = ctx.live?.lines[`${edge.from}:${edge.output ?? ""}->${edge.to}`];
  // Sub-pipelines that start at this line's step alone: sending the line through one hides it and changes nothing else.
  const hideIn = subsOf(ctx.pipeline).filter((x) => {
    const starts = ctx.pipeline.edges.filter((e) => e.from === x.id);
    return starts.length === 1 && starts[0]!.to === edge.to && edge.from !== x.id && !subMembers(ctx.pipeline, x.id).includes(edge.from);
  });
  // The line becomes a line to the sub-pipeline, in place (or goes, when the output is already sent there).
  const sendThrough = (to: string) => {
    const p = ctx.pipeline;
    const same = (e: Edge) => e.from === edge.from && outOf(p, e) === outOf(p, edge);
    const already = p.edges.some((e) => same(e) && e.to === to);
    ctx.setEdges(p.edges.flatMap((e) => (same(e) && e.to === edge.to ? (already ? [] : [{ ...e, to }]) : [e])));
  };
  return (
    <div data-testid="edge-inspector">
      <h3>Line</h3>
      <p>
        {name(edge.from)}
        {edge.output ? ` (${edge.output})` : ""} → {name(edge.to)}
      </p>
      {n !== undefined && <p className="dim small">{n} item(s) took it in the last day.</p>}
      {ctx.edit && hideIn.length > 0 && (
        <p>
          {hideIn.map((x) => (
            <button key={x.id} className="small" onClick={() => sendThrough(x.id)} data-testid={`hide-in-${x.id}`}>
              Send through {x.name}
            </button>
          ))}
        </p>
      )}
      {ctx.edit && (
        <button className="danger small" onClick={onDelete} data-testid="delete-edge">
          Delete line
        </button>
      )}
    </div>
  );
}

/** An id, renamed when you leave the field or press Enter (not on every key, which would move lines mid-word). */
function IdInput({ value, onRename }: { value: string; onRename(to: string): void }) {
  const [v, setV] = useState(value);
  useEffect(() => setV(value), [value]);
  const clean = (x: string) =>
    x
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 63);
  const commit = () => {
    const to = clean(v);
    if (to && to !== value) onRename(to);
    else setV(value);
  };
  return <input className="mono" value={v} onChange={(e) => setV(e.target.value)} onBlur={commit} onKeyDown={(e) => e.key === "Enter" && commit()} data-testid="id-input" />;
}
