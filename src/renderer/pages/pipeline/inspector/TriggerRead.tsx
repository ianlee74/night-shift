import { Field, FieldGroup } from "../../../components";
import { ToolInput } from "../../../ToolInput";
import type { Trigger } from "../types";
import type { InspectorCtx } from "./ctx";
import { ConnectorSelect, Save, ToolSelect } from "./editors";
import { RepeatFields } from "./TriggerRepeat";

/** A schedule that reads a connection each time, and makes an item of each result. */
export function ReadFields({ t, set, ctx }: { t: Trigger; set(patch: Partial<Trigger>): void; ctx: InspectorCtx }) {
  return (
    <>
      <Field label="Connection to read (optional)">
        <ConnectorSelect value={t.connector} connectors={ctx.connectors} none="None: one item each time" onChange={(connector) => set({ connector, tool: undefined })} />
      </Field>
      {t.connector && (
        <>
          <Field label="Read tool">
            <ToolSelect connector={t.connector} value={t.tool} onChange={(tool) => set({ tool })} access="read" />
          </Field>
          <Field label="Input">
            <ToolInput connector={t.connector} type={ctx.connectors.find((c) => c.id === t.connector)?.type} tool={t.tool} value={t.input} onChange={(input) => set({ input })} />
          </Field>
          <Field label="List in the result" help="Path to the list; empty when the result is the list.">
            <input className="mono" value={t.items ?? ""} onChange={(e) => set({ items: e.target.value })} />
          </Field>
          <Field label="Only results where" help="A rule, e.g. age(created_at) > days(3)">
            <input className="mono" value={t.filter ?? ""} onChange={(e) => set({ filter: e.target.value || undefined })} />
          </Field>
          <Field label="Key" help="Names one thing from each result, e.g. {{number}} or {{html_url}}. One open item per key.">
            <input className="mono" value={t.key ?? ""} onChange={(e) => set({ key: e.target.value || undefined })} />
          </Field>
          <Field label="Item title" help="{{field}} reads the result row.">
            <input value={t.title ?? ""} onChange={(e) => set({ title: e.target.value || undefined })} />
          </Field>
          <FieldGroup label="Save from each result">
            <Save value={t.save ?? {}} onChange={(save) => set({ save })} />
          </FieldGroup>
          <RepeatFields t={t} set={set} />
        </>
      )}
    </>
  );
}
