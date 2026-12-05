import { useEffect, useState, type ReactNode } from "react";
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

export function Modal({ title, onClose, children, wide }: { title: string; onClose(): void; children: ReactNode; wide?: boolean }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [onClose]);
  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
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

// ───────────────────────── JSON Schema form ─────────────────────────

export type JsonSchema = {
  type?: string | string[];
  properties?: Record<string, JsonSchema>;
  required?: string[];
  items?: JsonSchema;
  enum?: unknown[];
  const?: unknown;
  default?: unknown;
  description?: string;
  title?: string;
  anyOf?: JsonSchema[];
  oneOf?: JsonSchema[];
  minimum?: number;
  maximum?: number;
};

const typeOf = (s: JsonSchema) => (Array.isArray(s.type) ? s.type.find((t) => t !== "null") : s.type);
const words = (k: string) => k.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[_-]+/g, " ").replace(/^./, (c) => c.toUpperCase());

/** A form for a module's config schema. Anything it can't draw as a field is edited as JSON. */
export function SchemaForm({ schema, value, onChange }: { schema: JsonSchema | null | undefined; value: unknown; onChange(v: unknown): void }) {
  if (!schema || typeOf(schema) !== "object" || !schema.properties) {
    return (
      <Field label="Settings (JSON)" help={schema ? undefined : "This module doesn't describe its settings; edit them as JSON."}>
        <JsonField value={value ?? {}} onChange={onChange} label="Settings (JSON)" />
      </Field>
    );
  }
  const obj = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
  return (
    <div className="schema-form">
      {Object.entries(schema.properties).map(([k, s]) => (
        <SchemaField key={k} name={k} schema={s} required={schema.required?.includes(k) ?? false} value={obj[k]} onChange={(v) => onChange(setKey(obj, k, v))} />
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

function SchemaField({ name, schema, required, value, onChange }: { name: string; schema: JsonSchema; required: boolean; value: unknown; onChange(v: unknown): void }) {
  const label = `${schema.title ?? words(name)}${required ? " *" : ""}`;
  const help = schema.description;
  const t = typeOf(schema);
  const placeholder = schema.default !== undefined && typeof schema.default !== "object" ? `default: ${String(schema.default)}` : undefined;
  const opts = schema.enum ?? (schema.anyOf?.every((x) => x.const !== undefined) ? schema.anyOf.map((x) => x.const) : undefined);
  if (opts) {
    return (
      <Field label={label} help={help}>
        <select value={value === undefined ? "" : String(value)} onChange={(e) => onChange(e.target.value === "" ? undefined : opts.find((o) => String(o) === e.target.value))}>
          <option value="">{placeholder ?? "(not set)"}</option>
          {opts.map((o) => (
            <option key={String(o)} value={String(o)}>
              {String(o)}
            </option>
          ))}
        </select>
      </Field>
    );
  }
  if (t === "boolean") {
    const on = value === undefined ? schema.default === true : !!value;
    return (
      <div className="field">
        <Toggle on={on} onChange={onChange} label={label} />
        {help && <span className="field-help dim">{help}</span>}
      </div>
    );
  }
  if (t === "string") {
    const long = /prompt|instruction|template|body|text/i.test(name);
    return (
      <Field label={label} help={help}>
        {long ? (
          <textarea rows={5} value={(value as string) ?? ""} placeholder={placeholder} onChange={(e) => onChange(e.target.value === "" ? undefined : e.target.value)} />
        ) : (
          <input value={(value as string) ?? ""} placeholder={placeholder} onChange={(e) => onChange(e.target.value === "" ? undefined : e.target.value)} />
        )}
      </Field>
    );
  }
  if (t === "number" || t === "integer") {
    return (
      <Field label={label} help={help}>
        <input
          type="number"
          step={t === "integer" ? 1 : "any"}
          min={schema.minimum}
          max={schema.maximum}
          value={value === undefined || value === null ? "" : String(value)}
          placeholder={placeholder}
          onChange={(e) => onChange(e.target.value === "" ? undefined : Number(e.target.value))}
        />
      </Field>
    );
  }
  if (t === "array" && schema.items && ["string", "number", "integer"].includes(typeOf(schema.items) ?? "") && !schema.items.enum) {
    const list = Array.isArray(value) ? value : [];
    const num = typeOf(schema.items) !== "string";
    return (
      <Field label={label} help={help ? `${help} (one per line)` : "One per line."}>
        <textarea
          rows={Math.min(8, Math.max(2, list.length + 1))}
          value={list.join("\n")}
          onChange={(e) => {
            const xs = e.target.value.split(/\r?\n/).filter((x) => x.trim() !== "");
            onChange(xs.length ? (num ? xs.map(Number) : xs) : undefined);
          }}
        />
      </Field>
    );
  }
  if (t === "object" && schema.properties) {
    return (
      <fieldset className="sub">
        <legend>{label}</legend>
        {help && <p className="field-help dim">{help}</p>}
        <SchemaForm schema={schema} value={value} onChange={onChange} />
      </fieldset>
    );
  }
  return (
    <Field label={`${label} (JSON)`} help={help}>
      <JsonField value={value ?? schema.default ?? null} onChange={onChange} rows={4} label={label} />
    </Field>
  );
}

// ───────────────────────── ranked model choices ─────────────────────────

export interface ModelInfoLite {
  id: string;
  title?: string;
  capabilities: string[];
  price?: Record<string, number>;
}
export type ModelsByProvider = Record<string, { name: string; type: string; error?: string; models: ModelInfoLite[] }>;
export interface Choice {
  provider: string;
  model?: string;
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
      const ms = p.models.filter((m) => !need || m.capabilities.some((c) => need.includes(c)));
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
  const anyOffered = Object.values(models ?? {}).some((p) => p.models.some((m) => !need || m.capabilities.some((c) => need.includes(c))));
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
          No configured provider has a model tagged {need.join(" or ")}. Add a provider, or tag a model on the Models tab.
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
