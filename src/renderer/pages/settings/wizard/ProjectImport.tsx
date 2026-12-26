import { useEffect, useMemo, useState } from "react";
import { Err, Field, Modal, ProgramsToApprove, type ProgramToApprove } from "../../../components";
import { call, fileToBase64, useAction, useNav, useProject } from "../../../lib";
import { ConnectorIcon } from "../ConnectorIcon";
import { StepBody, StepRail, WizardNav } from "./Frame";
import "./wizard.css";

/**
 * Import a project file (Settings → Projects → Import project): File, Project, Pipelines, Connections,
 * This computer, Review, Secrets, Done. Nothing is saved until Review's "Import, stopped", and then
 * everything is saved together. Secrets come last because a secret needs the connection it belongs to.
 */

interface Need {
  at: string;
  kind: "checkout" | "folder" | "command" | "args";
  repo?: string;
  connector?: string;
}
/** Something the file's project would allow on this PC. Left out unless ticked. */
interface Power {
  key: string;
  kind: "setup" | "shell" | "folder" | "env";
  text: string;
  warning?: string;
}
interface Plan {
  project: { id: string; name: string; description?: string; freeId: string };
  pipelines: { id: string; name: string; freeId: string; connectors: string[]; steps: number }[];
  projectConnectors: string[];
  connectors: { id: string; name: string; type: string; key: string | null; installed: boolean; freeId: string; candidates: { id: string; name: string; strong: boolean }[]; usedBy: string[]; runsProgram: boolean }[];
  needs: Need[];
  powers: Power[];
  models: { pipeline: string; step: string; provider: string }[];
  icon: string | null;
  notes: string[];
}
interface Problem {
  level: "error" | "warning";
  message: string;
  at?: string;
}
interface Result {
  dryRun: boolean;
  project: { id: string; name: string };
  pipelines: { id: string; name: string; problems: Problem[] }[];
  connectors: { made: string[]; used: { fileId: string; id: string }[] };
  programs: ProgramToApprove[];
  refused: Power[];
  presets: string[];
  secrets: { scope: string; id: string; name: string }[];
  missing: Need[];
  notes?: string[];
}

const STEPS = [
  { id: "file", label: "File" },
  { id: "project", label: "Project" },
  { id: "pipelines", label: "Pipelines" },
  { id: "connections", label: "Connections" },
  { id: "computer", label: "This computer" },
  { id: "review", label: "Review" },
  { id: "secrets", label: "Secrets" },
  { id: "done", label: "Done" },
];

const POWER_KIND: Record<Power["kind"], string> = { setup: "Setup command", shell: "Shell command agents may run", folder: "Writable folder", env: "Environment setting" };

const needLabel = (n: Need, plan: Plan) => {
  const m = /^connector:([^.]+)\.config\.(.+)$/.exec(n.at);
  if (m) {
    const c = plan.connectors.find((x) => x.id === m[1]);
    const what = { dir: "Folder", cwd: "Working folder", command: "Program", args: "Program arguments" }[m[2]!] ?? m[2];
    return `${c?.name ?? m[1]}: ${what}`;
  }
  if (n.kind === "checkout") return `Where ${n.repo} is checked out`;
  if (n.at.endsWith("worktrees.folder")) return "Folder for worktrees";
  return "A folder the project's agents are given";
};

export function ProjectImport({ initialYaml = "", onClose }: { initialYaml?: string; onClose(): void }) {
  const nav = useNav();
  const scope = useProject();
  const [at, setAt] = useState(0);
  const [yaml, setYaml] = useState(initialYaml);
  /** A chosen project zip (base64) and its name and size; when set it is used instead of the text. */
  const [zip, setZip] = useState<{ data: string; name: string; bytes: number } | null>(null);
  const [plan, setPlan] = useState<Plan | null>(null);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [picked, setPicked] = useState<string[]>([]);
  const [choice, setChoice] = useState<Record<string, string>>({});
  const [values, setValues] = useState<Record<string, string>>({});
  const [models, setModels] = useState<Record<string, string>>({});
  const [allow, setAllow] = useState<string[]>([]);
  const [review, setReview] = useState<Result | null>(null);
  const [done, setDone] = useState<Result | null>(null);
  const [saved, setSaved] = useState<string[]>([]);
  const [accounts, setAccounts] = useState<{ id: string; name: string }[]>([]);
  const act = useAction();

  useEffect(() => {
    void call<{ id: string; name: string }[]>("provider.list").then(setAccounts, () => {});
  }, []);

  const source = () => (zip ? { zip: zip.data } : { yaml });
  const check = () =>
    act.run(async () => {
      const p = await call<Plan>("project.import-plan", source());
      setPlan(p);
      setName(p.project.name);
      setDescription(p.project.description ?? "");
      setPicked(p.pipelines.map((x) => x.id));
      setChoice(Object.fromEntries(p.connectors.map((c) => [c.id, c.installed && c.candidates[0]?.strong ? c.candidates[0].id : "new"])));
      setValues({});
      setModels({});
      setAllow([]);
      return p;
    });

  // The connections something ticked (or the project itself) uses.
  const needed = useMemo(() => {
    if (!plan) return [];
    const ids = new Set([...plan.projectConnectors, ...plan.pipelines.filter((p) => picked.includes(p.id)).flatMap((p) => p.connectors)]);
    return plan.connectors.filter((c) => ids.has(c.id));
  }, [plan, picked]);
  const blocked = needed.filter((c) => !c.installed && (choice[c.id] ?? "new") === "new");
  const asks = useMemo(
    () =>
      !plan
        ? []
        : plan.needs.filter((n) => {
            const m = /^connector:([^.]+)\./.exec(n.at);
            return !m || (needed.some((c) => c.id === m[1]) && (choice[m[1]!] ?? "new") === "new");
          }),
    [plan, needed, choice],
  );
  const modelAsks = (plan?.models ?? []).filter((m) => picked.includes(m.pipeline));

  const args = (dryRun: boolean) => ({
    ...source(),
    dryRun,
    name,
    description,
    pipelines: picked,
    map: Object.fromEntries(needed.map((c) => [c.id, choice[c.id] ?? "new"])),
    values,
    models,
    allow,
  });
  const toReview = () =>
    act.run(async () => {
      const r = await call<Result>("project.import", args(true));
      setReview(r);
      setAt(5);
    });
  const importNow = () =>
    act.run(async () => {
      const r = await call<Result>("project.import", args(false));
      setDone(r);
      setAt(r.secrets.length ? 6 : 7);
    });

  const idea = plan?.project.freeId ?? "";
  const body = () => {
    if (at === 0)
      return (
        <StepBody help={<p>Choose the file (a .zip, or an older .yml) someone exported with Settings → Projects → Export…, or paste a project file's text.</p>}>
          <h3>Which file?</h3>
          <input
            type="file"
            aria-label="Project file"
            accept=".zip,.yml,.yaml,application/zip,text/yaml"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (!f) return;
              void f.arrayBuffer().then((buf) => {
                const b = new Uint8Array(buf);
                setPlan(null);
                if (b.length >= 4 && b[0] === 0x50 && b[1] === 0x4b && b[2] === 3 && b[3] === 4) {
                  void fileToBase64(f).then((data) => setZip({ data, name: f.name, bytes: b.length }));
                } else {
                  setZip(null);
                  setYaml(new TextDecoder().decode(b));
                }
              });
            }}
          />
          {zip ? (
            <p className="small" data-testid="import-zip">
              {zip.name}: a project zip ({Math.max(1, Math.round(zip.bytes / 1024))} KB).{" "}
              <button className="link" onClick={() => (setZip(null), setPlan(null))}>
                Use pasted text instead
              </button>
            </p>
          ) : (
            <textarea rows={10} aria-label="Project file (YAML)" placeholder="nightShift: 3&#10;kind: project" value={yaml} onChange={(e) => (setYaml(e.target.value), setPlan(null))} spellCheck={false} />
          )}
          <div className="row">
            <button disabled={(!zip && !yaml.trim()) || act.busy} onClick={() => void check()} data-testid="import-check-file">
              Check the file
            </button>
          </div>
          {plan && (
            <p role="status" className="ok-text small" data-testid="project-import-found">
              {plan.project.name}: {plan.pipelines.length} pipeline{plan.pipelines.length === 1 ? "" : "s"} and {plan.connectors.length} connection{plan.connectors.length === 1 ? "" : "s"}.
            </p>
          )}
          {plan?.notes.map((n) => (
            <p key={n} className="small dim">
              {n}
            </p>
          ))}
        </StepBody>
      );
    if (!plan) return null;
    if (at === 1)
      return (
        <StepBody help={<p>The import always makes a new project, so nothing you have is changed.</p>}>
          <h3>Name the project</h3>
          <Field label="Project name">
            <input value={name} onChange={(e) => setName(e.target.value)} data-testid="import-project-name" />
          </Field>
          <Field label="What it is">
            <input value={description} onChange={(e) => setDescription(e.target.value)} placeholder="(optional)" />
          </Field>
          {plan.icon && (
            <p className="row small dim" style={{ gap: 8 }} data-testid="import-icon">
              <img className="pj-icon" style={{ width: 32, height: 32 }} src={plan.icon} alt="" /> The file's icon comes with it.
            </p>
          )}
          <p className="small dim">
            Its id will be <span className="mono">{idea}</span>.
          </p>
        </StepBody>
      );
    if (at === 2)
      return (
        <StepBody help={<p>Everything arrives stopped. Pipelines you leave out, and connections only they use, aren't imported.</p>}>
          <h3>Which pipelines?</h3>
          {plan.pipelines.length === 0 && <p className="dim">The file has no pipelines; only the project's settings are imported.</p>}
          {plan.pipelines.map((p) => (
            <label key={p.id} className="row" style={{ gap: 6 }}>
              <input type="checkbox" checked={picked.includes(p.id)} onChange={() => setPicked((s) => (s.includes(p.id) ? s.filter((x) => x !== p.id) : [...s, p.id]))} />
              <span>
                {p.name} <span className="dim small">· {p.steps} step{p.steps === 1 ? "" : "s"}{p.connectors.length ? ` · ${p.connectors.map((c) => plan.connectors.find((x) => x.id === c)?.name ?? c).join(", ")}` : ""}</span>
                {p.freeId !== p.id && <span className="small dim"> · id taken, will be {p.freeId}</span>}
              </span>
            </label>
          ))}
        </StepBody>
      );
    if (at === 3)
      return (
        <StepBody help={<p>If you already have the same connection set up, use it: the project and its pipelines will point at yours, which is never changed. Otherwise a new one is made, and you'll be asked for its secrets at the end.</p>}>
          <h3>Do you already have these connections?</h3>
          {needed.length === 0 && <p className="dim">Nothing here needs a connection.</p>}
          {needed.map((c) => {
            const cur = choice[c.id] ?? "new";
            const strong = c.candidates.find((x) => x.strong);
            return (
              <fieldset key={c.id} className="card" style={{ margin: "6px 0" }} data-testid={`import-conn-${c.id}`}>
                <legend>
                  <ConnectorIcon type={c.type} size={14} /> {c.name} <span className="dim small">({c.type}{c.key ? `, ${c.key}` : ""})</span>
                </legend>
                {!c.installed && <p className="bad small">Needs the module {c.type}; install and trust it in Settings → Modules, then try again.{cur === "new" ? "" : ""}</p>}
                {c.candidates.length > 0 && (
                  <label className="row" style={{ gap: 6 }}>
                    <input type="radio" name={`c-${c.id}`} checked={cur !== "new"} onChange={() => setChoice({ ...choice, [c.id]: c.candidates[0]!.id })} />
                    Use my
                    <select aria-label={`Your connection for ${c.name}`} value={cur === "new" ? c.candidates[0]!.id : cur} onChange={(e) => setChoice({ ...choice, [c.id]: e.target.value })}>
                      {c.candidates.map((x) => (
                        <option key={x.id} value={x.id}>
                          {x.name}
                        </option>
                      ))}
                    </select>
                    {strong && cur === strong.id && <span className="small ok-text">looks the same: {c.key}</span>}
                  </label>
                )}
                <label className="row" style={{ gap: 6 }}>
                  <input type="radio" name={`c-${c.id}`} checked={cur === "new"} disabled={!c.installed} onChange={() => setChoice({ ...choice, [c.id]: "new" })} />
                  Make a new one <span className="small dim">(id {c.freeId})</span>
                </label>
                {cur === "new" && c.runsProgram && <p className="small bad">This runs a program on your computer. You choose the program on the "This computer" step, and it starts only once you approve the whole command in Settings → Connectors.</p>}
              </fieldset>
            );
          })}
        </StepBody>
      );
    if (at === 4)
      return (
        <StepBody help={<p>These only make sense on one computer, so the file doesn't hold them. You can leave one empty and set it later; the pipeline check flags what's missing.</p>}>
          <h3>Where things are on this computer</h3>
          {asks.length === 0 && modelAsks.length === 0 && plan.powers.length === 0 && <p className="dim">Nothing to fill in.</p>}
          {asks.map((n) => (
            <Field key={n.at} label={needLabel(n, plan)}>
              <input value={values[n.at] ?? ""} placeholder={n.kind === "checkout" ? "Folder the repo is cloned into" : n.kind === "folder" ? "A folder that exists" : n.kind === "args" ? "Arguments, separated by spaces" : "Program"} onChange={(e) => setValues({ ...values, [n.at]: e.target.value })} data-testid={`import-need-${n.at}`} />
              {(n.kind === "command" || n.kind === "args") && <span className="small bad"> This runs a program on your computer.</span>}
            </Field>
          ))}
          {modelAsks.map((m) => (
            <Field key={`${m.pipeline}/${m.step}`} label={`${m.pipeline} · ${m.step} asks for the AI account "${m.provider}", which you don't have`}>
              <select value={models[`${m.pipeline}/${m.step}`] ?? "auto"} onChange={(e) => setModels({ ...models, [`${m.pipeline}/${m.step}`]: e.target.value })}>
                <option value="auto">Let Night Shift choose (auto)</option>
                {accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </select>
            </Field>
          ))}
          {plan.powers.length > 0 && (
            <fieldset className="card" style={{ margin: "10px 0" }} data-testid="import-powers">
              <legend>What the file's project asks to do on this computer</legend>
              <p className="small dim">Tick only what you understand and want. The rest is left out; you can add it later in the project's settings.</p>
              {plan.powers.map((x) => (
                <label key={x.key} className="row" style={{ gap: 6, alignItems: "flex-start" }}>
                  <input type="checkbox" checked={allow.includes(x.key)} onChange={() => setAllow((s) => (s.includes(x.key) ? s.filter((k) => k !== x.key) : [...s, x.key]))} data-testid={`import-power-${x.key}`} />
                  <span>
                    <span className="small dim">{POWER_KIND[x.kind]}: </span>
                    <span className="mono small" style={{ whiteSpace: "pre-wrap", wordBreak: "break-all" }}>{x.text}</span>
                    {x.warning && <span className="small bad"> {x.warning}</span>}
                  </span>
                </label>
              ))}
            </fieldset>
          )}
        </StepBody>
      );
    if (at === 5)
      return (
        <StepBody help={<p>Nothing has been saved yet. "Import, stopped" saves it all at once; you start the pipelines yourself.</p>}>
          <h3>Review</h3>
          {review && (
            <>
              <p>
                New project <b>{review.project.name}</b> (<span className="mono">{review.project.id}</span>) with {review.pipelines.length} pipeline{review.pipelines.length === 1 ? "" : "s"}, all stopped.
              </p>
              <ul className="small">
                {review.connectors.made.map((c) => (
                  <li key={c}>New connection: {c}</li>
                ))}
                {review.connectors.used.map((c) => (
                  <li key={c.fileId}>Your {c.id} is used for {c.fileId}</li>
                ))}
                {review.presets.map((p) => (
                  <li key={p}>New preset: {p}</li>
                ))}
                {review.missing.map((m) => (
                  <li key={m.at} className="dim">
                    Left empty: {needLabel(m, plan)}
                  </li>
                ))}
                {plan.powers.filter((x) => allow.includes(x.key)).map((x) => (
                  <li key={x.key}>
                    {POWER_KIND[x.kind]}, allowed: <span className="mono">{x.text}</span>
                  </li>
                ))}
                {review.refused.map((x) => (
                  <li key={x.key} className="dim">
                    {POWER_KIND[x.kind]}, left out: <span className="mono">{x.text}</span>
                  </li>
                ))}
              </ul>
              <ProgramsToApprove list={review.programs} />
              {review.pipelines.flatMap((p) => p.problems.map((m, i) => <p key={p.id + i} className={m.level === "error" ? "bad small" : "dim small"}>{p.id}{m.at ? ` · ${m.at}` : ""}: {m.message}{m.level === "error" ? " (it can't start until this is fixed)" : ""}</p>))}
            </>
          )}
        </StepBody>
      );
    if (at === 6 && done)
      return (
        <StepBody help={<p>Saved as you go, and never shown again. Skip any and set it later in Settings, or with ns secret set.</p>}>
          <h3>Secrets</h3>
          {done.secrets.map((s) => (
            <SecretField key={`${s.scope}:${s.id}:${s.name}`} s={s} saved={saved.includes(`${s.scope}:${s.id}:${s.name}`)} onSaved={() => setSaved((x) => [...x, `${s.scope}:${s.id}:${s.name}`])} />
          ))}
        </StepBody>
      );
    if (at === 7 && done) {
      const left = done.secrets.filter((s) => !saved.includes(`${s.scope}:${s.id}:${s.name}`));
      return (
        <StepBody>
          <h3 data-testid="project-import-done">
            Imported {done.project.name}, {done.pipelines.length} pipeline{done.pipelines.length === 1 ? "" : "s"}, stopped
          </h3>
          <ProgramsToApprove list={done.programs} />
          {left.length > 0 && (
            <>
              <p className="small">Still to set:</p>
              <ul className="small mono">
                {left.map((s) => (
                  <li key={`${s.scope}:${s.id}:${s.name}`}>ns secret set {s.scope} {s.id} {s.name}</li>
                ))}
              </ul>
            </>
          )}
          <div className="row">
            <button onClick={() => (scope.set(done.project.id), onClose())}>Show this project</button>
            {done.pipelines[0] && (
              <button className="primary" onClick={() => (nav.go("pipelines", { id: done.pipelines[0]!.id }), onClose())}>
                Open {done.pipelines[0].name}
              </button>
            )}
          </div>
        </StepBody>
      );
    }
    return null;
  };

  const next = () => {
    if (at === 0) return plan ? setAt(1) : void check().then((p) => p && setAt(1));
    if (at === 4) return void toReview();
    if (at === 5) return void importNow();
    setAt(at + 1);
  };
  const nextLabel = at === 5 ? "Import, stopped" : at === 6 ? (done?.secrets.every((s) => saved.includes(`${s.scope}:${s.id}:${s.name}`)) ? "Next" : "Skip for now") : "Next";
  const disabled = (at === 1 && !name.trim()) || (at === 3 && blocked.length > 0);

  return (
    <Modal title="Import a project" onClose={onClose} wide sticky>
      <div data-testid="project-import">
        <StepRail steps={STEPS} at={at} onGo={at < 6 ? setAt : undefined} />
        {body()}
        <Err error={act.error} />
        {at < 7 && <WizardNav onBack={at > 0 && at < 6 ? () => setAt(at - 1) : undefined} onNext={next} nextLabel={nextLabel} nextDisabled={disabled || (at === 0 && !zip && !yaml.trim())} busy={act.busy} busyLabel="Working…" />}
      </div>
    </Modal>
  );
}

/** One secret: typed, saved with secret.set (the connection or project exists by now). */
function SecretField({ s, saved, onSaved }: { s: { scope: string; id: string; name: string }; saved: boolean; onSaved(): void }) {
  const [value, setValue] = useState("");
  const act = useAction();
  return (
    <div className="row" style={{ gap: 6 }}>
      <span style={{ minWidth: 200 }}>
        <span className="mono">{s.name}</span> <span className="dim small">({s.scope} {s.id})</span>
      </span>
      {saved ? (
        <span className="badge ok">set</span>
      ) : (
        <>
          <input type="password" autoComplete="off" aria-label={`Value for ${s.name} of ${s.id}`} value={value} onChange={(e) => setValue(e.target.value)} />
          <button disabled={!value || act.busy} onClick={() => void act.attempt(() => call("secret.set", { ...s, value })).then((r) => r.ok && (setValue(""), onSaved()))}>
            Save
          </button>
        </>
      )}
      <Err error={act.error} />
    </div>
  );
}
