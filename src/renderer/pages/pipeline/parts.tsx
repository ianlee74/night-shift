import type { Role, Worker } from "./types";

/** Picks a worker of one role, or none (the engine then takes any enabled one that accepts the work). */
export function WorkerSelect({ value, onChange, ws, role, none, label }: { value?: string; onChange(v?: string): void; ws: Worker[]; role: Role; none: string; label?: string }) {
  const opts = ws.filter((w) => w.role === role);
  return (
    <select value={value ?? ""} onChange={(e) => onChange(e.target.value || undefined)} aria-label={label}>
      <option value="">{none}</option>
      {value && !opts.some((w) => w.id === value) && <option value={value}>{value} (missing)</option>}
      {opts.map((w) => (
        <option key={w.id} value={w.id}>
          {w.name}
          {!w.enabled ? " (off)" : !w.automation ? " (Manual)" : ""}
        </option>
      ))}
    </select>
  );
}

/** What "none" means for each role's pick. */
export const NONE_LABEL: Record<Exclude<Role, "triage">, string> = {
  builder: "Any builder that takes this kind",
  outlet: "Any outlet that handles the result",
  monitor: "Any monitor that handles it, else none",
};
