import { Field } from "../../../components";
import { FieldText } from "../../../FieldText";
import type { Step } from "../types";
import type { InspectorCtx } from "./ctx";
import type { FieldsBefore } from "./editors";

/** What each step kind's settings get from the step inspector. */
export interface KindProps {
  s: Step;
  set(patch: Partial<Step>): void;
  /** A change to what names the step's outputs: a renamed one keeps its lines. */
  setOutputs(patch: Partial<Step>): void;
  /** Goes round what names outputs, so a rename is told from the name it started as. */
  names: { onFocusCapture(): void; onBlurCapture(): void };
  fields: FieldsBefore;
  ctx: InspectorCtx;
}

/** What the AI is told. */
export function PromptField({ s, set, fields }: Pick<KindProps, "s" | "set" | "fields">) {
  return (
    <Field label="Prompt" help="{{field}} fills in the item's fields, e.g. {{title}}, {{body}}, {{feedback}}. Item text is marked as untrusted for the AI. Type {{ to pick one.">
      <FieldText multiline value={s.prompt ?? ""} onChange={(prompt) => set({ prompt })} offers={fields.offered} known={fields.known} testid="step-prompt" />
    </Field>
  );
}
