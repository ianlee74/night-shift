import { useCallback, useEffect, useMemo, useState } from "react";
import { Err, Field, FormProblems, SchemaForm, useFormProblems } from "../../../components";
import { unwrap } from "../../../../shared/form";
import { call, cls, useNav } from "../../../lib";
import { AdoWorkItemTypes, freeId, type ModuleType } from "../shared";
import { StepBody, StepRail, WizardNav, WizardShell } from "./Frame";
import { GitHubAppSetup } from "./GitHubApp";
import { ScriptSource, ScriptTest } from "./ScriptSource";
import { fieldKey, fieldLabel, missing, stepsFor, subSchema, visible, type FieldRef, type StepDef } from "./steps";

/**
 * A connector's guided setup: the type's own settings and secrets, a few at a time with help
 * beside them, then a real test and what to do next. It saves as it goes: the connector is made as
 * soon as everything it must have is filled in, and secrets typed before that are saved right after.
 */

export interface WizConnector {
  id: string;
  name: string;
  type: string;
  config: unknown;
  enabled: boolean;
}

interface Tool {
  name: string;
  access: string;
  description?: string;
}

const secretNames = (list: string[]) => new Set(list.map((n) => n.split(":").slice(2).join(":")));

export function ConnectorWizard({ type, existing, taken, onClose, onDone }: { type: ModuleType; existing?: WizConnector; taken: string[]; onClose(made?: string): void; onDone(id: string): void }) {
  const schema = type.schema ? unwrap(type.schema) : null;
  const def = useMemo(() => stepsFor(type.name, Object.keys(schema?.properties ?? {}), type.secrets), [type.name, schema, type.secrets]);
  const rail = useMemo(() => [...def.steps.map((s) => ({ id: s.id, label: s.label })), { id: "test", label: "Test" }, { id: "done", label: "Done" }], [def]);
  const [id] = useState(() => existing?.id ?? freeId(type.name, taken));
  const [saved, setSaved] = useState(!!existing);
  const [name, setName] = useState(existing?.name ?? type.title);
  const [config, setConfig] = useState<Record<string, unknown>>(() => ({ ...((existing?.config as Record<string, unknown>) ?? {}) }));
  const [dirty, setDirty] = useState(!existing);
  // Secrets typed but not saved yet (a connector must exist before it can hold one).
  const [pending, setPending] = useState<Record<string, string>>({});
  const [have, setHave] = useState<Set<string>>(new Set());
  const [at, setAt] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Bumped after each save, so the work item type list is read again (e.g. with a token fixed on step 2).
  const [savedCount, setSavedCount] = useState(0);
  const problems = useFormProblems();
  const step: StepDef | undefined = def.steps[at];
  const title = `${existing ? "Set up" : "Add"} ${type.title}`;

  const loadSecrets = useCallback(async () => {
    try {
      setHave(secretNames(await call<string[]>("secret.list", { scope: "connector", id })));
    } catch {
      // Not saved yet: it has none.
    }
  }, [id]);
  useEffect(() => {
    if (existing) void loadSecrets();
  }, [existing, loadSecrets]);

  /** Saves the connector (making it the first time), then any secrets waiting for it. */
  async function persist(next?: Record<string, unknown>) {
    const cfg = next ?? config;
    await call("connector.put", { config: { id, name: name.trim() || type.title, type: type.name, config: cfg, enabled: existing?.enabled ?? true } });
    setSaved(true);
    setDirty(false);
    if (next) setConfig(next);
    const waiting = Object.entries(pending).filter(([, v]) => v);
    for (const [n, value] of waiting) await call("secret.set", { scope: "connector", id, name: n, value });
    if (waiting.length) setPending({});
    await loadSecrets();
    setSavedCount((n) => n + 1);
  }

  const change = (v: unknown) => {
    setConfig((v && typeof v === "object" ? v : {}) as Record<string, unknown>);
    setDirty(true);
    setError(null);
  };

  async function next() {
    setError(null);
    // A JSON box that doesn't parse would be saved as it was before.
    if (problems.list.length) return setError("Fix the setting that isn't valid JSON to go on.");
    if (step) {
      const sofar = def.steps.slice(0, at + 1);
      const miss = missing(schema, config, sofar.flatMap((s) => [...(s.fields ?? []), ...(s.more ?? [])].map(fieldKey)));
      if (miss.length) return setError(`Fill in ${miss.map((k) => fieldLabel(schema, k)).join(", ")} to go on.`);
      const needFields = step.needFields?.filter((f) => visible(f, config, schema)).map(fieldKey).filter((k) => config[k] === undefined || config[k] === "") ?? [];
      if (needFields.length) return setError(`Fill in ${needFields.map((k) => fieldLabel(schema, k)).join(", ")} to go on.`);
      const needs = sofar
        .flatMap((s) => s.needSecrets ?? [])
        .filter((f) => visible(f, config, schema))
        .map(fieldKey)
        .filter((n) => !have.has(n) && !pending[n]);
      if (needs.length) return setError(`Paste the ${needs.join(", ")} to go on: the connector can't work without it.`);
      // Saved as you go, as soon as everything the connector must have is there.
      const waiting = Object.values(pending).some(Boolean);
      if (!missing(schema, config, Object.keys(schema?.properties ?? {})).length && (dirty || waiting || !saved)) {
        setBusy(true);
        try {
          await persist();
        } catch (e) {
          return setError((e as Error).message);
        } finally {
          setBusy(false);
        }
      }
    }
    setAt((i) => Math.min(i + 1, rail.length - 1));
  }
  const back = () => (setError(null), setAt((i) => Math.max(i - 1, 0)));

  const fields = (refs: FieldRef[] | undefined, drawn: string[] = []) =>
    (refs ?? [])
      .filter((f) => visible(f, config, schema) && !drawn.includes(fieldKey(f)))
      .map(fieldKey)
      .map((k) => {
        const sub = subSchema(schema, k);
        return sub ? (
          <div key={k} data-testid={`wizard-field-${k}`}>
            <SchemaForm schema={sub} value={config} onChange={change} />
          </div>
        ) : null;
      });

  /** A secret's write-only field, with whether one is saved. */
  const secretInput = (n: string) => (
    <div key={n} className="wiz-secret" data-testid={`wizard-secret-${n}`}>
      <Field label={`${n} (kept secret)`} help={type.secretHelp?.[n]}>
        <span className="row">
          <input
            type="password"
            autoComplete="off"
            placeholder={have.has(n) ? "Saved. Type a new value to replace it" : "Paste it here"}
            value={pending[n] ?? ""}
            onChange={(e) => (setPending({ ...pending, [n]: e.target.value }), setError(null))}
          />
          <span className={cls("badge", have.has(n) ? "ok" : "amber")}>{pending[n] ? "saved when you click Next" : have.has(n) ? "set" : "not set"}</span>
        </span>
      </Field>
    </div>
  );

  const stepFields = (s: StepDef) => (
    <FormProblems.Provider value={problems.report}>
      {/* A type with no form of its own (a folder module that describes nothing) is edited as JSON. */}
      {!schema?.properties && s.id === "settings" ? <SchemaForm schema={type.schema} value={config} onChange={change} /> : fields(s.fields, s.drawn)}
      {s.custom === "github-app" && config.token === "app" && (
        <GitHubAppSetup config={config} appIdField={fields(["appId"])} keyInput={secretInput("appKey")} onKeyFile={(text) => (setPending((p) => ({ ...p, appKey: text })), setError(null))} />
      )}
      {!!s.more?.some((f) => visible(f, config, schema) && !s.drawn?.includes(fieldKey(f))) && (
        <details className="advanced" data-testid="wizard-more">
          <summary>More options</summary>
          {fields(s.more, s.drawn)}
        </details>
      )}
    </FormProblems.Provider>
  );

  return (
    <WizardShell title={title} type={type.name} onClose={() => onClose(saved ? id : undefined)}>
      <StepRail steps={rail} at={at} onGo={busy ? undefined : (i) => (setError(null), setAt(i))} />

      {step && (
        <StepBody
          help={
            <>
              {!!step.help?.length && (
                <>
                  <b className="cap">How to</b>
                  <ol>
                    {step.help.map((h) => (
                      <li key={h}>{h}</li>
                    ))}
                  </ol>
                </>
              )}
              {!!step.secrets?.length && <p className="small">Keys and passwords are stored encrypted on this computer. They can be replaced but are never shown again.</p>}
              <div className="wiz-tech">
                Saved as you go, as connector <span className="mono">{id}</span> (type <span className="mono">{type.name}</span>).
                {saved ? " It's saved; closing keeps it." : " It's made once the needed settings are filled in."}
              </div>
            </>
          }
        >
          <h3 data-testid="wizard-title">{step.title}</h3>
          {step.intro && <p>{step.intro}</p>}
          {at === 0 && (
            <Field label="Name" help="What this connector is called in Night Shift.">
              <input value={name} onChange={(e) => (setName(e.target.value), setDirty(true))} data-testid="wizard-name" />
            </Field>
          )}
          {step.custom === "script-source" ? (
            <ScriptSource
              ctx={{
                id,
                saved,
                existing: !!existing,
                config,
                persist,
                fields: stepFields(step),
              }}
            />
          ) : (
            // Only the step that draws the work item type looks the types up.
            <AdoWorkItemTypes connector={step.fields?.some((f) => fieldKey(f) === "workItemType") ? id : null} type={type.name} saved={saved} reload={savedCount}>
              {stepFields(step)}
            </AdoWorkItemTypes>
          )}
          {(step.secrets ?? [])
            .filter((f) => visible(f, config, schema) && !step.drawn?.includes(fieldKey(f)))
            .map((f) => secretInput(fieldKey(f)))}
          <Err error={error} />
          <WizardNav onBack={at > 0 ? back : undefined} onNext={() => void next()} busy={busy} nextLabel={at === def.steps.length - 1 ? "Next: test" : "Next"} />
        </StepBody>
      )}

      {!step && rail[at]?.id === "test" && (
        <StepBody help={<div className="wiz-tech">This runs the same check as Settings → Connectors → Test, on connector <span className="mono">{id}</span>.</div>}>
          <h3 data-testid="wizard-title">Check that it works</h3>
          {type.name === "script" ? <ScriptTest id={id} note={def.test} /> : <TestStep id={id} note={def.test} />}
          <WizardNav onBack={back} onNext={() => void next()} nextLabel="Next" />
        </StepBody>
      )}

      {!step && rail[at]?.id === "done" && <DoneStep id={id} name={name.trim() || type.title} next={def.done} onBack={back} onDone={() => onDone(id)} />}
    </WizardShell>
  );
}

/** The real check: the connector's own status, run as the step opens and again on request. */
function TestStep({ id, note }: { id: string; note: string }) {
  const [res, setRes] = useState<{ ok: boolean; detail?: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [canSend, setCanSend] = useState(false);
  const [sent, setSent] = useState<{ ok: boolean; text: string } | null>(null);
  const run = useCallback(async () => {
    setBusy(true);
    try {
      setRes(await call<{ ok: boolean; detail?: string }>("connector.test", { id }));
    } catch (e) {
      setRes({ ok: false, detail: (e as Error).message });
    } finally {
      setBusy(false);
    }
  }, [id]);
  useEffect(() => {
    void run();
    let live = true;
    call<Tool[]>("connector.tools", { id })
      .then((ts) => live && setCanSend(ts.some((t) => t.name === "send" && t.access === "write")))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [id, run]);
  async function send() {
    setBusy(true);
    setSent(null);
    try {
      await call("connector.test-message", { connector: id });
      setSent({ ok: true, text: "Sent a test message. Check that it arrived." });
    } catch (e) {
      setSent({ ok: false, text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <p>{note}</p>
      {!res && <p className="dim">Testing…</p>}
      {res && (
        <p className="wiz-result" data-ok={String(res.ok)} data-testid="wizard-test-result" role="status">
          <b>{res.ok ? "It works." : "Not working yet:"}</b> <span className="mono">{res.detail}</span>
        </p>
      )}
      {res && !res.ok && <p className="dim small">Go back to fix a setting, then test again. You can also finish now and fix it later from the connector's page.</p>}
      <div className="row">
        <button disabled={busy} onClick={() => void run()} data-testid="wizard-test-run">
          {busy ? "Testing…" : "Test again"}
        </button>
        {canSend && (
          <button disabled={busy} onClick={() => void send()} title="Posts a short test message through this connector, so you can see it arrive." data-testid="wizard-test-send">
            Send a test message
          </button>
        )}
      </div>
      <p role="status" className={sent?.ok ? "ok-text" : "bad"}>
        {sent?.text}
      </p>
    </>
  );
}

function DoneStep({ id, name, next, onBack, onDone }: { id: string; name: string; next: string; onBack(): void; onDone(): void }) {
  const nav = useNav();
  const [tools, setTools] = useState<Tool[] | null>(null);
  useEffect(() => {
    let live = true;
    call<Tool[]>("connector.tools", { id })
      .then((ts) => live && setTools(ts))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [id]);
  const reads = (tools ?? []).filter((t) => t.access !== "write");
  const writes = (tools ?? []).filter((t) => t.access === "write");
  const list = (ts: Tool[]) => (
    <ul className="wiz-tools">
      {ts.map((t) => (
        <li key={t.name} className="badge mono" title={t.description}>
          {t.name}
        </li>
      ))}
    </ul>
  );
  return (
    <StepBody>
      <h3 data-testid="wizard-title">{name} is set up ✓</h3>
      <p>{next}</p>
      {tools && tools.length > 0 && (
        <div data-testid="wizard-tools">
          {reads.length > 0 && (
            <>
              <p className="cap">Pipeline steps will be able to read</p>
              {list(reads)}
            </>
          )}
          {writes.length > 0 && (
            <>
              <p className="cap">And change, only if you grant it</p>
              {list(writes)}
            </>
          )}
        </div>
      )}
      <WizardNav onBack={onBack} onNext={onDone} nextLabel="Finish" nextTestId="wizard-finish">
        <button onClick={() => (onDone(), nav.go("pipelines"))} data-testid="wizard-pipelines">
          Go to Pipelines
        </button>
      </WizardNav>
    </StepBody>
  );
}
