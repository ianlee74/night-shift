import { createContext, useContext, useEffect, useId, useState, type ReactNode } from "react";
import { applies, choicesOf, labelOf, unwrap, widgetOf, type JsonSchema } from "../shared/form";
import { cls } from "./lib";

/** Small shared pieces: states, dialogs, tabs, a JSON Schema form and a ranked model list. */

export function Err({ error }: { error: string | null | undefined }) {
  if (!error) return null;
  return (
    <p className="bad" role="alert">
      {error}
    </p>
  );
}

export function Loading({ what = "Loading…" }: { what?: string }) {
  return <section className="card dim">{what}</section>;
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="empty dim">{children}</div>;
}

/** A dialog. `sticky` ones close only from their ✕ (not Escape or a click outside), for flows where losing your place costs. */
export function Modal({ title, onClose, children, wide, sticky }: { title: string; onClose(): void; children: ReactNode; wide?: boolean; sticky?: boolean }) {
  useEffect(() => {
    if (sticky) return;
    const k = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [onClose, sticky]);
  return (
    <div className="overlay" onMouseDown={(e) => !sticky && e.target === e.currentTarget && onClose()}>
      <div className={cls("modal", wide && "wide")} role="dialog" aria-modal="true" aria-label={title}>
        <header className="modal-head">
          <h2>{title}</h2>
          <span className="grow" />
          <button className="ghost" onClick={onClose} aria-label="Close">
            ✕
          </button>
        </header>
        {children}
      </div>
    </div>
  );
}

export function Tabs<T extends string>({ tabs, value, onChange }: { tabs: readonly { id: T; label: string }[]; value: T; onChange(v: T): void }) {
  return (
    <div className="tabs" role="tablist">
      {tabs.map((t) => (
        <button key={t.id} role="tab" aria-selected={t.id === value} className={cls("tab", t.id === value && "on")} onClick={() => onChange(t.id)}>
          {t.label}
        </button>
      ))}
    </div>
  );
}

export function Toggle({ on, onChange, label, disabled }: { on: boolean; onChange(v: boolean): void; label: string; disabled?: boolean }) {
  return (
    <label className="toggle">
      <input type="checkbox" checked={on} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <span>{label}</span>
    </label>
  );
}

export function Field({ label, help, children }: { label: string; help?: ReactNode; children: ReactNode }) {
  return (
    <label className="field">
      <span className="field-label">{label}</span>
      {children}
      {help ? <span className="field-help dim">{help}</span> : null}
    </label>
  );
}

// ───────────────────────── JSON ─────────────────────────

/** Edits any value as JSON text; reports a parse error instead of a value until it's valid. */
export function JsonField({ value, onChange, rows = 6, label }: { value: unknown; onChange(v: unknown): void; rows?: number; label?: string }) {
  const [text, setText] = useState(() => JSON.stringify(value ?? null, null, 2));
  const [bad, setBad] = useState<string | null>(null);
  useEffect(() => {
    // Follow outside changes unless the text already means the same thing.
    try {
      if (JSON.stringify(JSON.parse(text)) === JSON.stringify(value ?? null)) return;
    } catch {}
    setText(JSON.stringify(value ?? null, null, 2));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [JSON.stringify(value ?? null)]);
  return (
    <>
      <textarea
        className="mono"
        rows={rows}
        aria-label={label}
        value={text}
        spellCheck={false}
        onChange={(e) => {
          setText(e.target.value);
          try {
            const v = JSON.parse(e.target.value);
            setBad(null);
            onChange(v);
          } catch (err) {
            setBad((err as Error).message);
          }
        }}
      />
      {bad && <span className="field-help bad">Not valid JSON yet: {bad}</span>}
    </>
  );
}

// ───────────────────────── settings form ─────────────────────────

export type { JsonSchema };

/**
 * A form for a module's settings schema. Every built-in module's settings become real fields:
 * choices, switches, boxes, lists with Add and Remove, and named values. Only a third-party module
 * that describes nothing (or something with no field for it) is edited as JSON, under Advanced.
 */
export function SchemaForm({ schema, value, onChange }: { schema: JsonSchema | null | undefined; value: unknown; onChange(v: unknown): void }) {
  const s = schema ? unwrap(schema) : null;
  if (!s || !s.properties) {
    return (
      <details className="advanced">
        <summary>Advanced: settings as JSON</summary>
        <p className="field-help dim">{schema ? "These settings have no form." : "This module doesn't describe its settings."} Edit them as JSON if its instructions say how.</p>
        <JsonField value={value ?? {}} onChange={onChange} label="Settings (JSON)" />
      </details>
    );
  }
  const obj = (value && typeof value === "object" && !Array.isArray(value) ? value : {}) as Record<string, unknown>;
  return (
    <div className="schema-form">
      {Object.entries(s.properties)
        .filter(([, f]) => applies(f.showWhen ?? unwrap(f).showWhen, obj, s))
        .map(([k, f]) => (
        <SchemaField key={k} name={k} schema={f} required={s.required?.includes(k) ?? false} value={obj[k]} onChange={(v) => onChange(setKey(obj, k, v))} />
      ))}
    </div>
  );
}

function setKey(obj: Record<string, unknown>, k: string, v: unknown) {
  const next = { ...obj };
  if (v === undefined) delete next[k];
  else next[k] = v;
  return next;
}

const show = (v: unknown, choices: { value: unknown; label: string }[] | null) =>
  choices?.find((c) => c.value === v)?.label ?? (typeof v === "boolean" ? (v ? "on" : "off") : String(v));

/**
 * Values text fields offer while typing, by the field's `suggest` name ("model", "kind",
 * "slackChannel"). The app fills it from what's configured; typing anything else still works. A
 * suggestion with a label is offered by its label ("#general") and saved as its value (C0123ABCD).
 */
export type Suggestion = string | { value: string; label: string };
export const Suggestions = createContext<Record<string, Suggestion[]>>({});

const sugValue = (x: Suggestion) => (typeof x === "string" ? x : x.value);
const sugLabel = (x: Suggestion) => (typeof x === "string" ? undefined : x.label);

/** The datalist for a text box's suggestions, and what the typed value stands for (e.g. "#general"). */
function SuggestList({ id, list }: { id: string; list: Suggestion[] }) {
  if (!list.length) return null;
  return (
    <datalist id={id}>
      {list.map((x) => (
        <option key={sugValue(x)} value={sugValue(x)} label={sugLabel(x)}>
          {sugLabel(x)}
        </option>
      ))}
    </datalist>
  );
}
/** A typed name ("builds", "#builds") that matches a labelled suggestion becomes its value. */
const sugName = (t: string) => t.replace(/^[#🔒\s]+/u, "").replace(/\s*\(.*\)$/, "").trim().toLowerCase();
function resolveTyped(v: unknown, list: Suggestion[]) {
  if (typeof v !== "string" || !v.trim()) return v;
  const hit = list.find((x) => typeof x !== "string" && sugName(x.label) === sugName(v));
  return hit ? sugValue(hit) : v;
}
function SuggestMeaning({ value, list }: { value: unknown; list: Suggestion[] }) {
  const hit = list.find((x) => typeof x !== "string" && x.value === value);
  return hit ? <span className="field-help dim">{sugLabel(hit)}</span> : null;
}

/**
 * The models a form's `suggest: "model"` fields pick from: the models of the provider being edited.
 * `empty` says why there are none (e.g. not saved yet); the field is then a locked dropdown. With
 * no context at all (a form that isn't a provider's), those fields are plain text boxes. With
 * `hide`, they aren't shown (Settings → AI: each job's chain names its model instead).
 */
export const ModelChoices = createContext<{ models: ModelInfoLite[]; empty: string; hide?: boolean } | null>(null);

/** A model picked from a provider's listed models; a value saved earlier stays listed as "(saved)". */
export function ModelPick({ value, models, blank, empty, label, onChange }: { value: string | undefined; models: ModelInfoLite[]; blank: string; empty: string; label?: string; onChange(v: string | undefined): void }) {
  const v = value ?? "";
  return (
    <select className="mono" aria-label={label} value={v} disabled={!models.length} title={models.length ? undefined : empty} onChange={(e) => onChange(e.target.value || undefined)}>
      <option value="">{models.length ? blank : `${blank} (${empty})`}</option>
      {v && !models.some((m) => m.id === v) && <option value={v}>{`${v} (saved)`}</option>}
      {models.filter((m) => !m.hidden || m.id === v).map((m) => (
        <option key={m.id} value={m.id}>
          {m.title && m.title !== m.id ? `${m.title} (${m.id})` : m.id}
        </option>
      ))}
    </select>
  );
}

function SchemaField({ name, schema, required, value, onChange }: { name: string; schema: JsonSchema; required: boolean; value: unknown; onChange(v: unknown): void }) {
  const s = unwrap(schema);
  const suggest = (schema.suggest ?? s.suggest) as string;
  const suggestions = useContext(Suggestions)[suggest] ?? [];
  const modelChoices = useContext(ModelChoices);
  const listId = useId();
  const label = `${labelOf(name, schema)}${required && s.default === undefined ? " *" : ""}`;
  const help = schema.description ?? s.description;
  const widget = widgetOf(name, schema);
  const choices = choicesOf(s);
  const hasDefault = s.default !== undefined && s.default !== null && typeof s.default !== "object";
  const placeholder = hasDefault ? `Default: ${show(s.default, choices)}` : undefined;
  switch (widget) {
    case "select":
      return (
        <Field label={label} help={help}>
          <select value={value === undefined || value === null ? "" : String(value)} onChange={(e) => onChange(e.target.value === "" ? undefined : choices!.find((o) => String(o.value) === e.target.value)?.value)}>
            <option value="">{placeholder ?? "Not set"}</option>
            {choices!.map((o) => (
              <option key={String(o.value)} value={String(o.value)}>
                {o.label}
              </option>
            ))}
          </select>
        </Field>
      );
    case "checks": {
      const opts = choicesOf(unwrap(s.items!))!;
      const list = Array.isArray(value) ? value : Array.isArray(s.default) ? s.default : [];
      return (
        <fieldset className="sub">
          <legend>{label}</legend>
          {help && <p className="field-help dim">{help}</p>}
          {opts.map((o) => (
            <Toggle
              key={String(o.value)}
              label={o.label}
              on={list.includes(o.value)}
              onChange={(on) => onChange(on ? [...list, o.value] : list.filter((x) => x !== o.value))}
            />
          ))}
        </fieldset>
      );
    }
    case "toggle": {
      const on = value === undefined || value === null ? s.default === true : !!value;
      return (
        <div className="field">
          <Toggle on={on} onChange={onChange} label={label} />
          {help && <span className="field-help dim">{help}</span>}
        </div>
      );
    }
    case "text":
    case "longtext":
      if (widget === "text" && suggest === "model" && modelChoices?.hide) return null;
      if (widget === "text" && suggest === "model" && modelChoices)
        return (
          <Field label={label} help={help}>
            <ModelPick value={value as string | undefined} models={modelChoices.models} empty={modelChoices.empty} blank={placeholder ?? "Not set"} label={label} onChange={onChange} />
          </Field>
        );
      return (
        <Field label={label} help={help}>
          {widget === "longtext" ? (
            <textarea rows={5} value={(value as string) ?? ""} placeholder={placeholder} onChange={(e) => onChange(e.target.value === "" ? undefined : e.target.value)} />
          ) : (
            <>
              <input
                list={suggestions.length ? listId : undefined}
                value={(value as string) ?? ""}
                placeholder={placeholder}
                onChange={(e) => onChange(e.target.value === "" ? undefined : e.target.value)}
                onBlur={() => {
                  const r = resolveTyped(value, suggestions);
                  if (r !== value) onChange(r);
                }}
              />
              <SuggestList id={listId} list={suggestions} />
              <SuggestMeaning value={value} list={suggestions} />
            </>
          )}
        </Field>
      );
    case "number":
      return (
        <Field label={label} help={help}>
          <input
            type="number"
            step={typeOfS(s) === "integer" ? 1 : "any"}
            min={s.minimum}
            max={s.maximum}
            value={value === undefined || value === null ? "" : String(value)}
            placeholder={placeholder}
            onChange={(e) => onChange(e.target.value === "" ? undefined : Number(e.target.value))}
          />
        </Field>
      );
    case "list":
      return <ListField label={label} help={help} items={s.items!} value={value} fallback={s.default} onChange={onChange} />;
    case "rows":
      return <RowsField label={label} help={help} items={s.items!} value={value} onChange={onChange} />;
    case "pairs":
      return <PairsField label={label} help={help} value={value} onChange={onChange} />;
    case "group":
      return (
        <fieldset className="sub">
          <legend>{label}</legend>
          {help && <p className="field-help dim">{help}</p>}
          <SchemaForm schema={s} value={value} onChange={(v) => onChange(v && typeof v === "object" && !Object.keys(v).length ? undefined : v)} />
        </fieldset>
      );
    default:
      return (
        <details className="advanced">
          <summary>{label} (advanced)</summary>
          {help && <p className="field-help dim">{help}</p>}
          <JsonField value={value ?? s.default ?? null} onChange={onChange} rows={4} label={label} />
        </details>
      );
  }
}

const typeOfS = (s: JsonSchema) => (Array.isArray(s.type) ? s.type.find((t) => t !== "null") : s.type);

/** A list of words or numbers: one box each, with Add and Remove. */
function ListField({ label, help, items, value, fallback, onChange }: { label: string; help?: string; items: JsonSchema; value: unknown; fallback: unknown; onChange(v: unknown): void }) {
  const suggestions = useContext(Suggestions)[(items.suggest ?? unwrap(items).suggest) as string] ?? [];
  const listId = useId();
  const set = Array.isArray(value);
  const list = (set ? value : Array.isArray(fallback) ? fallback : []) as unknown[];
  const num = typeOfS(unwrap(items)) !== "string";
  const save = (xs: unknown[]) => onChange(xs.length || set ? xs : undefined);
  return (
    <fieldset className="sub">
      <legend>{label}</legend>
      {help && <p className="field-help dim">{help}</p>}
      {!set && list.length > 0 && <p className="field-help dim">Using the default.</p>}
      {list.map((x, i) => (
        <div className="row" key={i}>
          <input
            className="grow"
            type={num ? "number" : "text"}
            aria-label={`${label} ${i + 1}`}
            list={!num && suggestions.length ? listId : undefined}
            value={x === undefined || x === null ? "" : String(x)}
            onChange={(e) => save(list.map((y, j) => (j === i ? (num ? Number(e.target.value) : e.target.value) : y)))}
            onBlur={() => {
              const r = resolveTyped(x, suggestions);
              if (r !== x) save(list.map((y, j) => (j === i ? r : y)));
            }}
          />
          <SuggestMeaning value={x} list={suggestions} />
          <button type="button" className="ghost" aria-label={`Remove ${label} ${i + 1}`} onClick={() => save(list.filter((_, j) => j !== i))}>
            Remove
          </button>
        </div>
      ))}
      {!num && <SuggestList id={listId} list={suggestions} />}
      <div className="row">
        <button type="button" onClick={() => onChange([...list, num ? 0 : ""])}>
          Add
        </button>
        {set && fallback !== undefined && (
          <button type="button" className="ghost" onClick={() => onChange(undefined)}>
            Use the default
          </button>
        )}
      </div>
    </fieldset>
  );
}

/** A list of things that each have their own fields (e.g. a connector's repos). */
function RowsField({ label, help, items, value, onChange }: { label: string; help?: string; items: JsonSchema; value: unknown; onChange(v: unknown): void }) {
  const list = (Array.isArray(value) ? value : []) as unknown[];
  const one = unwrap(items).title ?? "one";
  return (
    <fieldset className="sub">
      <legend>{label}</legend>
      {help && <p className="field-help dim">{help}</p>}
      {list.map((x, i) => (
        <div className="card nested" key={i}>
          <div className="row">
            <strong>
              {label} {i + 1}
            </strong>
            <span className="grow" />
            <button type="button" className="ghost" onClick={() => onChange(list.filter((_, j) => j !== i))}>
              Remove
            </button>
          </div>
          <SchemaForm schema={items} value={x} onChange={(v) => onChange(list.map((y, j) => (j === i ? v : y)))} />
        </div>
      ))}
      <button type="button" onClick={() => onChange([...list, {}])}>
        Add {one === "one" ? "another" : one.toLowerCase()}
      </button>
    </fieldset>
  );
}

/** Names with values, e.g. environment variables or headers. */
function PairsField({ label, help, value, onChange }: { label: string; help?: string; value: unknown; onChange(v: unknown): void }) {
  const pairs = Object.entries((value && typeof value === "object" ? value : {}) as Record<string, unknown>);
  const save = (ps: [string, unknown][]) => onChange(ps.length ? Object.fromEntries(ps) : undefined);
  return (
    <fieldset className="sub">
      <legend>{label}</legend>
      {help && <p className="field-help dim">{help}</p>}
      {pairs.map(([k, v], i) => (
        <div className="row" key={i}>
          <input aria-label={`${label} name ${i + 1}`} placeholder="Name" value={k} onChange={(e) => save(pairs.map((p, j) => (j === i ? [e.target.value, p[1]] : p)))} />
          <input className="grow" aria-label={`${label} value ${i + 1}`} placeholder="Value" value={v && typeof v === "object" ? JSON.stringify(v) : String(v ?? "")} onChange={(e) => save(pairs.map((p, j) => (j === i ? [p[0], e.target.value] : p)))} />
          <button type="button" className="ghost" onClick={() => save(pairs.filter((_, j) => j !== i))}>
            Remove
          </button>
        </div>
      ))}
      <button type="button" onClick={() => save([...pairs, [pairs.some(([k]) => k === "") ? `name${pairs.length + 1}` : "", ""]])}>
        Add
      </button>
    </fieldset>
  );
}

// ───────────────────────── ranked model choices ─────────────────────────

export interface PriceRatesLite {
  input?: number;
  output?: number;
  cacheRead?: number;
  cacheWrite?: number;
}
export interface PriceLite extends PriceRatesLite {
  image?: number;
  longContext?: PriceRatesLite & { above: number };
}
export interface ModelInfoLite {
  id: string;
  title?: string;
  capabilities: string[];
  price?: PriceLite;
  /** vendor: read from the vendor; built-in: Night Shift's copy; earlier: an earlier read; owner: set by you. */
  priceFrom?: "vendor" | "built-in" | "earlier" | "owner";
  priceAt?: number;
  /** An alias: the version it points to now. */
  aliasOf?: string;
  /** The family an alias and its versions share. */
  family?: string;
  /** Turned off in Settings → AI: not offered in model lists. */
  hidden?: boolean;
}
export type ModelsByProvider = Record<string, { name: string; type: string; error?: string; models: ModelInfoLite[]; listedAt?: number | null }>;
export interface Choice {
  provider: string;
  model?: string;
  /** A later step: only while today's spend on it standing in is under this. */
  maxDailyUsd?: number;
  switchBack?: boolean;
}

/**
 * The capability a task kind needs from its models (others list every model). Image generation
 * lists every model too: vendors don't reliably say which models make images, so the owner picks.
 */
export function capsFor(task: string): string[] | null {
  if (task === "decide") return ["decide", "ask"];
  if (task === "build") return ["agent"];
  return null;
}

const enc = (c: Choice) => `${c.provider}|${c.model ?? ""}`;
const dec = (v: string): Choice => {
  const [provider, ...rest] = v.split("|");
  const model = rest.join("|");
  return { provider: provider!, ...(model ? { model } : {}) };
};

/**
 * A ranked list of provider/model choices. The first available one is used. Dropdowns list the
 * models with the capability the task needs, grouped by provider; a choice saved earlier stays
 * listed even when it isn't offered any more.
 */
export function ChoiceList({
  value,
  onChange,
  models,
  task,
  emptyText = "Uses the default.",
}: {
  value: Choice[];
  onChange(v: Choice[]): void;
  models: ModelsByProvider | null;
  task: string;
  emptyText?: string;
}) {
  const need = capsFor(task);
  const options = (current?: Choice) => {
    const groups = Object.entries(models ?? {}).map(([pid, p]) => {
      const ms = p.models.filter((m) => (!m.hidden || (current?.provider === pid && current.model === m.id)) && (!need || m.capabilities.some((c) => need.includes(c))));
      return { pid, name: p.name, ms };
    });
    const known = current && groups.some((g) => g.pid === current.provider && (!current.model || g.ms.some((m) => m.id === current.model)));
    return (
      <>
        {current && !known && <option value={enc(current)}>{`${current.provider}${current.model ? ` / ${current.model}` : ""} (saved)`}</option>}
        {groups.map((g) => (
          <optgroup key={g.pid} label={g.name}>
            {!need && task !== "image" && <option value={enc({ provider: g.pid })}>{`${g.name}: its default model`}</option>}
            {g.ms.map((m) => (
              <option key={m.id} value={enc({ provider: g.pid, model: m.id })}>
                {m.title && m.title !== m.id ? `${m.title} (${m.id})` : m.id}
              </option>
            ))}
          </optgroup>
        ))}
      </>
    );
  };
  const anyOffered = Object.values(models ?? {}).some((p) => p.models.some((m) => !m.hidden && (!need || m.capabilities.some((c) => need.includes(c)))));
  const move = (i: number, d: number) => {
    const next = [...value];
    const [x] = next.splice(i, 1);
    next.splice(i + d, 0, x!);
    onChange(next);
  };
  return (
    <div className="choices">
      {!value.length && <div className="dim">{emptyText}</div>}
      <ol>
        {value.map((c, i) => (
          <li key={i}>
            <select aria-label={`Choice ${i + 1}`} value={enc(c)} onChange={(e) => onChange(value.map((x, j) => (j === i ? dec(e.target.value) : x)))}>
              {options(c)}
            </select>
            <button className="ghost" disabled={i === 0} onClick={() => move(i, -1)} aria-label="Move up">
              ↑
            </button>
            <button className="ghost" disabled={i === value.length - 1} onClick={() => move(i, 1)} aria-label="Move down">
              ↓
            </button>
            <button className="ghost" onClick={() => onChange(value.filter((_, j) => j !== i))} aria-label="Remove">
              ✕
            </button>
          </li>
        ))}
      </ol>
      {models && !anyOffered && need ? (
        <div className="warn-box">
          No account has a model tagged {need.join(" or ")}. Add one, or tag a model in Settings → AI → Accounts &amp; models.
        </div>
      ) : (
        <select
          aria-label="Add a choice"
          value=""
          onChange={(e) => {
            if (!e.target.value) return;
            onChange([...value, dec(e.target.value)]);
          }}
        >
          <option value="">{value.length ? "Add a fallback…" : "Choose…"}</option>
          {options()}
        </select>
      )}
    </div>
  );
}

/** Edits a worker's or pipeline's model overrides by task kind. */
export function ModelOverrides({ value, onChange, models, tasks }: { value: Record<string, Choice[]> | undefined; onChange(v: Record<string, Choice[]> | undefined): void; models: ModelsByProvider | null; tasks: string[] }) {
  const v = value ?? {};
  return (
    <div className="overrides">
      {tasks.map((t) => (
        <div key={t} className="override-row">
          <div className="override-task">{t}</div>
          <ChoiceList
            task={t}
            models={models}
            value={v[t] ?? []}
            emptyText={t === "default" ? "Uses the app's lists." : "Uses the default."}
            onChange={(list) => {
              const next = { ...v };
              if (list.length) next[t] = list;
              else delete next[t];
              onChange(Object.keys(next).length ? next : undefined);
            }}
          />
        </div>
      ))}
    </div>
  );
}
