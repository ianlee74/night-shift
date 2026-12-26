import { useEffect, useImperativeHandle, useLayoutEffect, useMemo, useState, type KeyboardEvent, type Ref, type RefObject } from "react";
import { cls } from "../lib";
import type { EngineCommand, Pending, SkillList } from "./entries";
import { parseInput, suggest } from "./slash";
import { mustWait } from "./turn";

/** Shown under the box. */
const KEYS = "Ctrl+Enter sends · Shift+Enter new line";

/** How tall the box grows before it scrolls. */
const MAX_INPUT_PX = 260;

/** The box's text and what was sent before it (for the up arrow). `recall` is which of those shows, or -1. */
export interface Typing {
  text: string;
  typed: string[];
  recall: number;
}

export interface ComposerHandle {
  /** Puts text in the box, to finish or send. */
  fill(text: string): void;
  /** Closes the completion list; false when it wasn't open. */
  closeOptions(): boolean;
}

/** The box, its completions and Send. It keeps its own text, so typing doesn't draw the conversation again. */
export function Composer({
  ref,
  input,
  typing,
  names,
  commands,
  skills,
  asking,
  pending,
  placeholder,
  saveError,
  layout,
  onSend,
  onConfirm,
  onStop,
  note,
}: {
  ref: Ref<ComposerHandle>;
  input: RefObject<HTMLTextAreaElement | null>;
  /** Outlives this, so closing the panel keeps what was typed. */
  typing: RefObject<Typing>;
  names: Parameters<typeof suggest>[1];
  commands: EngineCommand[];
  skills: SkillList | null;
  asking: boolean;
  pending: Pending | null;
  placeholder: string;
  saveError: string | null;
  /** Changes when the box's width may have. */
  layout: string;
  onSend(text: string): void;
  onConfirm(): void;
  onStop(): void;
  note(text: string): void;
}) {
  const [text, show] = useState(typing.current.text);
  const [at, setAt] = useState(0);
  const [hidden, setHidden] = useState(false);
  const setText = (t: string) => {
    typing.current.text = t;
    show(t);
  };
  const options = useMemo(() => (hidden ? [] : suggest(text, names, commands)), [hidden, text, names, commands]);
  useEffect(() => setAt(0), [text]);
  useImperativeHandle(ref, () => ({
    fill: (t) => {
      setText(t);
      setHidden(false);
      input.current?.focus();
    },
    closeOptions: () => {
      if (options.length) setHidden(true);
      return options.length > 0;
    },
  }));

  const waits = mustWait(parseInput(text), asking, (skills?.skills ?? []).filter((x) => x.kind !== "opens").map((x) => x.name));
  const send = (value: string) => {
    setText("");
    setHidden(false);
    onSend(value);
  };

  // The box grows with what's typed, up to MAX_INPUT_PX, then scrolls.
  useLayoutEffect(() => {
    const el = input.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight + 2, MAX_INPUT_PX)}px`;
    el.style.overflowY = el.scrollHeight + 2 > MAX_INPUT_PX ? "auto" : "hidden";
  }, [input, text, layout]);

  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    // Ctrl+Enter (Cmd+Enter on a Mac) sends what's typed, or confirms a waiting command when the box is empty.
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      if (text.trim()) {
        // It stays in the box until the answer on its way is in.
        if (!waits) send(text);
      } else if (pending?.type === "cancel") note("Pick an answer and click Cancel, or press Esc to keep it.");
      else if (pending) onConfirm();
      return;
    }
    if (options.length) {
      const pick = options[Math.min(at, options.length - 1)]!;
      if (e.key === "ArrowDown") return (e.preventDefault(), setAt((a) => (a + 1) % options.length));
      if (e.key === "ArrowUp") return (e.preventDefault(), setAt((a) => (a - 1 + options.length) % options.length));
      if (e.key === "Tab" && !e.shiftKey) return (e.preventDefault(), setText(pick.text), setHidden(pick.text.trim() === text.trim()));
    } else if ((e.key === "ArrowUp" || e.key === "ArrowDown") && !text.includes("\n")) {
      const all = typing.current.typed;
      if (!all.length || (text && typing.current.recall < 0)) return;
      e.preventDefault();
      const next = e.key === "ArrowUp" ? (typing.current.recall < 0 ? all.length - 1 : Math.max(0, typing.current.recall - 1)) : typing.current.recall < 0 ? -1 : typing.current.recall + 1;
      typing.current.recall = next >= all.length ? -1 : next;
      setText(typing.current.recall < 0 ? "" : all[typing.current.recall]!);
      setHidden(true);
      return;
    }
    // Enter alone does nothing; Shift+Enter starts a new line.
    if (e.key === "Enter" && !e.shiftKey) e.preventDefault();
  };

  return (
    <div className="as-compose">
      {options.length > 0 && (
        <ul className="as-options" role="listbox" id="assistant-options" aria-label="Matching commands" data-testid="assistant-options">
          {options.map((o, i) => (
            <li
              key={o.text}
              id={`assistant-option-${i}`}
              role="option"
              aria-selected={i === at}
              className={cls(i === at && "on")}
              onMouseEnter={() => setAt(i)}
              onMouseDown={(ev) => {
                ev.preventDefault();
                setText(o.text);
                input.current?.focus();
              }}
            >
              <span className="mono">{o.label}</span>
              <span className="small dim grow">{o.summary}</span>
              {o.ai && <span className="badge accent">uses AI</span>}
            </li>
          ))}
        </ul>
      )}
      <label htmlFor="assistant-input" className="as-sr">
        Message or /command
      </label>
      <textarea
        id="assistant-input"
        ref={input}
        className="as-input"
        data-testid="assistant-input"
        rows={2}
        autoComplete="off"
        spellCheck={false}
        placeholder={placeholder}
        role="combobox"
        aria-expanded={options.length > 0}
        aria-controls="assistant-options"
        aria-autocomplete="list"
        aria-activedescendant={options.length ? `assistant-option-${Math.min(at, options.length - 1)}` : undefined}
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          setHidden(false);
          typing.current.recall = -1;
        }}
        onKeyDown={onKey}
      />
      {saveError && (
        <div className="small bad as-wrap" role="alert" data-testid="assistant-save-error">
          Not saved to History: {saveError}
        </div>
      )}
      <div className="as-keys small dim" data-testid="assistant-keys">
        <span>{KEYS}</span>
        {asking && (
          <button className="small" data-testid="assistant-stop" onClick={onStop} title="Stops the answer. What the AI has done by then may still be charged; Spend → AI calls shows it.">
            Stop
          </button>
        )}
        <button className="primary small" data-testid="assistant-send" disabled={!text.trim() || waits} onClick={() => (send(text), input.current?.focus())} title={waits ? "Wait for the answer, or press Stop" : "Send (Ctrl+Enter)"}>
          Send
        </button>
      </div>
    </div>
  );
}
