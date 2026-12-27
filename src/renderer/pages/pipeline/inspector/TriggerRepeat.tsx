import { Field } from "../../../components";
import type { Trigger } from "../types";

/** What happens when a key comes up again: shared by the AI trigger and the schedule that reads a connection. */
export function RepeatFields({ t, set }: { t: Trigger; set(patch: Partial<Trigger>): void }) {
  return (
    <>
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
  );
}
