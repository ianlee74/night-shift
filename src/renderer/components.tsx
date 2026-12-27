import { createContext, useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type InputHTMLAttributes, type ReactNode, type RefObject } from "react";
import { FieldText } from "./FieldText";
import type { FieldOffer } from "./template";
import { applies, choicesOf, choicesWithSaved, isOptional, labelOf, unwrap, widgetOf, type JsonSchema } from "../shared/form";
import { cls } from "./lib";
import { trendOf, type TrendInfo } from "../shared/trend";
import { objectToRows, pairRow, repeatedNames, rowsToObject, type PairRow } from "./pairs";
import { rove } from "./roving";
import { Toggle } from "./toggle";
import { useUnsaved } from "./unsaved";
import { WindowControls } from "./WindowControls";
export { CheckField, Toggle } from "./toggle";

/** Small shared pieces: states, dialogs, tabs, a JSON Schema form and a ranked model list. */

/** A ▲/▼ after a figure comparing it with a previous one. Draws nothing for flat or unknown. */
export function TrendArrow({ cur, prev, lowerIsBetter, flatBelowPct, title, testId }: { cur: number | null | undefined; prev: number | null | undefined; lowerIsBetter?: boolean; flatBelowPct?: number; title: (t: TrendInfo) => string; testId?: string }) {
  const t = trendOf(cur, prev, { lowerIsBetter, flatBelowPct });
  if (!t || t.dir === "flat") return null;
  const text = title(t);
  // Up from nothing is neither better nor worse, so it takes no colour.
  return (
    <span className={cls("trend", t.pct === null ? null : t.tone)} role="img" title={text} aria-label={text} data-testid={testId}>
      {t.dir === "up" ? "▲" : "▼"}
    </span>
  );
}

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

/**
 * A dialog: the browser's own, so the page behind it can't be reached, Escape closes only the
 * topmost one, and closing gives the focus back to what opened it. It starts on `focus`, else on its
 * first field, else on the dialog itself (so it's read out). `sticky` ones close only from their ✕
 * (not Escape or a click outside), for flows where losing your place costs.
 */
export function Modal({ title, onClose, children, wide, full, sticky, focus, testId }: { title: string; onClose(): void; children: ReactNode; wide?: boolean; full?: boolean; sticky?: boolean; focus?: RefObject<HTMLElement | null>; testId?: string }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const d = dialog.current;
    if (!d) return;
    d.showModal();
    const first = focus?.current ?? box.current?.querySelector<HTMLElement>("input:not([type=hidden]):not(:disabled), select:not(:disabled), textarea:not(:disabled)") ?? box.current;
    first?.focus({ preventScroll: true });
    // Closing it before it leaves the page is what gives the focus back.
    return () => d.close();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <dialog
      ref={dialog}
      className="overlay"
      aria-label={title}
      data-testid={testId}
      onMouseDown={(e) => !sticky && e.target === e.currentTarget && onClose()}
      onKeyDown={(e) => {
        if (e.key !== "Escape") return;
        // Only this dialog's: not the one it was opened from, nor a list in it that has just closed.
        e.stopPropagation();
        if (e.defaultPrevented) return;
        e.preventDefault();
        if (!sticky) onClose();
      }}
      onCancel={(e) => {
        if (e.target !== e.currentTarget) return;
        e.preventDefault();
        if (!sticky) onClose();
      }}
      onClose={(e) => {
        // The browser may close it on a second Escape whatever we say.
        if (e.target !== e.currentTarget || dialog.current?.open) return;
        if (sticky) dialog.current?.showModal();
        else onClose();
      }}
    >
      <WindowControls inDialog />
      <div ref={box} tabIndex={-1} className={cls("modal", wide && "wide", full && "full")}>
        <header className="modal-head">
          <h2>{title}</h2>
          <span className="grow" />
          <button className="ghost" onClick={onClose} aria-label="Close">
            ✕
          </button>
        </header>
        {children}
      </div>
    </dialog>
  );
}

/**
 * Asks before something that can't be taken back. Starts on the button that changes nothing.
 * `confirm` says what will happen ("Uninstall"), never just "OK".
 */
export function ConfirmDialog({
  title,
  children,
  confirm,
  keep = "Cancel",
  busy,
  error,
  onConfirm,
  onClose,
  testId,
}: {
  title: string;
  children: ReactNode;
  confirm: string;
  keep?: string;
  busy?: boolean;
  error?: string | null;
  onConfirm(): void;
  onClose(): void;
  testId?: string;
}) {
  const safe = useRef<HTMLButtonElement>(null);
  return (
    <Modal title={title} onClose={onClose} focus={safe} testId={testId}>
      {children}
      <Err error={error} />
      <div className="row">
        <span className="grow" />
        <button ref={safe} onClick={onClose}>
          {keep}
        </button>
        <button className="danger" disabled={busy} onClick={onConfirm} data-testid={testId && `${testId}-yes`}>
          {confirm}
        </button>
      </div>
    </Modal>
  );
}

/** How the last action went ("Saved."), read out by screen readers when it changes and gone after a while. */
export function StatusText({ text, stay, className, testId }: { text: string | null | undefined; stay?: boolean; className?: string; testId?: string }) {
  const [gone, setGone] = useState<string | null>(null);
  useEffect(() => {
    setGone(null);
    if (!text || stay) return;
    const t = setTimeout(() => setGone(text), 8000);
    return () => clearTimeout(t);
  }, [text, stay]);
  // Always on the page: a live region that arrives with its text isn't read out.
  return (
    <span role="status" className={className ?? "ok-text small"} data-testid={testId}>
      {text && gone !== text ? text : ""}
    </span>
  );
}

/** Shown on a form whose saved copy was changed elsewhere while it had edits. Saving waits for the choice. */
export function ConflictNote({ what, draft }: { what: string; draft: { conflict: boolean; revert(): void; keepMine(): void } }) {
  if (!draft.conflict) return null;
  return (
    <div className="warn-box row" role="alert" data-testid="draft-conflict">
      <span className="grow">{what} was changed somewhere else while you were editing it here.</span>
      <button onClick={draft.revert}>Load that version</button>
      <button onClick={draft.keepMine}>Keep my changes</button>
    </div>
  );
}

/** A menu under the button that opened it: the arrow keys move through it, Escape and a click elsewhere close it, and the focus goes back to the button. */
export function Menu({ label, className, testId, onClose, children }: { label: string; className?: string; testId?: string; onClose(): void; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const from = document.activeElement as HTMLElement | null;
    const el = box.current!;
    el.querySelector<HTMLElement>("[role=menuitem]:not(:disabled)")?.focus();
    // The opener's own click is left to it: it closes the menu itself.
    const away = (e: MouseEvent) => !el.contains(e.target as Node) && !from?.contains(e.target as Node) && close.current();
    window.addEventListener("mousedown", away);
    return () => {
      window.removeEventListener("mousedown", away);
      if (el.contains(document.activeElement) || document.activeElement === document.body) from?.focus();
    };
  }, []);
  return (
    <div
      ref={box}
      role="menu"
      aria-label={label}
      className={className}
      data-testid={testId}
      onKeyDown={(e) => {
        if (e.key === "Escape" || e.key === "Tab") {
          if (e.key === "Escape") (e.preventDefault(), e.stopPropagation());
          onClose();
        } else rove(e, "menuitem");
      }}
    >
      {children}
    </div>
  );
}

export function Tabs<T extends string>({ tabs, value, onChange, label }: { tabs: readonly { id: T; label: string }[]; value: T; onChange(v: T): void; label?: string }) {
  return (
    <div className="tabs" role="tablist" aria-label={label} onKeyDown={(e) => rove(e, "tab")}>
      {tabs.map((t) => (
        <button key={t.id} role="tab" aria-selected={t.id === value} tabIndex={t.id === value ? 0 : -1} className={cls("tab", t.id === value && "on")} onClick={() => onChange(t.id)}>
          {t.label}
        </button>
      ))}
    </div>
  );
}

/** The small tag a form puts after the label of a field you may leave empty. */
const Optional = () => <span className="field-opt dim">optional</span>;

/** One control with its label: a click on the label or the help goes to the control. For several controls use FieldGroup. */
export function Field({ label, help, optional, children }: { label: string; help?: ReactNode; optional?: boolean; children: ReactNode }) {
  return (
    <label className="field">
      <span className="field-label">
        {label}
        {optional && <Optional />}
      </span>
      {children}
      {help ? <span className="field-help dim">{help}</span> : null}
    </label>
  );
}

/** Several controls under one name (boxes to tick, a list with buttons). A click on the name does nothing, unlike a Field's. */
export function FieldGroup({ label, help, optional, children }: { label: string; help?: ReactNode; optional?: boolean; children: ReactNode }) {
  return (
    <fieldset className="field field-group">
      <legend className="field-label">
        {label}
        {optional && <Optional />}
      </legend>
      {children}
      {help ? <span className="field-help dim">{help}</span> : null}
    </fieldset>
  );
}

// ───────────────────────── JSON ─────────────────────────

/**
 * What stops a form from being saved: the JSON boxes in it that don't parse yet. A form wraps its
 * fields in `<FormProblems.Provider value={problems.report}>` and keeps Save off while `problems.list`
 * has any, so the last text that did parse is never saved in place of the one on screen.
 */
export const FormProblems = createContext<((id: string, problem: string | null) => void) | null>(null);
export function useFormProblems() {
  const [bad, setBad] = useState<Record<string, string>>({});
  const report = useCallback((id: string, problem: string | null) => {
    setBad((b) => {
      if ((b[id] ?? null) === problem) return b;
      const { [id]: _, ...rest } = b;
      return problem === null ? rest : { ...rest, [id]: problem };
    });
  }, []);
  const list = useMemo(() => Object.values(bad), [bad]);
  return { report, list };
}

/** Edits any value as JSON text; reports a parse error instead of a value until it's valid. */
export function JsonField({ value, onChange, rows = 6, label }: { value: unknown; onChange(v: unknown): void; rows?: number; label?: string }) {
  const [text, setText] = useState(() => JSON.stringify(value ?? null, null, 2));
  const [bad, setBad] = useState<string | null>(null);
  const id = useId();
  const report = useContext(FormProblems);
  const problem = bad === null ? null : `${label ?? "The JSON"} isn't valid JSON yet`;
  useEffect(() => {
    report?.(id, problem);
    return () => report?.(id, null);
  }, [report, id, problem]);
  // What was typed exists only here, so leaving would lose it.
  useUnsaved(`json:${id}`, bad !== null, label ?? "JSON that isn't valid yet");
  useEffect(() => {
    // Follow outside changes unless the text already means the same thing.
    try {
      if (JSON.stringify(JSON.parse(text)) === JSON.stringify(value ?? null)) return;
    } catch {}
    setText(JSON.stringify(value ?? null, null, 2));
    setBad(null);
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

/** A text box's suggestions in the app's own list: offered by label ("#general"), saved as the value. */
const offersOf = (list: Suggestion[]): Offer[] => list.map((x) => ({ value: sugValue(x), label: sugLabel(x) }));

/** One suggestion a text box offers: saved as `value`, shown by `label` (or the value), with a dim `hint`. */
export type Offer = { value: string; label?: string; hint?: ReactNode };

/**
 * A text box with the app's own suggestion list below it, in place of the system's datalist pop-up.
 * Typing filters the list; arrow keys move through it, Enter or a click picks one (`onPick`) and
 * Escape closes it. Anything typed that isn't on the list still works.
 */
export function SuggestInput({ offers, onPick, autoOpen, ...input }: InputHTMLAttributes<HTMLInputElement> & { offers: Offer[]; onPick(value: string): void; autoOpen?: boolean }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLInputElement>(null);
  // `autoOpen`: a box just added is focused with its list open (once, on mount).
  useEffect(() => {
    if (!autoOpen) return;
    box.current?.focus();
    setOpen(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const [on, setOn] = useState(-1);
  const list = useRef<HTMLUListElement>(null);
  const id = useId();
  const anchor = `--sg${id.replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const typed = String(input.value ?? "").trim().toLowerCase();
  const shown = offers.filter((o) => !typed || o.value.toLowerCase().includes(typed) || !!o.label?.toLowerCase().includes(typed)).slice(0, 100);
  const showing = open && shown.length > 0 && !(shown.length === 1 && shown[0]!.value.toLowerCase() === typed);
  useEffect(() => {
    const el = list.current;
    if (!el?.showPopover) return;
    if (showing && !el.matches(":popover-open")) el.showPopover();
    if (!showing && el.matches(":popover-open")) el.hidePopover();
  }, [showing]);
  useEffect(() => setOn(-1), [typed]);
  useEffect(() => {
    if (on >= 0) list.current?.children[on]?.scrollIntoView({ block: "nearest" });
  }, [on]);
  const pick = (o: Offer) => {
    onPick(o.value);
    setOpen(false);
    setOn(-1);
  };
  return (
    <>
      <input
        {...input}
        ref={box}
        style={{ ...input.style, anchorName: anchor } as CSSProperties}
        role="combobox"
        autoComplete="off"
        aria-autocomplete="list"
        aria-expanded={showing}
        aria-controls={`${id}-list`}
        aria-activedescendant={showing && on >= 0 ? `${id}-${on}` : undefined}
        onChange={(e) => {
          setOpen(true);
          input.onChange?.(e);
        }}
        onClick={(e) => {
          setOpen((o) => !o);
          input.onClick?.(e);
        }}
        onBlur={(e) => {
          setOpen(false);
          input.onBlur?.(e);
        }}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            if (!showing) return setOpen(true);
            const n = shown.length;
            setOn((i) => (e.key === "ArrowDown" ? (i + 1) % n : i <= 0 ? n - 1 : i - 1));
            return;
          }
          if (showing && e.key === "Enter" && on >= 0) {
            e.preventDefault();
            return pick(shown[on]!);
          }
          if (showing && e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            return setOpen(false);
          }
          input.onKeyDown?.(e);
        }}
      />
      <ul ref={list} id={`${id}-list`} className="suggest-list" role="listbox" popover="manual" style={{ positionAnchor: anchor } as CSSProperties}>
        {shown.map((o, i) => (
          <li
            key={o.value}
            id={`${id}-${i}`}
            role="option"
            aria-selected={i === on}
            className={i === on ? "on" : undefined}
            onMouseDown={(e) => {
              e.preventDefault(); // keep the focus in the box, so its blur doesn't run first
              pick(o);
            }}
            onMouseEnter={() => setOn(i)}
          >
            <span>{o.label ?? o.value}</span>
            {o.label && o.label !== o.value ? <span className="dim mono">{o.value}</span> : o.hint ? <span className="dim">{o.hint}</span> : null}
          </li>
        ))}
      </ul>
    </>
  );
}
/**
 * The item fields a form's text boxes can take as `{{field}}` (the pipeline editor's tool inputs).
 * `known` is every top-level name that exists at the step. With no context (Settings), the boxes
 * are the plain ones.
 */
export const FieldOffers = createContext<{ offers: FieldOffer[]; known: Set<string> } | null>(null);
const isRefString = (v: unknown) => typeof v === "string" && /^\{\{[^{}]*\}\}$/.test(v.trim());

/** A typed name ("builds", "#builds") that matches a labelled suggestion becomes its value. */
const sugName = (t: string) => t.replace(/^[#🔒\s]+/u, "").replace(/\s*\(.*\)$/, "").trim().toLowerCase();
function resolveTyped(v: unknown, list: Suggestion[]) {
  if (typeof v !== "string" || !v.trim()) return v;
  const hit = list.find((x) => typeof x !== "string" && sugName(x.label) === sugName(v));
  return hit ? sugValue(hit) : v;
}
/** The name of a picked suggestion, for a box that holds its id. */
export function SuggestMeaning({ value, list }: { value: unknown; list: Suggestion[] }) {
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

/**
 * Values a `suggest` field picks from in a real dropdown, by its `suggest` name, with how the lookup
 * went. Fields whose name has no entry here are unaffected. `loading` locks the dropdown;
 * `error` and `unavailable` leave the ordinary text box, with `note` under it.
 */
export type SettingChoice = { value: string; label: string; hint?: string; /** Not available everywhere: shown in the label. */ partial?: boolean };
export type SettingChoiceSet = { choices: SettingChoice[]; state: "loading" | "ready" | "error" | "unavailable"; note?: string; help?: string };
export const SettingChoices = createContext<Record<string, SettingChoiceSet> | null>(null);

/** A setting picked from a looked-up list; a saved value not on it stays as "(saved…)"; "Type another…" gives a text box. */
export function ChoicePick({ value, set, blank, label, onChange, def }: { value: string | undefined; set: SettingChoiceSet; blank: string; label: string; onChange(v: string | undefined): void; def: string }) {
  const [typing, setTyping] = useState(false);
  const v = value ?? "";
  if (set.state === "loading")
    return (
      <select aria-label={label} disabled>
        <option>Looking up work item types…</option>
      </select>
    );
  if (set.state !== "ready" || typing)
    return (
      <>
        <input value={v} placeholder={blank} aria-label={label} onChange={(e) => onChange(e.target.value === "" ? undefined : e.target.value)} />
        {set.state === "ready" ? (
          <span className="field-help dim">
            <a href="#" onClick={(e) => (e.preventDefault(), setTyping(false))}>Pick from the list</a>
          </span>
        ) : (
          set.note && <span className="field-help dim">{set.note}</span>
        )}
      </>
    );
  const names = set.choices.map((c) => c.value.toLowerCase());
  const d = set.choices.find((c) => c.value.toLowerCase() === def.toLowerCase());
  const missingDefault = !d ? `Default: ${def} (not in your projects; pick one)` : d.partial ? `Default: ${def} (${d.hint ?? "not in every project"})` : blank;
  return (
    <>
      <select aria-label={label} value={v} onChange={(e) => (e.target.value === "\u0000other" ? setTyping(true) : onChange(e.target.value || undefined))}>
        <option value="">{missingDefault}</option>
        {v && !names.includes(v.toLowerCase()) && <option value={v}>{`${v} (saved; not found in your projects)`}</option>}
        {set.choices.map((c) => (
          <option key={c.value} value={c.value} title={c.hint}>
            {c.label}
          </option>
        ))}
        <option value={"\u0000other"}>Type another…</option>
      </select>
      {!v && (!d || d.partial) && <span className="field-help warn">Making a work item as "{def}" will fail in projects that don't have that type. Pick one.</span>}
    </>
  );
}

function SchemaField({ name, schema, required, value, onChange }: { name: string; schema: JsonSchema; required: boolean; value: unknown; onChange(v: unknown): void }) {
  const s = unwrap(schema);
  const suggest = (schema.suggest ?? s.suggest) as string;
  const suggestions = useContext(Suggestions)[suggest] ?? [];
  const modelChoices = useContext(ModelChoices);
  const settingChoices = useContext(SettingChoices);
  const fo = useContext(FieldOffers);
  const [forced, setForced] = useState(false);
  const label = `${labelOf(name, schema)}${required && s.default === undefined ? " *" : ""}`;
  const optional = isOptional(name, schema, required);
  const help = schema.description ?? s.description;
  const widget = widgetOf(name, schema);
  const choices = choicesOf(s);
  const hasDefault = s.default !== undefined && s.default !== null && typeof s.default !== "object";
  const placeholder = hasDefault ? `Default: ${show(s.default, choices)}` : undefined;
  // A number or switch can take a whole `{{field}}` instead; the engine keeps the field's type.
  if (fo && (widget === "number" || widget === "toggle") && (forced || isRefString(value)))
    return (
      <Field label={label} help={help} optional={optional}>
        <FieldText value={typeof value === "string" ? value : ""} offers={fo.offers} known={fo.known} placeholder="{{field}}" ariaLabel={label} onChange={(v) => onChange(v === "" ? undefined : v)} />
        <button
          type="button"
          className="link small"
          onClick={() => {
            setForced(false);
            onChange(undefined);
          }}
        >
          Use a value
        </button>
      </Field>
    );
  const useField = fo && (widget === "number" || widget === "toggle") && (
    <button
      type="button"
      className="link small"
      onClick={() => {
        setForced(true);
        onChange(undefined);
      }}
    >
      Use a field
    </button>
  );
  switch (widget) {
    case "select":
      return (
        <Field label={label} help={help} optional={optional}>
          <select value={value === undefined || value === null ? "" : String(value)} onChange={(e) => onChange(e.target.value === "" ? undefined : choices!.find((o) => String(o.value) === e.target.value)?.value)}>
            <option value="">{placeholder ?? "Not set"}</option>
            {choicesWithSaved(choices!, value).map((o) => (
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
          {useField}
        </div>
      );
    }
    case "text":
    case "longtext":
      if (widget === "text" && suggest === "model" && modelChoices?.hide) return null;
      if (widget === "text" && suggest === "model" && modelChoices)
        return (
          <Field label={label} help={help} optional={optional}>
            <ModelPick value={value as string | undefined} models={modelChoices.models} empty={modelChoices.empty} blank={placeholder ?? "Not set"} label={label} onChange={onChange} />
          </Field>
        );
      if (widget === "text" && settingChoices?.[suggest])
        return (
          <Field label={label} help={help} optional={optional}>
            <ChoicePick value={value as string | undefined} set={settingChoices[suggest]!} blank={placeholder ?? "Not set"} def={String(s.default ?? "")} label={label} onChange={onChange} />
            {settingChoices[suggest]!.help && <span className="field-help dim">{settingChoices[suggest]!.help}</span>}
          </Field>
        );
      if (fo)
        return (
          <Field label={label} help={help} optional={optional}>
            <FieldText
              value={(value as string) ?? ""}
              offers={fo.offers}
              known={fo.known}
              extra={widget === "text" ? suggestions.map((x) => ({ value: sugValue(x), label: sugLabel(x) })) : undefined}
              multiline={widget === "longtext"}
              placeholder={placeholder}
              ariaLabel={label}
              onChange={(v) => onChange(v === "" ? undefined : v)}
              onBlur={() => {
                const r = resolveTyped(value, suggestions);
                if (r !== value) onChange(r);
              }}
            />
            <SuggestMeaning value={value} list={suggestions} />
          </Field>
        );
      return (
        <Field label={label} help={help} optional={optional}>
          {widget === "longtext" ? (
            <textarea rows={5} value={(value as string) ?? ""} placeholder={placeholder} onChange={(e) => onChange(e.target.value === "" ? undefined : e.target.value)} />
          ) : (
            <>
              <SuggestInput
                offers={offersOf(suggestions)}
                onPick={(v) => onChange(v)}
                value={(value as string) ?? ""}
                placeholder={placeholder}
                onChange={(e) => onChange(e.target.value === "" ? undefined : e.target.value)}
                onBlur={() => {
                  const r = resolveTyped(value, suggestions);
                  if (r !== value) onChange(r);
                }}
              />
              <SuggestMeaning value={value} list={suggestions} />
            </>
          )}
        </Field>
      );
    case "number":
      return (
        <Field label={label} help={help} optional={optional}>
          <input
            type="number"
            step={typeOfS(s) === "integer" ? 1 : "any"}
            min={s.minimum}
            max={s.maximum}
            value={value === undefined || value === null ? "" : String(value)}
            placeholder={placeholder}
            onChange={(e) => onChange(e.target.value === "" ? undefined : Number(e.target.value))}
          />
          {useField}
        </Field>
      );
    case "list":
      return <ListField label={label} help={help} optional={optional} items={s.items!} value={value} fallback={s.default} onChange={onChange} />;
    case "rows":
      return <RowsField label={label} help={help} optional={optional} items={s.items!} value={value} onChange={onChange} />;
    case "pairs":
      return <PairsField label={label} help={help} optional={optional} value={value} onChange={onChange} />;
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
          <summary>
            {label} (advanced){optional && <Optional />}
          </summary>
          {help && <p className="field-help dim">{help}</p>}
          <JsonField value={value ?? s.default ?? null} onChange={onChange} rows={4} label={label} />
        </details>
      );
  }
}

const typeOfS = (s: JsonSchema) => (Array.isArray(s.type) ? s.type.find((t) => t !== "null") : s.type);

/** A list of words or numbers: one box each, with Add and Remove. */
function ListField({ label, help, optional, items, value, fallback, onChange }: { label: string; help?: string; optional?: boolean; items: JsonSchema; value: unknown; fallback: unknown; onChange(v: unknown): void }) {
  const suggestions = useContext(Suggestions)[(items.suggest ?? unwrap(items).suggest) as string] ?? [];
  const fo = useContext(FieldOffers);
  // One value saved on its own (a tool that takes one or several) is a list of one.
  const given = Array.isArray(value) ? value : typeof value === "string" && value ? [value] : null;
  const set = !!given;
  const list = (given ? given : Array.isArray(fallback) ? fallback : []) as unknown[];
  const num = typeOfS(unwrap(items)) !== "string";
  const save = (xs: unknown[]) => onChange(xs.length || set ? xs : undefined);
  // The row an Add click just made: its box opens its suggestions at once. Cleared when it loses focus.
  const [justAdded, setJustAdded] = useState(-1);
  return (
    <fieldset className="sub">
      <legend>
        {label}
        {optional && <Optional />}
      </legend>
      {help && <p className="field-help dim">{help}</p>}
      {!set && list.length > 0 && <p className="field-help dim">Using the default.</p>}
      {list.map((x, i) => (
        <div className="row" key={i}>
          {fo && !num ? (
            <FieldText
              className="grow"
              value={x === undefined || x === null ? "" : String(x)}
              offers={fo.offers}
              known={fo.known}
              extra={suggestions.map((y) => ({ value: sugValue(y), label: sugLabel(y) }))}
              ariaLabel={`${label} ${i + 1}`}
              onChange={(v) => save(list.map((y, j) => (j === i ? v : y)))}
            />
          ) : (
          <SuggestInput
            autoOpen={i === justAdded && !num && suggestions.length > 0}
            offers={num ? [] : offersOf(suggestions)}
            onPick={(v) => save(list.map((y, j) => (j === i ? v : y)))}
            className="grow"
            type={num ? "number" : "text"}
            aria-label={`${label} ${i + 1}`}
            value={x === undefined || x === null ? "" : String(x)}
            onChange={(e) => save(list.map((y, j) => (j === i ? (num ? Number(e.target.value) : e.target.value) : y)))}
            onBlur={() => {
              setJustAdded(-1);
              const r = resolveTyped(x, suggestions);
              if (r !== x) save(list.map((y, j) => (j === i ? r : y)));
            }}
          />
          )}
          <SuggestMeaning value={x} list={suggestions} />
          <button type="button" className="ghost" aria-label={`Remove ${label} ${i + 1}`} onClick={() => save(list.filter((_, j) => j !== i))}>
            Remove
          </button>
        </div>
      ))}
      <div className="row">
        <button
          type="button"
          onClick={() => {
            setJustAdded(list.length);
            onChange([...list, num ? 0 : ""]);
          }}
        >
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
function RowsField({ label, help, optional, items, value, onChange }: { label: string; help?: string; optional?: boolean; items: JsonSchema; value: unknown; onChange(v: unknown): void }) {
  const list = (Array.isArray(value) ? value : []) as unknown[];
  const one = unwrap(items).title ?? "one";
  return (
    <fieldset className="sub">
      <legend>
        {label}
        {optional && <Optional />}
      </legend>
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

/**
 * The rows of a set of named values while they're edited. They're kept as rows, not rebuilt from the
 * value on every key: a name on its way to `NODE_ENV` may pass through one that's taken, and must not
 * swallow that row's value.
 */
export function usePairRows(value: unknown, onChange: (v: Record<string, unknown> | undefined) => void) {
  const [state, setState] = useState(() => ({ rows: objectToRows(value), of: JSON.stringify(value ?? {}) }));
  const now = JSON.stringify(value ?? {});
  let rows = state.rows;
  // Another value than the rows' own: it was changed or loaded somewhere else.
  if (now !== state.of) {
    rows = objectToRows(value);
    setState({ rows, of: now });
  }
  const save = (next: PairRow[]) => {
    const v = rowsToObject(next);
    setState({ rows: next, of: JSON.stringify(v ?? {}) });
    onChange(v);
  };
  return { rows, save };
}

/** Names with values, e.g. environment variables or headers. */
function PairsField({ label, help, optional, value, onChange }: { label: string; help?: string; optional?: boolean; value: unknown; onChange(v: unknown): void }) {
  const { rows, save } = usePairRows(value, onChange);
  const repeated = repeatedNames(rows);
  const put = (id: number, patch: Partial<PairRow>) => save(rows.map((r) => (r.id === id ? { ...r, ...patch } : r)));
  return (
    <fieldset className="sub">
      <legend>
        {label}
        {optional && <Optional />}
      </legend>
      {help && <p className="field-help dim">{help}</p>}
      {rows.map((r, i) => (
        <div className="row" key={r.id}>
          <input aria-label={`${label} name ${i + 1}`} placeholder="Name" value={r.name} onChange={(e) => put(r.id, { name: e.target.value })} />
          <input
            className="grow"
            aria-label={`${label} value ${i + 1}`}
            placeholder="Value"
            value={r.value && typeof r.value === "object" ? JSON.stringify(r.value) : String(r.value ?? "")}
            onChange={(e) => put(r.id, { value: e.target.value })}
          />
          <button type="button" className="ghost" aria-label={`Remove ${label} ${r.name || i + 1}`} onClick={() => save(rows.filter((x) => x.id !== r.id))}>
            Remove
          </button>
        </div>
      ))}
      {repeated.length > 0 && <p className="field-help bad">Two rows are named {repeated.join(", ")}: only the last one is kept.</p>}
      {rows.some((r) => !r.name.trim() && r.value !== "") && <p className="field-help bad">A value without a name isn't saved.</p>}
      <button type="button" onClick={() => save([...rows, pairRow()])}>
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

/** A program a new connection starts, which waits for the owner's approval. */
export interface ProgramToApprove {
  id: string;
  name: string;
  line: string;
}

/** What the connections of an import would start on this PC, word for word. */
export function ProgramsToApprove({ list }: { list: ProgramToApprove[] }) {
  if (!list.length) return null;
  return (
    <div className="warn-box" data-testid="programs-to-approve">
      <p style={{ margin: 0 }}>{list.length === 1 ? "A connection in this file starts a program" : "Connections in this file start programs"} on your PC. Nothing starts until you approve it in Settings → Connectors:</p>
      <ul className="small">
        {list.map((p) => (
          <li key={p.id}>
            <b>{p.name}</b>: <span className="mono" style={{ wordBreak: "break-all" }}>{p.line}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
