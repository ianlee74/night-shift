import { useEffect, useRef, useState } from "react";
import { clampInterval, joinInterval, splitInterval, type IntervalUnit } from "../../../shared/schedule";

const UNITS: IntervalUnit[] = ["minutes", "hours", "days", "weeks"];

/** A number and a unit that store seconds. Empty or 0 isn't saved; a value under `min` is raised when the box loses focus. */
export function IntervalPicker({ value, min = 60, onChange, testid }: { value: number; min?: number; onChange: (sec: number) => void; testid?: string }) {
  const first = splitInterval(value);
  const [text, setText] = useState(String(first.n));
  const [unit, setUnit] = useState<IntervalUnit>(first.unit);
  const edited = useRef(false);

  // Follow the saved value when it changes from outside (not from this box).
  useEffect(() => {
    if (joinInterval(text, unit) !== value) {
      const s = splitInterval(value);
      setText(String(s.n));
      setUnit(s.unit);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);

  const sec = joinInterval(text, unit);
  const n = Number(text);
  const units = unit === "seconds" ? (["seconds", ...UNITS] as IntervalUnit[]) : UNITS;
  const label = (u: IntervalUnit) => (n === 1 ? u.slice(0, -1) : u);

  const save = (t: string, u: IntervalUnit) => {
    edited.current = true;
    const j = joinInterval(t, u);
    if (j !== null) onChange(j);
  };

  return (
    <div style={{ display: "flex", gap: 6 }} data-testid={testid}>
      <input
        type="number"
        min={1}
        style={{ width: 80, ...(sec === null ? { outline: "1px solid var(--bad, #d33)" } : {}) }}
        value={text}
        aria-invalid={sec === null}
        onChange={(e) => {
          setText(e.target.value);
          save(e.target.value, unit);
        }}
        onBlur={() => {
          if (!edited.current || sec === null) return;
          const fixed = clampInterval(sec, min);
          if (fixed !== sec) {
            const s = splitInterval(fixed);
            setText(String(s.n));
            setUnit(s.unit);
            onChange(fixed);
          }
        }}
      />
      <select
        value={unit}
        onChange={(e) => {
          const u = e.target.value as IntervalUnit;
          setUnit(u);
          save(text, u);
        }}
      >
        {units.map((u) => (
          <option key={u} value={u}>
            {label(u)}
          </option>
        ))}
      </select>
    </div>
  );
}
