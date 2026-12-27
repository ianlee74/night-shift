import { useRef, useState } from "react";
import { Field, FieldGroup, JsonField, Toggle } from "../../../components";
import { money, ms } from "../../../lib";
import { carryOutput, idProblem } from "../refs";
import { canDisable, offOutputs, outputsOf, STEP_KINDS, type Edge, type Step } from "../types";
import type { InspectorCtx } from "./ctx";
import { CustomizationNoteField, IdInput, List, ModelSelect, needsAgent, useFieldsBefore, Writes, type ModelUse } from "./editors";
import { Wiring } from "./Wiring";
import type { KindProps } from "./kind";
import { ActionFields } from "./Action";
import { AskFields } from "./Ask";
import { BuildFields } from "./Build";
import { DecisionFields } from "./Decision";
import { JoinFields, WaitFields } from "./Flow";

/** The selected step: what every kind has. Each kind's own settings are in its file here. */

export function StepInspector({ step, onChange, onRename, onDelete, onRelease, ctx }: { step: Step; onChange(s: Step, edges?: Edge[]): void; onRename(id: string): void; onDelete(): void; onRelease(): void; ctx: InspectorCtx }) {
  const s = step;
  const set = (patch: Partial<Step>) => onChange({ ...s, ...patch });
  /** The step and its lines as they were when the box that names an output got the focus. */
  const naming = useRef<{ step: Step; edges: Edge[] } | null>(null);
  const names = { onFocusCapture: () => void (naming.current = { step: s, edges: ctx.pipeline.edges }), onBlurCapture: () => void (naming.current = null) };
  /** A change to what names the step's outputs: a renamed one keeps its lines. */
  const setOutputs = (patch: Partial<Step>) => {
    const was = naming.current ?? { step: s, edges: ctx.pipeline.edges };
    const now = carryOutput(was.step, { ...s, ...patch }, was.edges);
    onChange(now.step, now.edges);
  };
  const ro = !ctx.edit;
  const [json, setJson] = useState(false);
  const fields = useFieldsBefore(ctx, s.id);
  const kind = STEP_KINDS.find((k) => k.kind === s.kind)!;
  const counts = ctx.live?.live[s.id] ?? {};
  const stat = ctx.live?.stats[s.id];
  const problems = (ctx.live?.problems ?? []).filter((x) => x.at === s.id);
  const aiStep = (s.kind === "decision" && (s.method ?? "ai") === "ai") || s.kind === "build";
  const decider = s.kind === "decision" && s.method === "decider";
  const modelUse: ModelUse = decider ? "decide" : needsAgent(s) ? "agent" : "ask";
  const kindProps: KindProps = { s, set, setOutputs, names, fields, ctx };

  return (
    <div data-testid="step-inspector">
      <h3>
        {s.name} <span className="dim small">{kind.label}</span>
      </h3>
      <p className="dim small">{kind.help}</p>
      {problems.map((x, i) => (
        <p key={i} className={x.level === "error" ? "bad small" : "warn-text small"}>
          {x.message}
        </p>
      ))}
      {!ctx.edit && (
        <section data-testid="step-live">
          <div className="pc-stat">
            <span className="dim">Now</span>
            <span>
              {Object.entries(counts)
                .map(([k, n]) => `${n} ${k.replace("_", " ")}`)
                .join(", ") || "nothing here"}
            </span>
            {stat && (
              <>
                <span className="dim">Runs (30 days)</span>
                <span>{stat.runs}</span>
                <span className="dim">Time</span>
                <span>
                  {ms(Math.round(stat.avgMs))} avg · {ms(Math.round(stat.p90Ms))} p90
                </span>
                <span className="dim">Cost</span>
                <span>
                  {money(stat.avgUsd)} avg · {money(stat.p90Usd)} p90
                </span>
              </>
            )}
          </div>
          {(counts.paused ?? 0) > 0 && (
            <button className="primary" style={{ marginTop: 8 }} onClick={onRelease} data-testid="release-step">
              Let {counts.paused} paused item{counts.paused === 1 ? "" : "s"} go on
            </button>
          )}
        </section>
      )}
      <fieldset disabled={ro} style={{ border: 0, padding: 0, margin: "10px 0 0" }}>
        {json ? (
          <>
            <JsonField value={s} onChange={(v) => v && typeof v === "object" && !Array.isArray(v) && onChange({ ...(v as Step), id: s.id })} rows={18} label="Step" />
            <p className="dim small">Change the id in the form: lines and rules that name it follow it there.</p>
          </>
        ) : (
          <>
            {s.disabled && canDisable(s) && <p className="muted" style={{ margin: "0 0 8px" }}>Turned off.</p>}
            <Field label="Name">
              <input value={s.name} onChange={(e) => set({ name: e.target.value })} data-testid="step-name" />
            </Field>
            <Field label="Id" help="Lines and visits('…') in rules use it; they follow when you change it.">
              <IdInput value={s.id} problem={(to) => idProblem(ctx.pipeline, s.id, to)} onRename={onRename} />
            </Field>
            <Field label="Description" help="Shown when you hover over the step on the canvas. Left empty, AI writes one after you save.">
              <textarea rows={2} maxLength={500} value={s.description ?? ""} onChange={(e) => set({ description: e.target.value || undefined })} data-testid="step-description" />
            </Field>
            <CustomizationNoteField value={s.customizationNote} onChange={(customizationNote) => set({ customizationNote })} testid="step-customization" />

            {s.kind === "decision" && <DecisionFields {...kindProps} />}
            {s.kind === "build" && <BuildFields {...kindProps} />}
            {(s.kind === "action" || s.kind === "monitor") && <ActionFields {...kindProps} />}
            {s.kind === "ask" && <AskFields {...kindProps} />}
            {s.kind === "join" && <JoinFields {...kindProps} />}
            {s.kind === "wait" && <WaitFields {...kindProps} />}

            {(s.kind === "ask" || (s.kind === "decision" && s.method !== "rule") || s.kind === "build" || s.kind === "action" || s.kind === "monitor") && (
              <div {...names}>
                <FieldGroup label={s.kind === "ask" ? "Choices (its outputs)" : s.kind === "build" ? "Extra outputs" : s.kind === "decision" ? "Outputs" : "Outputs (optional)"} help={s.kind === "build" ? 'An agent picks one with a last line "OUTPUT: <name>"; otherwise "done".' : undefined}>
                  <List value={s.outputs ?? []} onChange={(outputs) => setOutputs({ outputs })} placeholder="output" testid="step-outputs" />
                </FieldGroup>
              </div>
            )}
            {(aiStep || (s.kind === "decision" && s.method === "code")) && (
              <FieldGroup label="Fields it writes" help="AI steps answer in this shape; later steps use them as {{field}}.">
                <Writes value={s.writes ?? {}} onChange={(writes) => set({ writes })} />
              </FieldGroup>
            )}
            {aiStep && (
              <>
                <FieldGroup label="Connections it may read" help="Read only: only actions write.">
                  <div>
                    {ctx.connectors.map((c) => {
                      const on = (s.grants ?? []).some((g) => g.connector === c.id);
                      return (
                        <Toggle key={c.id} on={on} label={c.name} onChange={(v) => set({ grants: v ? [...(s.grants ?? []), { connector: c.id }] : (s.grants ?? []).filter((g) => g.connector !== c.id) })} />
                      );
                    })}
                  </div>
                </FieldGroup>
                <Field label="Model" help={needsAgent(s) ? "Auto lets the app choose. Lists the models of every AI provider that can work as an agent." : "Auto lets the app choose. Lists the language models of every AI provider."}>
                  <ModelSelect value={s.model ?? "auto"} models={ctx.models} use={modelUse} onChange={(model) => set({ model })} />
                </Field>
              </>
            )}
            {decider && (
              <Field label="Model" help="Auto uses the Decisions job's chain (Settings → AI). Lists decision makers, such as TypeSafe.ai's Jev, and models that can answer one.">
                <ModelSelect value={s.model ?? "auto"} models={ctx.models} use="decide" onChange={(model) => set({ model })} />
              </Field>
            )}
            <Toggle on={!!s.pauseBefore} onChange={(pauseBefore) => set({ pauseBefore })} label="Pause before this step (items wait until you let them go on)" />
            {canDisable(s) && (
              <>
                <Toggle on={!!s.disabled} onChange={(on) => set({ disabled: on || undefined })} label="Turn off this step" />
                <p className="muted" style={{ fontSize: 12, margin: "2px 0 8px" }}>
                  {offOutputs(s).length === 1 ? `Items skip it and go on by "${offOutputs(s)[0]}"; it runs nothing and writes no fields.` : "Items wait in Needs you here for you to pick an output."} Items already under way keep the version they started on; use Retry from… to move them.
                  {s.disabled && s.pauseBefore ? " Pause before has no effect while the step is off." : ""}
                </p>
              </>
            )}
          </>
        )}
      </fieldset>
      <h3 style={{ marginTop: 14 }}>Where it goes</h3>
      <Wiring from={s.id} outs={outputsOf(s)} ctx={ctx} />
      {ctx.edit && (
        <div className="row" style={{ marginTop: 14, gap: 8 }}>
          <button className="ghost small" onClick={() => setJson((v) => !v)}>
            {json ? "Back to the form" : "Edit as JSON"}
          </button>
          <span className="grow" />
          <button className="danger small" onClick={onDelete} data-testid="delete-step">
            Delete step
          </button>
        </div>
      )}
    </div>
  );
}
