import { Field } from "../../../components";
import { FieldText } from "../../../FieldText";
import type { Step } from "../types";
import { FieldsHere } from "./editors";
import type { KindProps } from "./kind";

/** A Join step: which branches it waits for, and what a failed one does to the others. */
export function JoinFields({ s, set }: KindProps) {
  return (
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
  );
}

/** A Wait step: for a time, or until one. */
export function WaitFields({ s, set, fields }: KindProps) {
  return (
    <>
      <Field label="Wait (seconds)">
        <input type="number" min={1} value={s.waitSec ?? ""} onChange={(e) => set({ waitSec: e.target.value ? Number(e.target.value) : undefined })} />
      </Field>
      <Field label="Or until" help="A time, or a {{field}} holding one.">
        <FieldText value={s.until ?? ""} onChange={(until) => set({ until: until || undefined })} offers={fields.offered} known={fields.known} testid="wait-until" />
      </Field>
      <FieldsHere fields={fields.offered} />
    </>
  );
}
