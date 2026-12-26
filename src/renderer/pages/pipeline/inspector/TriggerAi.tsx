import { Field, FieldGroup } from "../../../components";
import type { Trigger } from "../types";
import type { InspectorCtx } from "./ctx";
import { ModelSelect, Writes } from "./editors";
import { RepeatFields } from "./TriggerRepeat";

/** An AI trigger: what to make each time it runs. */
export function AiFields({ t, set, ctx }: { t: Trigger; set(patch: Partial<Trigger>): void; ctx: InspectorCtx }) {
  return (
    <>
      <Field label="Prompt" help="What to make each time it runs, e.g. Three blog post ideas about our product. {{date}}, {{day}} and {{time}} fill in when it runs.">
        <textarea rows={6} maxLength={40_000} value={t.prompt ?? ""} onChange={(e) => set({ prompt: e.target.value })} style={t.prompt?.trim() ? undefined : { outline: "1px solid var(--bad, #d33)" }} data-testid="ai-trigger-prompt" />
      </Field>
      <FieldGroup label="Fields each item gets" help="The AI fills these in for each item; later steps use them as {{field}}. Every item also gets a title and a body.">
        <Writes value={t.writes ?? {}} onChange={(writes) => set({ writes })} />
      </FieldGroup>
      <Field label="Most items each time" help="The most items one run makes. Fewer when the pipeline is near its Most items at once.">
        <input type="number" min={1} max={50} placeholder="5" value={t.perRun ?? ""} onChange={(e) => set({ perRun: e.target.value ? Number(e.target.value) : undefined })} data-testid="ai-trigger-per-run" />
      </Field>
      <Field label="Model" help="Auto lets the app choose, from the AI Work (build) job's chain in Settings → AI.">
        <ModelSelect value={t.model ?? "auto"} models={ctx.models} use="ask" onChange={(model) => set({ model: model === "auto" ? undefined : model })} />
      </Field>
      <Field label="Key" help="Names one item from each answer, e.g. {{title}} or {{slug}}. One open item per key, so the same thing isn't made twice.">
        <input className="mono" value={t.key ?? ""} onChange={(e) => set({ key: e.target.value || undefined })} />
      </Field>
      <Field label="Item title" help="{{field}} reads the answer row. Left empty: the title the AI gave.">
        <input value={t.title ?? ""} onChange={(e) => set({ title: e.target.value || undefined })} />
      </Field>
      <RepeatFields t={t} set={set} />
    </>
  );
}
