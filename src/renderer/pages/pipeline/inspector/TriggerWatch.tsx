import { CheckField, Field, JsonField, SchemaForm } from "../../../components";
import { SlackChannels } from "../../settings/shared";
import { IntervalPicker } from "../IntervalPicker";
import type { Trigger } from "../types";
import type { InspectorCtx } from "./ctx";
import { queryParts, searchOf, withoutLegacy } from "./trigger-query";

/** A trigger that watches a connection: what it takes in beside the search designer, how often it checks, and what a changed or returning item does. */
export function WatchFields({ t, set, ctx, live }: { t: Trigger; set(patch: Partial<Trigger>): void; ctx: InspectorCtx; live: boolean }) {
  const conn = ctx.connectors.find((c) => c.id === t.connector);
  const qs = conn ? ctx.querySchema(conn.type) : null;
  const { githubMode, releases, searchKey } = queryParts(conn, qs, t);
  return (
    <>
      <SlackChannels key={conn?.id} connector={conn?.id ?? null} type={conn?.type} status>
        {conn && searchKey && qs?.properties && Object.keys(qs.properties).length > 1 && (
          // The query's other settings, beside the search designer (e.g. Azure DevOps' WIQL condition).
          <SchemaForm
            schema={{ ...qs, properties: Object.fromEntries(Object.entries(qs.properties).filter(([k]) => k !== searchKey && !(githubMode && k === "mode") && (!releases || (k !== "sort" && k !== "priorityLabels")))) }}
            value={withoutLegacy(t.query)}
            onChange={(rest) => set({ query: { ...(rest as object), [searchKey]: searchOf(t.query, searchKey) } })}
          />
        )}
        {conn && !searchKey && (
          <Field label="Take in">
            {qs?.properties && Object.keys(qs.properties).length ? <SchemaForm schema={qs} value={t.query ?? {}} onChange={(query) => set({ query })} /> : <JsonField value={t.query ?? {}} onChange={(query) => set({ query })} rows={3} label="Query" />}
          </Field>
        )}
      </SlackChannels>
      {!live && (
        <Field label="Check every">
          <IntervalPicker value={t.intervalSec ?? 300} min={60} onChange={(intervalSec) => set({ intervalSec })} testid="check-every" />
        </Field>
      )}
      {!releases && (
        <Field label="When an item it took changes">
          <select value={t.changedItems ?? ""} onChange={(e) => set({ changedItems: (e.target.value || undefined) as Trigger["changedItems"] })}>
            <option value="">The connection's default</option>
            <option value="ignore">Ignore it</option>
            <option value="new">Start a new item</option>
            <option value="append">Add it to the item</option>
          </select>
        </Field>
      )}
      {conn && !releases && ctx.wholeResults?.(conn.type) && (
        <Field label="When an item comes back" help="An item this trigger took that leaves its search (for two checks in a row) and later matches it again, e.g. after its label is removed and added back.">
          <select value={t.whenBack ?? "new"} onChange={(e) => set({ whenBack: e.target.value === "new" ? undefined : (e.target.value as Trigger["whenBack"]) })}>
            <option value="new">Run it again as a new item</option>
            <option value="ignore">Ignore it</option>
          </select>
        </Field>
      )}
      {conn && !releases && ctx.trustGate?.(conn.type) && (
        <Field label="From people who can't write to the repo" help="An item opened by someone without write access to its repo, and not labelled by someone who has it. Left as it is, they are skipped in a public repo and taken in a private one. A skipped item is taken later if a person who can write labels it.">
          <select value={t.untrusted ?? ""} onChange={(e) => set({ untrusted: (e.target.value || undefined) as Trigger["untrusted"] })} data-testid="untrusted">
            <option value="">Skip them in a public repo, take them in a private one</option>
            <option value="skip">Skip them</option>
            <option value="ask">Ask me first</option>
            <option value="take">Take them</option>
          </select>
        </Field>
      )}
      {conn && ctx.hideable?.(conn.type) && (
        <CheckField label="On a rerun, hide what the last run posted" help="When an item runs again (it came back, or Run again), the comments the last run posted on it are first hidden as outdated. They stay in the thread, collapsed." on={!!t.hidePrevious} onChange={(on) => set({ hidePrevious: on || undefined })} testid="hide-previous" />
      )}
    </>
  );
}
