import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Field, Toggle, type ModelsByProvider } from "../../../components";
import { FieldText } from "../../../FieldText";
import { useTools } from "../../../ToolInput";
import { fieldsBefore, groupLabel, type FieldOffer } from "../fields";
import { ms, useCall } from "../../../lib";
import { pairRow, type PairRow } from "../../../pairs";
import { RawInput } from "../RawInput";
import { readChoices, writeChoices } from "../raw-text";
import { freshName, rowsProblem, shownRows, valueOf } from "../rows";
import type { Connector, Rule, Step } from "../types";
import type { InspectorCtx } from "./ctx";

/** The small editors the inspector is made of. */

export const FIELD_TYPES = ["text", "number", "boolean", "url", "list", "object", "any", "questions"] as const;

/** Your own note on how a step or trigger differs from the sample it came from. */
export function CustomizationNoteField({ value, onChange, testid }: { value?: string; onChange(note: string | undefined): void; testid: string }) {
  return (
    <Field label="Customization note" help="What you changed from the original sample, to double-check when you upgrade. Shows as a note icon on the canvas; it changes nothing that runs.">
      <textarea rows={2} maxLength={2000} value={value ?? ""} onChange={(e) => onChange(e.target.value.trim() ? e.target.value : undefined)} data-testid={testid} />
    </Field>
  );
}

/** A step's repo: picked from its project's repos, or typed when the project has no boundary to list them. */
export function RepoInput({ value, connector, project, onChange }: { value?: string; connector: string; project?: string; onChange(repo: string | undefined): void }) {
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
export const needsAgent = (s: Step) => (s.kind === "build" && s.mode === "agent") || (s.grants ?? []).length > 0;

/**
 * A step's model: "auto", a provider ("its default model") or "provider/model", picked from the
 * models every configured AI provider lists. Agent steps list only models tagged "agent". A value
 * saved earlier stays listed even when no provider offers it any more.
 */
/** Which models a step's Model list offers: agents, LLMs that give structured answers, or decision makers. */
export type ModelUse = "agent" | "ask" | "decide";
export const MODEL_FITS: Record<ModelUse, (caps: string[]) => boolean> = {
  agent: (c) => c.includes("agent"),
  // Language models: every model but decision makers that answer nothing else.
  ask: (c) => !c.includes("decide") || c.includes("ask") || c.includes("agent"),
  decide: (c) => c.includes("decide") || c.includes("ask"),
};

export function ModelSelect({ value, models, use, onChange }: { value: string; models: ModelsByProvider | null | undefined; use: ModelUse; onChange(v: string): void }) {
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

export function List({ value, onChange, placeholder, testid, fields }: { value: string[]; onChange(v: string[]): void; placeholder?: string; testid?: string; fields?: { offered: FieldOffer[]; known: Set<string> } }) {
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

export interface SkillInfo {
  id: string;
  name: string;
  description: string;
}

/** An agent step's plugin skills: every installed skill, or the ones ticked. */
export function SkillPicker({ value, onChange }: { value: string[]; onChange(v: string[]): void }) {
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

export function Rules({ value, onChange }: { value: Rule[]; onChange(v: Rule[]): void }) {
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
export function FieldsHere({ fields }: { fields: FieldOffer[] }) {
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
export function useFieldsBefore(ctx: InspectorCtx, stepId: string) {
  return useMemo(
    () => fieldsBefore(ctx.pipeline, stepId, (ty) => ctx.itemData?.(ty) ?? null, (id) => ctx.connectors.find((c) => c.id === id)?.type),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [ctx.pipeline, ctx.connectors, stepId],
  );
}

/** Rows of a name and something about it, kept as typed while they say what the draft holds (rows.ts). */
export function NamedRows({ value, onChange, fresh, add, namePlaceholder, children }: { value: Record<string, unknown>; onChange(v: Record<string, unknown>): void; fresh: unknown; add: string; namePlaceholder: string; children(value: unknown, set: (v: unknown) => void): ReactNode }) {
  // The rows on screen. Kept between renders, so the box being typed in stays the same box.
  const last = useRef<PairRow[] | null>(null);
  const rows = (last.current = shownRows(last.current, value));
  // Not every change to the rows changes the draft, so they're drawn again by themselves.
  const [, drawAgain] = useState(0);
  const put = (next: PairRow[]) => {
    last.current = next;
    drawAgain((n) => n + 1);
    onChange(valueOf(next));
  };
  const patch = (id: number, p: Partial<PairRow>) => put(rows.map((x) => (x.id === id ? { ...x, ...p } : x)));
  const problem = rowsProblem(rows);
  return (
    <div className="pc-rows">
      {rows.map((x) => (
        <div className="pc-row" key={x.id}>
          <input className="mono" value={x.name} placeholder={namePlaceholder} aria-label="Field name" onChange={(e) => patch(x.id, { name: e.target.value })} />
          {children(x.value, (v) => patch(x.id, { value: v }))}
          <button className="ghost" aria-label={`Remove ${x.name || "field"}`} onClick={() => put(rows.filter((y) => y.id !== x.id))}>
            ×
          </button>
        </div>
      ))}
      {problem && (
        <span className="bad small" role="alert">
          {problem}
        </span>
      )}
      <div>
        <button className="ghost small" onClick={() => put([...rows, pairRow(freshName(rows), fresh)])}>
          {add}
        </button>
      </div>
    </div>
  );
}

/** Fields a step writes: name and type (a list of choices is an enum). */
export function Writes({ value, onChange }: { value: Record<string, unknown>; onChange(v: Record<string, unknown>): void }) {
  return (
    <NamedRows value={value} onChange={onChange} fresh="text" add="+ Add field" namePlaceholder="field_name">
      {(t, set) => {
        const choices = t && typeof t === "object" && Array.isArray((t as { enum?: unknown }).enum) ? (t as { enum: string[] }).enum : null;
        return (
          <>
            <select value={choices ? "choices" : String(t)} aria-label="Type" onChange={(e) => set(e.target.value === "choices" ? { enum: ["a", "b"] } : e.target.value)} style={{ maxWidth: 100 }}>
              {FIELD_TYPES.map((x) => (
                <option key={x}>{x}</option>
              ))}
              <option value="choices">choices</option>
            </select>
            {choices && <RawInput value={choices} read={readChoices} write={writeChoices} onChange={(v) => set({ enum: v })} aria-label="Choices, comma separated" placeholder="low, high" />}
          </>
        );
      }}
    </NamedRows>
  );
}

/** Fields saved from a tool's result: field name → path in the result. */
export function Save({ value, onChange }: { value: Record<string, string>; onChange(v: Record<string, string>): void }) {
  return (
    <NamedRows value={value} onChange={(v) => onChange(v as Record<string, string>)} fresh="" add="+ Save a field" namePlaceholder="field">
      {(path, set) => (
        <>
          <span className="dim small">←</span>
          <input className="mono" value={String(path)} placeholder="path, e.g. url" aria-label="Path in the result" onChange={(e) => set(e.target.value)} />
        </>
      )}
    </NamedRows>
  );
}

export function ConnectorSelect({ value, onChange, connectors, none = "Choose…" }: { value?: string; onChange(v: string | undefined): void; connectors: Connector[]; none?: string }) {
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

export function ToolSelect({ connector, value, onChange, access }: { connector?: string; value?: string; onChange(v: string | undefined): void; access?: "read" | "write" }) {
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

/** An id, renamed when you leave the field or press Enter (not on every key, which would move lines mid-word). One another box has is refused, and what was typed stays to be changed. */
export function IdInput({ value, problem, onRename }: { value: string; problem(to: string): string | null; onRename(to: string): void }) {
  const [v, setV] = useState(value);
  const [bad, setBad] = useState<string | null>(null);
  useEffect(() => (setV(value), setBad(null)), [value]);
  const clean = (x: string) =>
    x
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 63);
  const commit = () => {
    const to = clean(v);
    const no = to ? problem(to) : null;
    setBad(no);
    if (no) return;
    if (to && to !== value) onRename(to);
    else setV(value);
  };
  return (
    <>
      <input className="mono" value={v} aria-invalid={!!bad || undefined} onChange={(e) => (setV(e.target.value), setBad(null))} onBlur={commit} onKeyDown={(e) => e.key === "Enter" && commit()} data-testid="id-input" />
      {bad && (
        <span className="bad small" role="alert" data-testid="id-problem">
          {bad}
        </span>
      )}
    </>
  );
}

/** What useFieldsBefore gives: the fields to offer at a step, and every known one. */
export type FieldsBefore = ReturnType<typeof useFieldsBefore>;
