import { useEffect, useState, type ReactNode } from "react";
import { Err, Field } from "../../../components";
import { call, cls, money, tokens, useAction, useCall } from "../../../lib";

/**
 * The Script wizard's first step: point at a script you have, or describe one and have the AI write
 * it. Writing is one AI call each time you press Generate (or ask for a change), and the model and
 * cost recorded for that call are shown with the result. The script is saved only when you say so,
 * and runs only when you press Try it (or Test on the last step).
 */

interface Language {
  id: string;
  title: string;
  ext: string;
  available: boolean;
  note: string;
}
interface ScriptEnv {
  name: string;
  secret?: "token" | "password";
  about: string;
}
interface AiCall {
  providerName: string;
  model: string | null;
  inputTokens: number;
  outputTokens: number;
  costUsd: number | null;
  costSource: string;
  durationMs: number | null;
}
interface Generated {
  language: string;
  script: string;
  explanation: string;
  env: ScriptEnv[];
  changed: boolean;
  call: AiCall | null;
}
interface Saved {
  path: string;
  language: string;
  command: string;
  args: string[];
  env: Record<string, string>;
  programFound: boolean;
}
type OnDisk = { exists: false } | { exists: true; path: string; language: string; text: string; modifiedAt: number };
interface Editor {
  command: string;
  isDefault: boolean;
  default: string;
  found: string | null;
  fallback: string;
}
export interface TryResult {
  ok: boolean;
  count?: number;
  items?: { ref: string; title: string; body?: string; url?: string }[];
  error?: string;
  ms: number;
  ran: { command: string; args: string[] };
}

export interface ScriptCtx {
  /** The connector's id (reserved before it's saved; the script file is named after it). */
  id: string;
  /** Whether the connector exists in Night Shift yet. */
  saved: boolean;
  /** True when setup is being run again for a connector that already existed. */
  existing: boolean;
  config: Record<string, unknown>;
  /** Saves the connector with these settings (making it the first time). */
  persist(config: Record<string, unknown>): Promise<void>;
  /** The step's own fields (Program, Arguments, Run in folder), for "I have a script". */
  fields: ReactNode;
}

/** The recorded cost of one AI call, said honestly: unknown and not-billed are not $0. */
export function costText(c: AiCall): string {
  const cost =
    c.costUsd === null || c.costSource === "unknown"
      ? "cost unknown (no price is set for this model)"
      : c.costSource === "api-equivalent"
        ? `${money(c.costUsd)} at API prices (covered by a subscription, not billed)`
        : money(c.costUsd);
  return `${c.providerName} · ${c.model ?? "the provider's default model"} · ${tokens(c.inputTokens)} tokens in, ${tokens(c.outputTokens)} out · ${cost}`;
}

export function ScriptSource({ ctx }: { ctx: ScriptCtx }) {
  const disk = useCall<OnDisk>("script.read", { id: ctx.id }, []);
  const [picked, setPicked] = useState<"have" | "write" | null>(null);
  // Running setup again: a connector whose script Night Shift saved opens on the writer, any other on its settings.
  const mode = picked ?? (disk.data?.exists ? "write" : ctx.existing ? "have" : null);
  return (
    <>
      <div className="wiz-choices" role="group" aria-label="Where the script comes from">
        <button className={cls("wiz-choice", mode === "have" && "on")} aria-pressed={mode === "have"} onClick={() => setPicked("have")} data-testid="script-have">
          <b>I have a script</b>
          <span className="dim small">Point Night Shift at a program or script that already prints work items.</span>
        </button>
        <button className={cls("wiz-choice", mode === "write" && "on")} aria-pressed={mode === "write"} onClick={() => setPicked("write")} data-testid="script-write">
          <b>Write one for me</b>
          <span className="dim small">Describe what to watch for and the AI writes the script. You read it before anything runs.</span>
        </button>
      </div>
      {mode === "have" && ctx.fields}
      {mode === "write" && <ScriptWriter ctx={ctx} disk={disk.data} reloadDisk={disk.reload} />}
    </>
  );
}

function ScriptWriter({ ctx, disk, reloadDisk }: { ctx: ScriptCtx; disk: OnDisk | null; reloadDisk(): Promise<void> }) {
  const langs = useCall<Language[]>("script.languages", {}, []);
  const editor = useCall<Editor>("script.editor.get", {}, []);
  const [prompt, setPrompt] = useState("");
  const [language, setLanguage] = useState("node");
  // The script shown: the AI's latest answer, or the file on disk.
  const [text, setText] = useState<string | null>(null);
  const [gen, setGen] = useState<Generated | null>(null);
  // The file on disk holds exactly the script shown.
  const [onDisk, setOnDisk] = useState<string | null>(null);
  const [savedPath, setSavedPath] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [tried, setTried] = useState<TryResult | null>(null);
  const [opened, setOpened] = useState<string | null>(null);
  const [changing, setChanging] = useState(false);
  const [editorDraft, setEditorDraft] = useState("");
  const ai = useAction();
  const act = useAction();

  // A script saved earlier shows as it is on disk.
  useEffect(() => {
    if (!disk?.exists || text !== null) return;
    setText(disk.text);
    setOnDisk(disk.text);
    setSavedPath(disk.path);
    setLanguage(disk.language);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [disk]);

  const lang = langs.data?.find((l) => l.id === language);
  const isSaved = text !== null && onDisk === text;

  async function generate(change: boolean) {
    const r = await ai.run(() =>
      call<Generated>("script.generate", {
        prompt: prompt.trim() || "Keep doing what the script does now.",
        language,
        ...(change ? { id: ctx.id, previous: text ?? undefined, feedback: feedback.trim() } : {}),
      }),
    );
    if (!r) return;
    setGen(r);
    setText(r.script);
    setTried(null);
    setOpened(null);
    if (change) (setAsking(false), setFeedback(""));
  }

  async function save() {
    if (text === null) return;
    await act.run(async () => {
      const s = await call<Saved>("script.save", { id: ctx.id, language, text });
      // The connector runs the saved file; the settings the script reads are added for the next step.
      const env = { ...((ctx.config.env as Record<string, string>) ?? {}), ...s.env };
      const secretEnv = { ...((ctx.config.secretEnv as Record<string, string>) ?? {}) };
      for (const e of gen?.env ?? []) {
        if (e.secret) secretEnv[e.name] = e.secret;
        else if (!(e.name in env) && !(e.name in secretEnv)) env[e.name] = "";
      }
      await ctx.persist({ ...ctx.config, command: s.command, args: s.args, env, secretEnv });
      setOnDisk(text.endsWith("\n") ? text : `${text}\n`);
      setText(text.endsWith("\n") ? text : `${text}\n`);
      setSavedPath(s.path);
      setTried(null);
      if (!s.programFound) throw new Error(`Saved, but ${lang?.title ?? language} wasn't found on this computer. Install it before trying the script.`);
    });
  }

  async function reload() {
    await act.run(async () => {
      const d = await call<OnDisk>("script.read", { id: ctx.id });
      if (!d.exists) throw new Error("There's no saved script yet.");
      setText(d.text);
      setOnDisk(d.text);
      setSavedPath(d.path);
      setLanguage(d.language);
      setGen(null);
      setTried(null);
      void reloadDisk();
    });
  }

  const tryIt = () => act.run(async () => setTried(await call<TryResult>("script.try", { id: ctx.id })));
  const open = () =>
    act.run(async () => {
      const r = await call<{ with: string; fellBack: boolean; why?: string }>("script.open", { id: ctx.id });
      setOpened(r.fellBack ? `Opened in ${r.with} instead: ${r.why}.` : `Opened in ${r.with}. Save your changes there, then press Reload from disk.`);
    });
  const setEditor = (command: string) =>
    act.run(async () => {
      editor.setData(await call<Editor>("script.editor.set", { command }));
      setChanging(false);
      setEditorDraft("");
    });

  const busy = ai.busy || act.busy;
  const needs = gen?.env ?? [];
  return (
    <div className="script-gen" data-testid="script-writer">
      <Field label="What should the script watch for?" help="Say where the work comes from and what counts as one piece of work, e.g. “new rows in D:\Orders\today.csv where status is ‘review’; one work item per order number”. Don't type passwords or keys here.">
        <textarea rows={4} value={prompt} onChange={(e) => setPrompt(e.target.value)} data-testid="script-prompt" />
      </Field>
      <div className="row">
        <Field label="Language" help={lang?.note}>
          <select
            value={language}
            onChange={(e) => {
              // A script is in one language: choosing another starts over (a saved file stays on disk).
              setLanguage(e.target.value);
              setGen(null);
              setText(null);
              setOnDisk(null);
              setTried(null);
            }}
            disabled={busy}
            data-testid="script-language"
          >
            {(langs.data ?? [{ id: "node", title: "Node.js", ext: "mjs", available: true, note: "" }]).map((l) => (
              <option key={l.id} value={l.id}>
                {l.title}
                {l.id === "node" ? " (built in)" : l.available ? " (found on this computer)" : " (not found: must be installed)"}
              </option>
            ))}
          </select>
        </Field>
        <span className="grow" />
        <button className="primary" disabled={busy || !prompt.trim()} onClick={() => void generate(false)} data-testid="script-generate">
          {ai.busy && !asking ? "Writing…" : text === null ? "Generate" : "Generate again"}
        </button>
      </div>
      <p className="dim small" style={{ margin: 0 }}>
        Generate asks your AI provider once and shows what that call cost. It only writes the script: nothing is saved or run until you say so.
      </p>
      <Err error={langs.error} />
      <Err error={ai.error} />

      {text !== null && (
        <>
          {gen && <p data-testid="script-explanation">{gen.explanation}</p>}
          {gen?.call && (
            <p className="script-cost mono" data-testid="script-cost">
              {gen.changed ? "The change" : "This script"} was written by {costText(gen.call)}
            </p>
          )}
          {gen && !gen.call && <p className="script-cost">The call's cost wasn't recorded.</p>}
          <pre className="script-preview mono" tabIndex={0} aria-label="The script (read-only)" data-testid="script-preview">
            {text}
          </pre>
          {needs.length > 0 && (
            <div>
              <b className="small">It reads these settings (you fill them in on the next step):</b>
              <ul className="script-env small">
                {needs.map((e) => (
                  <li key={e.name}>
                    <span className="mono">{e.name}</span>
                    {e.secret ? ` (secret, from the ${e.secret} secret)` : ""}
                    {e.about ? `: ${e.about}` : ""}
                  </li>
                ))}
              </ul>
            </div>
          )}
          <p className="small" data-testid="script-state" style={{ margin: 0 }}>
            {isSaved && savedPath ? (
              <>
                Saved as <span className="mono">{savedPath}</span>. The file on disk is what runs.
              </>
            ) : (
              <span className="wiz-warn">Not saved yet. Save and set up to use this version{savedPath ? "; until then the connector runs the file already on disk" : ""}.</span>
            )}
          </p>
          <div className="row" style={{ flexWrap: "wrap" }}>
            <button className={cls(!isSaved && "primary")} disabled={busy || isSaved} onClick={() => void save()} data-testid="script-save">
              Save and set up
            </button>
            <button disabled={busy || !isSaved || !ctx.saved} onClick={() => void tryIt()} title="Runs the saved script once and shows what it printed. Nothing is queued." data-testid="script-try">
              {act.busy ? "Working…" : "Try it"}
            </button>
            <button disabled={busy} aria-expanded={asking} onClick={() => setAsking(!asking)} data-testid="script-change">
              Ask for a change
            </button>
            <button disabled={busy || !savedPath} onClick={() => void open()} data-testid="script-open">
              Open in editor
            </button>
            <button disabled={busy || !savedPath} onClick={() => void reload()} title="Shows the file as it is on disk now, with any edits you made in your editor." data-testid="script-reload">
              Reload from disk
            </button>
          </div>
          <p className="dim small" style={{ margin: 0 }}>
            Night Shift never runs this script on its own here: it runs only when you press Try it, or Test on the last step. After setup it runs when a pipeline you start watches this connector.
          </p>
          <p className="dim small" style={{ margin: 0 }} data-testid="script-editor">
            Open in editor uses <span className="mono">{editor.data?.command ?? "code"}</span>
            {editor.data ? (editor.data.found ? "" : ` (not found on this computer, so ${editor.data.fallback} opens instead)`) : ""}.{" "}
            <button className="link" onClick={() => (setChanging(!changing), setEditorDraft(editor.data?.isDefault ? "" : (editor.data?.command ?? "")))} data-testid="script-editor-change">
              Change…
            </button>
          </p>
          {changing && (
            <div className="row">
              <Field label="Editor program" help="A program's name (code, cursor, notepad) or its full path. It is started with the script's path as its only argument.">
                <input className="mono" value={editorDraft} placeholder={editor.data?.default ?? "code"} onChange={(e) => setEditorDraft(e.target.value)} data-testid="script-editor-input" />
              </Field>
              <button disabled={busy} onClick={() => void setEditor(editorDraft)} data-testid="script-editor-save">
                Use this editor
              </button>
              <button className="ghost" disabled={busy} onClick={() => void setEditor("")}>
                Use VS Code (the default)
              </button>
            </div>
          )}
          {asking && (
            <div>
              <Field label="What should change?" help="This asks the AI once more, with the script shown above, and shows that call's cost too.">
                <textarea rows={3} value={feedback} onChange={(e) => setFeedback(e.target.value)} data-testid="script-feedback" />
              </Field>
              <div className="row" style={{ marginTop: 8 }}>
                <span className="grow" />
                <button className="primary" disabled={busy || !feedback.trim()} onClick={() => void generate(true)} data-testid="script-change-generate">
                  {ai.busy ? "Writing…" : "Generate the change"}
                </button>
              </div>
            </div>
          )}
          <p role="status" className="ok-text small">
            {opened}
          </p>
          <Err error={act.error} />
          {tried && <TryOutcome r={tried} />}
        </>
      )}
    </div>
  );
}

/** What one run of the script printed, or why it failed. */
export function TryOutcome({ r }: { r: TryResult }) {
  const ran = [r.ran.command, ...r.ran.args].join(" ");
  return (
    <div className="wiz-result" data-ok={String(r.ok)} data-testid="wizard-test-result" role="status">
      {r.ok ? (
        <>
          <b>
            It ran and printed {r.count} work item{r.count === 1 ? "" : "s"}
          </b>{" "}
          in {(r.ms / 1000).toFixed(1)} s. Nothing was queued.
          {r.count === 0 && <div className="small">Printing nothing is valid: it means there's no work right now.</div>}
        </>
      ) : (
        <>
          <b>It didn't work:</b> <span className="mono">{r.error}</span>
        </>
      )}
      <div className="small mono dim">{ran}</div>
      {r.ok && !!r.items?.length && (
        <table className="script-items">
          <thead>
            <tr>
              <th>ref</th>
              <th>title</th>
              <th>body</th>
            </tr>
          </thead>
          <tbody>
            {r.items.map((i) => (
              <tr key={i.ref}>
                <td className="mono">{i.ref}</td>
                <td>{i.title}</td>
                <td className="dim">{i.body}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {r.ok && (r.count ?? 0) > (r.items?.length ?? 0) && <div className="small dim">Showing the first {r.items?.length}.</div>}
    </div>
  );
}

/** The Script wizard's Test step: one run, only when asked. */
export function ScriptTest({ id, note }: { id: string; note: string }) {
  const [r, setR] = useState<TryResult | null>(null);
  const act = useAction();
  return (
    <>
      <p>{note}</p>
      <div className="row">
        <button className="primary" disabled={act.busy} onClick={() => void act.run(async () => setR(await call<TryResult>("script.try", { id })))} data-testid="wizard-test-run">
          {act.busy ? "Running…" : r ? "Run it again" : "Run it once"}
        </button>
        <span className="dim small">The script isn't run until you press this.</span>
      </div>
      <Err error={act.error} />
      {r && <TryOutcome r={r} />}
    </>
  );
}
