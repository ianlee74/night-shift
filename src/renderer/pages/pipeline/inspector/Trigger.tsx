import { Field, SchemaForm } from "../../../components";
import { call, useAction } from "../../../lib";
import { GitHubSearch } from "../GitHubSearch";
import { idProblem } from "../refs";
import type { Trigger } from "../types";
import type { InspectorCtx } from "./ctx";
import { ConnectorSelect, CustomizationNoteField, IdInput } from "./editors";
import { queryParts, searchOf, withoutLegacy } from "./trigger-query";
import { AiFields } from "./TriggerAi";
import { ReadFields } from "./TriggerRead";
import { WatchFields } from "./TriggerWatch";
import { ScheduleWhen } from "./TriggerWhen";
import { Wiring } from "./Wiring";

/** The selected trigger: what every kind has. Each kind's own settings are in the Trigger… files here. */

export function TriggerInspector({ trigger, onChange, onRename, onDelete, onTest, ctx }: { trigger: Trigger; onChange(t: Trigger): void; onRename(id: string): void; onDelete(): void; onTest(): void; ctx: InspectorCtx }) {
  const t = trigger;
  const set = (patch: Partial<Trigger>) => onChange({ ...t, ...patch });
  const conn = ctx.connectors.find((c) => c.id === t.connector);
  const qs = conn ? ctx.querySchema(conn.type) : null;
  const att = (ctx.live?.attention ?? []).filter((a) => a.key.includes(`:${t.id}`));
  const check = useAction();
  // Check now runs the saved trigger, so only one that's saved, unchanged and able to take work in.
  const saved = !!ctx.live?.triggers?.[t.id];
  // Its connection hears about new work live (Slack's Socket Mode, a watched folder): no interval to set.
  const times = ctx.live?.triggers?.[t.id];
  const live = t.kind === "connector" && !!times?.live && times.connector === t.connector;
  const checkBlock = !saved
    ? "Save the pipeline first."
    : ctx.dirty
      ? "Save your changes first: Check now runs the saved trigger."
      : !ctx.live?.running
        ? "Start the pipeline first."
        : ctx.live?.paused
          ? ctx.live.pausedBy === "all"
            ? "Night Shift is paused."
            : ctx.live.pausedBy === "project"
              ? "This pipeline's project is paused."
              : ctx.live.pausedBy === "focus"
                ? "Held: not in this `ns run --only`."
                : "This pipeline is paused."
          : ctx.live?.triggers[t.id]?.checking
            ? "It's checking now."
            : null;
  const { githubMode, releases, searchKey } = queryParts(conn, qs, t);
  return (
    <div data-testid="trigger-inspector">
      <h3>
        {t.name || t.id} <span className="dim small">{t.kind === "ai" ? "AI trigger" : t.kind === "schedule" ? "Schedule" : "Trigger"}</span>
      </h3>
      {att.map((a) => (
        <p key={a.key} className="bad small">
          {a.message ?? a.key}
        </p>
      ))}
      <div className="row" style={{ marginBottom: 10 }}>
        <button
          onClick={() =>
            void check.run(
              () => call<{ started: boolean; new: number }>("trigger.check-now", { pipeline: ctx.pipeline.id, trigger: t.id }),
              (r) => (!r.started ? "It was already checking." : r.new ? `Took in ${r.new} new item${r.new === 1 ? "" : "s"}.` : "Nothing new."),
            )
          }
          disabled={check.busy || !!checkBlock}
          title={checkBlock ?? (t.kind === "ai" ? "Run it now: asks AI once (a paid call); the countdown starts again from now" : live ? "Check for work now, in case anything was missed" : "Check for work now; the countdown starts again from now")}
          data-testid="check-now"
        >
          {check.busy ? "Checking…" : "Check now"}
        </button>
        <button onClick={onTest} data-testid="test-item">
          Run a test item…
        </button>
      </div>
      {check.error && <p className="bad small">{check.error}</p>}
      {check.done && <p className="ok-text small">{check.done}</p>}
      <fieldset disabled={!ctx.edit} style={{ border: 0, padding: 0, margin: 0 }}>
        <Field label="Name">
          <input value={t.name ?? ""} placeholder={t.id} onChange={(e) => set({ name: e.target.value || undefined })} data-testid="trigger-name" />
        </Field>
        <Field label="Description" help="Shown when you hover over the trigger on the canvas.">
          <textarea rows={2} maxLength={500} value={t.description ?? ""} onChange={(e) => set({ description: e.target.value || undefined })} data-testid="trigger-description" />
        </Field>
        <CustomizationNoteField value={t.customizationNote} onChange={(customizationNote) => set({ customizationNote })} testid="trigger-customization" />
        <Field label="Id" help="Lines, items' source field and rules like source == '…' use it; lines and rules follow when you change it.">
          <IdInput value={t.id} problem={(to) => idProblem(ctx.pipeline, t.id, to)} onRename={onRename} />
        </Field>
        <Field label="Kind">
          <select
            value={t.kind}
            onChange={(e) => {
              const kind = e.target.value as Trigger["kind"];
              if (kind === "ai") set({ kind, connector: undefined, tool: undefined, input: undefined, items: "", filter: undefined, prompt: "" });
              else if (t.kind === "ai") set({ kind, prompt: undefined, model: undefined, perRun: undefined });
              else set({ kind });
            }}
          >
            <option value="connector">Watch a connection</option>
            <option value="schedule">On a schedule</option>
            <option value="ai">AI on a schedule</option>
          </select>
        </Field>
        {t.kind === "connector" && (
          <Field label="Watch">
            <ConnectorSelect value={t.connector} connectors={ctx.connectors} onChange={(connector) => set({ connector, query: undefined })} />
          </Field>
        )}
        {t.kind === "connector" && githubMode && (
          <SchemaForm
            schema={{ type: "object", properties: { mode: githubMode } }}
            value={t.query ?? {}}
            onChange={(query) => set({ query })}
          />
        )}
      </fieldset>
      {/* Outside the fieldset, so Matches now can be checked in Live too; the designer itself is read-only there. */}
      {t.kind === "connector" && conn && searchKey && !releases && (
        <GitHubSearch
          key={`${t.id}:${t.connector}`}
          value={searchOf(t.query, searchKey)}
          onChange={(search) => set({ query: { ...withoutLegacy(t.query), [searchKey]: search } })}
          connector={conn.id}
          pipeline={ctx.pipeline.id}
          untrusted={t.untrusted}
          edit={ctx.edit}
          itemData={ctx.itemData?.(conn.type) ?? null}
          host={conn.type === "azure-devops" ? "azure-devops" : "github"}
          rest={Object.fromEntries(Object.entries(withoutLegacy(t.query)).filter(([k]) => k !== searchKey))}
        />
      )}
      <fieldset disabled={!ctx.edit} style={{ border: 0, padding: 0, margin: 0 }}>
        {t.kind === "connector" ? (
          <WatchFields t={t} set={set} ctx={ctx} live={live} />
        ) : (
          <>
            <ScheduleWhen t={t} set={set} />
            {t.kind === "ai" ? (
              <AiFields t={t} set={set} ctx={ctx} />
            ) : (
              <ReadFields t={t} set={set} ctx={ctx} />
            )}
          </>
        )}
      </fieldset>
      <h3 style={{ marginTop: 14 }}>Where it goes</h3>
      <Wiring from={t.id} outs={[""]} ctx={ctx} />
      {ctx.edit && (
        <div className="row" style={{ marginTop: 14 }}>
          <span className="grow" />
          <button className="danger small" onClick={onDelete}>
            Delete trigger
          </button>
        </div>
      )}
    </div>
  );
}
