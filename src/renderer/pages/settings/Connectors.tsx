import { useEffect, useState } from "react";
import { ConfirmDialog, ConflictNote, Empty, Err, Field, FormProblems, Loading, SchemaForm, StatusText, Toggle, useFormProblems } from "../../components";
import { useDraft } from "../../draft";
import { leaving } from "../../unsaved";
import { watchesConnector } from "./slack-channels";
import { unwrap } from "../../../shared/form";
import { call, cls, copy, useAction, useCall } from "../../lib";
import { ConnectorIcon } from "./ConnectorIcon";
import { AdoWorkItemTypes, Secrets, ChannelOffers, Split, useModules, type ModuleType } from "./shared";
import { SlackWizard } from "./SlackWizard";
import { UsedByPipelines } from "./UsedByPipelines";
import { ConnectorWizard } from "./wizard/ConnectorWizard";
import { fieldLabel, stepCount } from "./wizard/steps";
import "./wizard/wizard.css";

/**
 * Connectors: the ones set up, a gallery of types to add, and a guided setup for every type that
 * ends with a real test. An existing connector shows its settings at a glance, with "Run setup
 * again" back into the guide and the full form (every setting, secrets, tools) under "All settings".
 */

export interface Connector {
  id: string;
  name: string;
  type: string;
  config: unknown;
  enabled: boolean;
}

/** What the tab shows in place of the list: the gallery of types, or one type's guided setup. */
type View = { kind: "gallery" } | { kind: "wizard"; type: string; existing?: Connector; slackMode?: "notices" | "full" };

export function ConnectorsTab({ initial, add }: { initial?: string; add?: string }) {
  const list = useCall<Connector[]>("connector.list", {}, ["config.changed", "app.ready"]);
  const mods = useModules();
  const [sel, setSel] = useState<string | null>(initial ?? null);
  const [view, setView] = useState<View | null>(null);
  // Opened to add a given type (e.g. to carry a notice): start its setup once the lists are in.
  const [adding, setAdding] = useState(add);
  useEffect(() => {
    const t = adding && (mods.data?.types ?? []).find((x) => x.kind === "connector" && x.name === adding);
    if (!t || !list.data) return;
    setAdding(undefined);
    setView({ kind: "wizard", type: t.name, ...(t.name === "slack" ? { slackMode: "notices" as const } : {}) });
  }, [adding, mods.data, list.data]);
  // A failed reload never takes the editor, and what was typed in it, off the screen.
  if (list.error && !list.data) return <Err error={list.error} />;
  if (!list.data) return <Loading />;
  const types = (mods.data?.types ?? []).filter((t) => t.kind === "connector");
  const taken = list.data.map((c) => c.id);
  const current = list.data.find((c) => c.id === sel) ?? null;
  // Closed part way: a connector the guide already made is shown, so it isn't made twice.
  const closed = (made?: string) => {
    setView(null);
    if (made) setSel(made);
    void list.reload();
  };

  if (view?.kind === "gallery") {
    return (
      <section className="card conn-gallery" data-testid="connector-gallery">
        <div className="conn-gallery-head">
          <nav className="wiz-crumbs small dim" aria-label="Where you are">
            <button className="link" onClick={() => setView(null)}>
              Connectors
            </button>
            <span aria-hidden="true"> › </span>
            <span>Add</span>
          </nav>
          <h2>Where should Night Shift connect?</h2>
          <p className="dim">Each one is a short guided setup that ends with a real check. It's saved as you go, so you can stop part way and finish later.</p>
        </div>
        <Err error={mods.error} />
        {!mods.data && !mods.error && <p className="dim">Loading…</p>}
        <div className="gallery">
          {types.map((t) => (
            <button key={t.name} className="tile" onClick={() => setView({ kind: "wizard", type: t.name })} data-testid={`gallery-${t.name}`}>
              <span className="tile-head">
                <span className="connector-badge">
                  <ConnectorIcon type={t.name} size={20} />
                </span>
                <b>{t.title}</b>
              </span>
              <span className="dim small">{t.description ?? t.name}</span>
              <span className="tile-foot small">
                {t.name !== "slack" && <span className="dim">{stepCount(t.name)} steps</span>}
                <span className="grow" />
                <span className="tile-go">Set up</span>
              </span>
            </button>
          ))}
        </div>
      </section>
    );
  }

  if (view?.kind === "wizard") {
    const type = types.find((t) => t.name === view.type);
    if (view.type === "slack") {
      const ex = view.existing;
      return (
        <SlackWizard
          existing={ex && { id: ex.id, name: ex.name, enabled: ex.enabled, config: (ex.config ?? {}) as Record<string, unknown> }}
          startMode={view.slackMode}
          taken={taken}
          onClose={closed}
          onDone={closed}
        />
      );
    }
    if (!type) return mods.error ? <Err error={mods.error} /> : <Loading />;
    return <ConnectorWizard key={`${view.type}:${view.existing?.id ?? "new"}`} type={type} existing={view.existing} taken={taken} onClose={closed} onDone={closed} />;
  }

  return (
    <Split
      list={
        <>
          <button className="primary" onClick={() => leaving(() => setView({ kind: "gallery" }))} data-testid="connector-add">
            Add connector…
          </button>
          <ul className="pick-list">
            {list.data.map((c) => (
              <li key={c.id}>
                <button className={cls("pick", "pick-icon", c.id === current?.id && "on", !c.enabled && "off")} onClick={() => c.id !== current?.id && leaving(() => setSel(c.id))} data-testid={`connector-${c.id}`}>
                  <span className="connector-badge">
                    <ConnectorIcon type={c.type} />
                  </span>
                  <span className="pick-text">
                    <b>{c.name}</b>
                    <span className="dim small">
                      {c.type}
                      {c.enabled ? "" : " · off"}
                    </span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </>
      }
    >
      {current ? (
        <ConnectorEditor
          key={current.id}
          c={current}
          type={types.find((t) => t.name === current.type)}
          onSaved={(id) => {
            setSel(id);
            void list.reload();
          }}
          onRemoved={() => {
            setSel(null);
            void list.reload();
          }}
          onWizard={(slackMode) => leaving(() => setView({ kind: "wizard", type: current.type, existing: current, slackMode }))}
        />
      ) : (
        <Empty>Choose a connector, or add one. A connector is a place work comes from or goes to: a tracker, a chat, a folder, a web service.</Empty>
      )}
    </Split>
  );
}

/** A setting's value in a few words, for the at-a-glance list. */
function brief(v: unknown): string {
  if (typeof v === "boolean") return v ? "on" : "off";
  if (typeof v === "string" || typeof v === "number") return String(v);
  if (Array.isArray(v)) return v.every((x) => typeof x === "string" || typeof x === "number") ? v.join(", ") || "none" : `${v.length} set`;
  if (v && typeof v === "object") return Object.keys(v).join(", ") || "none";
  return "";
}

function ConnectorEditor({
  c,
  type,
  onSaved,
  onRemoved,
  onWizard,
}: {
  c: Connector;
  type?: ModuleType;
  onSaved(id: string): void;
  onRemoved(): void;
  onWizard(mode?: "notices" | "full"): void;
}) {
  const edit = useDraft<Connector>(c, { key: `connector:${c.id}`, label: `the settings of ${c.name}` });
  const { value: v, set: setV, dirty } = edit;
  const problems = useFormProblems();
  const act = useAction();
  const save = async () => {
    const r = await act.attempt(() => call<Connector>("connector.put", { config: v }), "Saved.");
    if (!r.ok) return;
    edit.accept(v, r.value);
    onSaved(r.value.id);
  };
  const remove = async () => {
    const r = await act.attempt(() => call("connector.remove", { id: c.id }));
    if (r.ok) onRemoved();
  };
  const test = useAction();
  // What it starts on this PC, if anything. One that came from a file starts nothing until approved here.
  const program = useCall<{ line: string; hash: string; approved: boolean } | null>("connector.program", { id: c.id }, ["config.changed"]);
  const approve = useAction();
  const waits = !!program.data && !program.data.approved;
  const [tools, setTools] = useState<{ name: string; access: string; description?: string }[] | null>(null);
  const [confirm, setConfirm] = useState(false);
  // Bumped when a secret is saved, so the Slack channel list is read again with the new token.
  const [secretsSaved, setSecretsSaved] = useState(0);
  // Connectors that can carry notices (a `send` write tool) get a button that posts a real test message.
  const [canSend, setCanSend] = useState(false);
  useEffect(() => {
    if (!c.enabled || waits) return setCanSend(false);
    let live = true;
    call<{ name: string; access: string }[]>("connector.tools", { id: c.id })
      .then((ts) => live && setCanSend(ts.some((t) => t.name === "send" && t.access === "write")))
      .catch(() => live && setCanSend(false));
    return () => {
      live = false;
    };
  }, [c.id, c.enabled, waits]);
  const schema = type?.schema ? unwrap(type.schema) : null;
  const config = (c.config ?? {}) as Record<string, unknown>;
  const set = Object.keys(schema?.properties ?? {}).filter((k) => config[k] !== undefined && config[k] !== "" && brief(config[k]) !== "");
  return (
    <div className="stack">
      <section className="card" data-testid="connector-detail">
        <div className="row">
          <span className="connector-badge">
            <ConnectorIcon type={c.type} size={20} />
          </span>
          <h2 style={{ margin: 0 }}>{c.name}</h2>
          <span className="badge">{c.type}</span>
          {!c.enabled && <span className="badge amber">off</span>}
          <span className="grow" />
          {type && c.type !== "slack" && (
            <button onClick={() => onWizard()} data-testid="connector-rerun">
              Run setup again
            </button>
          )}
          <button className="danger" onClick={() => setConfirm(true)}>
            Remove…
          </button>
        </div>
        {type?.description && <p className="dim">{type.description}</p>}
        {!type && <p className="warn-box">The "{c.type}" connector type isn't installed (a folder module that isn't trusted yet?).</p>}
        {set.length > 0 && (
          <dl className="conn-summary" data-testid="connector-summary">
            {set.map((k) => (
              <div key={k} style={{ display: "contents" }}>
                <dt>{fieldLabel(schema, k)}</dt>
                <dd className="mono small">{brief(config[k])}</dd>
              </div>
            ))}
          </dl>
        )}
        <div className="row" style={{ marginTop: 12 }}>
          <button
            disabled={test.busy}
            onClick={() => void test.run(() => call<{ ok: boolean; detail?: string }>("connector.test", { id: c.id }), (r) => (r.ok ? `Works. ${r.detail ?? ""}` : `Not working: ${r.detail ?? ""}`))}
            data-testid="connector-test"
          >
            {test.busy ? "Testing…" : "Test"}
          </button>
          {canSend && (c.type !== "slack" || !!config.notifyChannel) && (
            <button
              disabled={test.busy}
              title="Posts a short test message through this connector, so you can see it arrive."
              onClick={() => void test.run(() => call("connector.test-message", { connector: c.id }), "Works. Sent a test message: check that it arrived.")}
            >
              Send a test message
            </button>
          )}
          <StatusText text={test.done} stay className={test.done?.startsWith("Works") ? "ok-text" : "bad"} testId="connector-test-result" />
        </div>
        <Err error={test.error} />
      </section>

      <section className="card">
        <UsedByPipelines connector={c.id} />
      </section>

      {program.data && !program.data.approved && (
        <section className="card" data-testid="connector-approve">
          <h3>Approve what this starts</h3>
          <p>This connection came from a file and starts a program on your PC, with full access to it as you. Nothing has started yet. Approve it only if you know what it does.</p>
          <pre className="mono small" style={{ whiteSpace: "pre-wrap", wordBreak: "break-all" }}>{program.data.line}</pre>
          <div className="row">
            <button className="primary" disabled={approve.busy} onClick={() => void approve.run(() => call("connector.approve-program", { id: c.id, hash: program.data!.hash })).then(() => program.reload())} data-testid="connector-approve-button">
              Approve this program
            </button>
          </div>
          <Err error={approve.error} />
        </section>
      )}

      {c.type === "slack" && <SlackSetup id={c.id} onWizard={onWizard} />}

      <details className="card advanced" data-testid="connector-all-settings">
        <summary>All settings</summary>
        <p className="dim small">Every setting this connector has, its secrets and the tools it offers.</p>
        <div className="row">
          <Field label="Id">
            <input value={v.id} disabled />
          </Field>
          <Field label="Name">
            <input value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} />
          </Field>
          <Toggle on={v.enabled} onChange={(on) => setV({ ...v, enabled: on })} label="Enabled" />
          <span className="grow" />
          <button className="primary" disabled={!dirty || edit.conflict || problems.list.length > 0 || act.busy} title={problems.list[0]} onClick={() => void save()}>
            Save
          </button>
        </div>
        <Err error={confirm ? null : act.error} />
        <ConflictNote what={c.name} draft={edit} />
        <StatusText text={dirty ? null : act.done} />
        <ChannelOffers connector={c.id} type={c.type === "slack" ? c.type : undefined} reload={secretsSaved}>
          <AdoWorkItemTypes connector={c.id} type={c.type} saved reload={secretsSaved}>
            <FormProblems.Provider value={problems.report}>
              <SchemaForm schema={type?.schema} value={v.config} onChange={(config) => setV((x) => ({ ...x, config }))} />
            </FormProblems.Provider>
          </AdoWorkItemTypes>
        </ChannelOffers>

        {type && <Secrets scope="connector" id={c.id} names={type.secrets} help={type.secretHelp} when={type.secretWhen} config={v.config} schema={type.schema} onSaved={() => setSecretsSaved((n) => n + 1)} />}
        <div className="row" style={{ marginTop: 12 }}>
          <button onClick={() => void test.attempt(() => call<typeof tools>("connector.tools", { id: c.id })).then((r) => r.ok && setTools(r.value))}>Show tools</button>
        </div>
        {tools && (
          <table className="list">
            <thead>
              <tr>
                <th>Tool</th>
                <th>Access</th>
                <th>What it does</th>
              </tr>
            </thead>
            <tbody>
              {tools.map((t) => (
                <tr key={t.name}>
                  <td className="mono">{t.name}</td>
                  <td>
                    <span className={cls("badge", t.access === "write" && "amber")}>{t.access}</span>
                  </td>
                  <td className="small">{t.description}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </details>

      {confirm && (
        <ConfirmDialog title={`Remove ${c.name}?`} confirm="Remove" keep="Keep it" busy={act.busy} error={act.error} onConfirm={() => void remove()} onClose={() => setConfirm(false)}>
          <p>Pipelines that use it will stop working until you choose another connector. Its secrets stay saved until you delete them.</p>
        </ConfirmDialog>
      )}
    </div>
  );
}

/**
 * Setting up the Slack app: the step-by-step guide (SlackWizard), or by hand with the manifest.
 * Posting notices needs only a bot token; watching channels also wants the app token for live
 * updates. A connector a pipeline already watches starts on the full steps.
 */
function SlackSetup({ id, onWizard }: { id: string; onWizard(mode: "notices" | "full"): void }) {
  const pipelines = useCall<{ triggers?: { connector?: string }[] }[]>("pipeline.list", {}, ["config.changed"]);
  const watched = watchesConnector(pipelines.data ?? [], id);
  const [picked, setMode] = useState<"notices" | "full" | null>(null);
  const mode = picked ?? (watched ? "full" : "notices");
  const [name, setName] = useState("Night Shift");
  const [search, setSearch] = useState(false);
  const m = useCall<unknown>("slack.manifest", { name, search, mode }, [], 0, { keep: true });
  const [copied, setCopied] = useState(false);
  const text = m.data ? JSON.stringify(m.data, null, 2) : "";
  return (
    <section className="card">
      <div className="row">
        <div className="grow">
          <h2 style={{ margin: 0 }}>Set up Slack</h2>
          <p className="dim small" style={{ margin: "4px 0 0" }}>
            A step-by-step guide: it opens Slack with the app already filled in, shows where to click, checks the connection, and lets you pick a channel by name.
          </p>
        </div>
        <button className="primary" onClick={() => onWizard(watched ? "full" : "notices")} data-testid="connector-rerun">
          Run setup again
        </button>
      </div>
      <details className="advanced">
        <summary>Set it up by hand</summary>
        <div className="row" role="radiogroup" aria-label="What this connector does">
          <label>
            <input type="radio" name={`slack-mode-${id}`} checked={mode === "notices"} onChange={() => setMode("notices")} /> Post notices only
          </label>
          <label>
            <input type="radio" name={`slack-mode-${id}`} checked={mode === "full"} onChange={() => setMode("full")} /> Watch channels and reply
          </label>
        </div>
        <p className="dim small">
          {mode === "notices"
            ? "Night Shift posts to a channel. You need one token; no live connection to set up."
            : "Night Shift also reads channels, threads and DMs to start work, and replies in threads."}{" "}
          You can switch later: paste the other manifest into your app's App Manifest page and reinstall it.
        </p>
        <ol className="small">
          <li>
            Open <span className="mono">api.slack.com/apps</span>, choose <b>Create New App → From a manifest</b>, pick your workspace, and paste the manifest below.
          </li>
          <li>Install the app to the workspace, then copy its Bot User OAuth Token (xoxb-…) into the botToken secret (under All settings) and save it.</li>
          {mode === "notices" ? (
            <>
              <li>Add the app to each channel it should post in (in Slack, send /invite @{name || "the app"} in the channel). Leave appToken and userToken empty.</li>
              <li>Choose the channel on each notice, where a pipeline step sends it.</li>
            </>
          ) : (
            <>
              <li>For live updates, under Basic Information → App-Level Tokens make a token with connections:write and paste it (xapp-…) into appToken. Without it, Night Shift still checks the watched channels on each poll.</li>
              {search && <li>For message search, paste the User OAuth Token (xoxp-…) into userToken.</li>}
              <li>Invite the app to each channel it should read (in Slack: /invite @{name || "the app"}), pick those channels in the pipeline's Watch step, then press Test.</li>
            </>
          )}
        </ol>
        <div className="row">
          <Field label="App name">
            <input value={name} onChange={(e) => setName(e.target.value)} />
          </Field>
          {mode === "full" && <Toggle on={search} onChange={setSearch} label="Include message search" />}
          <span className="grow" />
          <button disabled={!text} onClick={() => void copy(text).then((ok) => setCopied(ok))}>
            {copied ? "Copied" : "Copy manifest"}
          </button>
        </div>
        <Err error={m.error} />
        <pre className="raw" data-testid="slack-manifest">
          {text}
        </pre>
      </details>
    </section>
  );
}
