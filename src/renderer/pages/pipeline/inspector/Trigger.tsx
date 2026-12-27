import { CheckField, Field, FieldGroup, JsonField, SchemaForm } from "../../../components";
import { ToolInput } from "../../../ToolInput";
import { call, useAction } from "../../../lib";
import { ChannelOffers } from "../../settings/shared";
import { GitHubSearch } from "../GitHubSearch";
import { idProblem } from "../refs";
import { IntervalPicker } from "../IntervalPicker";
import { nextSlot } from "../../../../shared/schedule";
import type { Live, Trigger } from "../types";
import type { InspectorCtx } from "./ctx";
import { ConnectorSelect, IdInput, List, ModelSelect, Save, ToolSelect, Writes } from "./editors";
import { Wiring } from "./Wiring";

const DAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"] as const;

/** The next time a schedule with set times fires, worked out from its fields as they are now. */
function NextRun({ t }: { t: Trigger }) {
  if (!t.at?.length) return <span>Add a time</span>;
  const next = nextSlot({ at: t.at, days: t.days ?? [], monthDays: t.monthDays, months: t.months }, Date.now());
  if (next === null) return <span style={{ color: "var(--warn, #c80)" }}>Never: no month in it has those days</span>;
  return <span>{new Date(next).toLocaleString(undefined, { weekday: "short", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" })}</span>;
}

/** The timing fields a schedule and an AI trigger share. */
function ScheduleWhen({ t, set }: { t: Trigger; set(patch: Partial<Trigger>): void }) {
  return (
    <>
      <Field label="Repeat">
        <select
          value={t.everySec ? "every" : "at"}
          data-testid="repeat"
          onChange={(e) =>
            e.target.value === "every"
              ? set({ everySec: 86400, at: [], days: [], monthDays: undefined, months: undefined })
              : set({ everySec: undefined, at: t.at?.length ? t.at : ["09:00"] })
          }
        >
          <option value="every">Every…</option>
          <option value="at">At set times</option>
        </select>
      </Field>
      {t.everySec ? (
        <Field label="Every">
          <IntervalPicker value={t.everySec} min={60} onChange={(everySec) => set({ everySec })} testid="every" />
        </Field>
      ) : (
        <>
          <FieldGroup label="At times (HH:MM)">
            <List value={t.at ?? []} onChange={(at) => set({ at })} placeholder="09:00" />
          </FieldGroup>
          <Field label="On days (none: every day)">
            <div>
              {DAYS.map((d) => (
                <label key={d} style={{ marginRight: 8 }}>
                  <input type="checkbox" checked={(t.days ?? []).includes(d)} onChange={(e) => set({ days: e.target.checked ? [...(t.days ?? []), d] : (t.days ?? []).filter((x) => x !== d) })} /> {d}
                </label>
              ))}
            </div>
          </Field>
          <Field label="On days of the month (none: any day)" help="A day a month doesn't have is skipped that month. Use Last for the end of every month.">
            <div style={{ display: "grid", gridTemplateColumns: "repeat(7, auto)", gap: 4, justifyContent: "start" }}>
              {[...Array.from({ length: 31 }, (_, i) => i + 1), "last" as const].map((d) => {
                const on = (t.monthDays ?? []).includes(d);
                return (
                  <button
                    key={d}
                    type="button"
                    className={on ? "primary" : ""}
                    aria-pressed={on}
                    onClick={() => {
                      const next = on ? (t.monthDays ?? []).filter((x) => x !== d) : [...(t.monthDays ?? []), d];
                      set({ monthDays: next.length ? next : undefined });
                    }}
                  >
                    {d === "last" ? "Last" : d}
                  </button>
                );
              })}
            </div>
          </Field>
          <Field label="In months (none: every month)">
            <div>
              {MONTHS.map((m) => (
                <label key={m} style={{ marginRight: 8 }}>
                  <input
                    type="checkbox"
                    checked={(t.months ?? []).includes(m)}
                    onChange={(e) => {
                      const next = e.target.checked ? [...(t.months ?? []), m] : (t.months ?? []).filter((x) => x !== m);
                      set({ months: next.length ? next : undefined });
                    }}
                  />{" "}
                  {m}
                </label>
              ))}
            </div>
          </Field>
          <Field label="Next run">
            <NextRun t={t} />
          </Field>
        </>
      )}
    </>
  );
}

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
  // A connector whose query has a search designer (a code host) gets it in place of the plain form.
  const githubMode = conn?.type === "github" && qs?.properties?.mode;
  const releases = githubMode && (t.query as { mode?: string } | undefined)?.mode === "releases";
  const searchKey = Object.entries(qs?.properties ?? {}).find(([, p]) => p.widget === "code-search" || p.widget === "github-search")?.[0] ?? null;
  // Older triggers named one `label` and a `repos` list beside the search: they fold into the
  // search, and the old `queue`/`prs` switches (no longer read) go, the first time it's edited.
  const searchOf = (query: unknown) => {
    const x = (query ?? {}) as Record<string, unknown>;
    let s = typeof x[searchKey ?? "search"] === "string" ? (x[searchKey ?? "search"] as string) : "";
    if (Array.isArray(x.repos) && x.repos.length && !/(^|\s)(repo|org|user):/.test(s)) s = `${x.repos.map((r) => `repo:${r}`).join(" ")} ${s}`;
    if (typeof x.label === "string" && x.label && !s.includes("label:")) s = `${s} label:${/[\s,]/.test(x.label) ? `"${x.label}"` : x.label}`;
    return s.trim();
  };
  const withoutLegacy = (query: unknown) => {
    const { label: _l, repos: _r, queue: _q, prs: _p, ...rest } = (query ?? {}) as Record<string, unknown>;
    return rest;
  };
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
          value={searchOf(t.query)}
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
          <>
            <ChannelOffers key={conn?.id} connector={conn?.id ?? null} type={conn?.type} status>
            {conn && searchKey && qs?.properties && Object.keys(qs.properties).length > 1 && (
              // The query's other settings, beside the search designer (e.g. Azure DevOps' WIQL condition).
              <SchemaForm
                schema={{ ...qs, properties: Object.fromEntries(Object.entries(qs.properties).filter(([k]) => k !== searchKey && !(githubMode && k === "mode") && (!releases || (k !== "sort" && k !== "priorityLabels")))) }}
                value={withoutLegacy(t.query)}
                onChange={(rest) => set({ query: { ...(rest as object), [searchKey]: searchOf(t.query) } })}
              />
            )}
            {conn && !searchKey && (
              <Field label="Take in">
                {qs?.properties && Object.keys(qs.properties).length ? <SchemaForm schema={qs} value={t.query ?? {}} onChange={(query) => set({ query })} /> : <JsonField value={t.query ?? {}} onChange={(query) => set({ query })} rows={3} label="Query" />}
              </Field>
            )}
            </ChannelOffers>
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
        ) : (
          <>
            <ScheduleWhen t={t} set={set} />
            {t.kind === "ai" ? (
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
            ) : (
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
            )}
              </>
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
