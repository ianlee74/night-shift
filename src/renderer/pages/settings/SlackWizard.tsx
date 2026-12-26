import { useEffect, useState } from "react";
import { Err, Field, StatusText } from "../../components";
import { call, cls, copy, useNav } from "../../lib";
import { explainSlackError, tokenProblem } from "../../../shared/slack-setup";
import type { SlackChannel } from "./shared";
import { WizardCancel, WizardShell } from "./wizard/Frame";

/**
 * Setting up Slack, one step at a time, for someone who has never made a Slack app: what Night
 * Shift should do there, a button that opens Slack with the app already filled in, where to click
 * to install it and which code to copy, a check that the code works, and a channel picked by name
 * with a test message. Makes the connector itself (or finishes setting up one that exists).
 * It sits in the same frame as every other connector's guided setup.
 */

type Mode = "notices" | "full";
type Step = "choose" | "create" | "connect" | "live" | "channels" | "done";

const STEPS: Record<Mode, { id: Step; label: string }[]> = {
  notices: [
    { id: "choose", label: "What it's for" },
    { id: "create", label: "Make the app" },
    { id: "connect", label: "Connect" },
    { id: "channels", label: "Channels" },
    { id: "done", label: "Done" },
  ],
  full: [
    { id: "choose", label: "What it's for" },
    { id: "create", label: "Make the app" },
    { id: "connect", label: "Connect" },
    { id: "live", label: "Live updates" },
    { id: "channels", label: "Channels" },
    { id: "done", label: "Done" },
  ],
};

export interface WizardConnector {
  id: string;
  name: string;
  enabled?: boolean;
  config: Record<string, unknown>;
}

const who = (detail: string) => {
  const m = /signed in as (.+?) in (.+?)(?:;|,|$)/.exec(detail);
  return m ? { bot: m[1]!, team: m[2]! } : null;
};

export function SlackWizard({ existing, taken, startMode = "notices", onClose, onDone }: { existing?: WizardConnector; taken: string[]; startMode?: Mode; onClose(made?: string): void; onDone(id: string): void }) {
  const nav = useNav();
  const [mode, setMode] = useState<Mode>(startMode);
  const [step, setStep] = useState<Step>("choose");
  const [appName, setAppName] = useState("Night Shift");
  const [id, setId] = useState<string | null>(existing?.id ?? null);
  const [config, setConfig] = useState<Record<string, unknown>>(existing?.config ?? {});
  const [team, setTeam] = useState<string | null>(null);
  const steps = STEPS[mode];
  const at = steps.findIndex((s) => s.id === step);
  const go = (s: Step) => setStep(s);
  const next = () => setStep(steps[Math.min(at + 1, steps.length - 1)]!.id);
  const back = () => setStep(steps[Math.max(at - 1, 0)]!.id);

  /** Makes the connector the first time it's needed, then saves its settings. */
  async function save(patch: Record<string, unknown>) {
    const cid = id ?? freeSlackId(taken);
    const cfg = { ...config, ...patch };
    const name = existing?.name ?? (team ? `Slack (${team})` : "Slack");
    await call("connector.put", {
      // Running the guide again never switches a connection back on that you turned off.
      config: { id: cid, name, type: "slack", config: cfg, enabled: existing?.enabled ?? true },
    });
    setId(cid);
    setConfig(cfg);
    return cid;
  }

  return (
    <WizardShell title="Set up Slack" type="slack" onClose={() => onClose(id ?? undefined)}>
      <>
        <ol className="wizard-progress" aria-label="Steps" data-testid="wizard-steps">
          {steps.map((s, i) => (
            <li key={s.id} className={cls(i === at && "on", i < at && "done")} aria-current={i === at ? "step" : undefined}>
              {i < at ? "✓ " : `${i + 1}. `}
              {s.label}
            </li>
          ))}
        </ol>

        {step === "choose" && (
          <>
            <h3>What should Night Shift do in Slack?</h3>
            <div className="gallery">
              <button className={cls("tile", mode === "notices" && "on")} aria-pressed={mode === "notices"} onClick={() => setMode("notices")}>
                <b>Post updates to a channel</b>
                <span className="dim small">Night Shift tells a channel when work is done or something needs a person. Quickest to set up.</span>
              </button>
              <button className={cls("tile", mode === "full" && "on")} aria-pressed={mode === "full"} onClick={() => setMode("full")}>
                <b>Take requests from Slack</b>
                <span className="dim small">People ask in a channel or mention the bot; Night Shift works on it and replies in the thread. It can post updates too.</span>
              </button>
            </div>
            <div style={{ marginTop: 14 }}>
              <Field label="What should the bot be called in Slack?" help="People will see this name on its messages.">
                <input value={appName} onChange={(e) => setAppName(e.target.value)} maxLength={35} />
              </Field>
            </div>
            <Nav onNext={next} nextDisabled={!appName.trim()} />
          </>
        )}

        {step === "create" && <CreateStep mode={mode} appName={appName.trim() || "Night Shift"} onBack={back} onNext={next} />}

        {step === "connect" && (
          <ConnectStep
            existingId={id}
            onBack={back}
            onConnected={(teamName) => {
              if (teamName) setTeam(teamName);
              next();
            }}
            // A new one that only posts needs no live connection. One set up before keeps what it has.
            ensure={async () => save(mode === "notices" && config.socketMode === undefined ? { socketMode: false } : {})}
          />
        )}

        {step === "live" && id && <LiveStep id={id} onBack={back} onNext={next} onSkip={async () => (await save({ socketMode: false }), next())} turnOn={() => save({ socketMode: true })} />}

        {step === "channels" && id && (
          <ChannelsStep id={id} mode={mode} appName={appName.trim() || "Night Shift"} onBack={back} onNext={next} />
        )}

        {step === "done" && id && (
          <>
            <h3>Slack is set up ✓</h3>
            {mode === "notices" ? (
              <p>
                The last step is to choose which updates go where. Each notice picks its own channel, so one Slack connection can post to as many channels as you like: wherever a
                pipeline step sends a notice, choose this Slack connection and pick a channel.
              </p>
            ) : (
              <p>
                Night Shift can now read the channels its app was invited to and reply in threads. The last step is to tell it what to do with those messages: on the Pipelines page, make a pipeline
                and, in its Watch step, choose this Slack connection and the channels to watch.
              </p>
            )}
            <div className="wizard-nav">
              <WizardCancel />
              <span className="grow" />
              {mode === "full" && <button onClick={() => (onDone(id), nav.go("pipelines"))}>Go to Pipelines</button>}
              <button className="primary" onClick={() => onDone(id)}>
                Finish
              </button>
            </div>
          </>
        )}
      </>
    </WizardShell>
  );
}

function freeSlackId(taken: string[]) {
  if (!taken.includes("slack")) return "slack";
  for (let i = 2; ; i++) if (!taken.includes(`slack-${i}`)) return `slack-${i}`;
}

function Nav({ onBack, onNext, nextLabel = "Next", nextDisabled, busy }: { onBack?(): void; onNext(): void; nextLabel?: string; nextDisabled?: boolean; busy?: boolean }) {
  return (
    <div className="wizard-nav">
      {onBack && (
        <button className="ghost" onClick={onBack}>
          ← Back
        </button>
      )}
      <WizardCancel />
      <span className="grow" />
      <button className="primary" disabled={nextDisabled || busy} onClick={onNext}>
        {busy ? "Checking…" : nextLabel}
      </button>
    </div>
  );
}

function CreateStep({ mode, appName, onBack, onNext }: { mode: Mode; appName: string; onBack(): void; onNext(): void }) {
  const [manifest, setManifest] = useState<string>("");
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    call<unknown>("slack.manifest", { name: appName, mode })
      .then((m) => setManifest(JSON.stringify(m)))
      .catch((e) => setError((e as Error).message));
  }, [appName, mode]);
  const url = manifest ? `https://api.slack.com/apps?new_app=1&manifest_json=${encodeURIComponent(manifest)}` : "";
  return (
    <>
      <h3>Make the {appName} app in Slack</h3>
      <p>Night Shift talks to Slack through a small app that lives in your workspace. Everything it needs is filled in for you.</p>
      <ol className="howto">
        <li>
          <button className="primary" disabled={!url} onClick={() => window.open(url, "_blank")}>
            Open Slack in my browser
          </button>{" "}
          <span className="dim small">Sign in to Slack if it asks.</span>
        </li>
        <li>
          Choose your workspace and click <b>Next</b>. The app's settings are already filled in, so there's nothing to type.
        </li>
        <li>
          Slack shows a summary of what the app can do. Click <b>Create</b>.
        </li>
        <li>Keep that Slack page open: the next step happens there.</li>
      </ol>
      <Err error={error} />
      <details className="advanced">
        <summary>Slack's page is empty, or asks me to paste something</summary>
        <p className="small">
          Choose <b>From a manifest</b> if Slack asks how to make the app, pick your workspace, open the <b>JSON</b> tab, delete what's there, and paste the settings copied with this button:
        </p>
        <button disabled={!manifest} onClick={() => void copy(JSON.stringify(JSON.parse(manifest || "{}"), null, 2)).then(setCopied)}>
          {copied ? "Copied" : "Copy the app settings"}
        </button>
      </details>
      <p className="dim small">Some workspaces only let admins add apps. If Slack says the app needs approval, send the request, and come back once it's approved.</p>
      <Nav onBack={onBack} onNext={onNext} nextLabel="I've made the app →" />
    </>
  );
}

function ConnectStep({ existingId, ensure, onBack, onConnected }: { existingId: string | null; ensure(): Promise<string>; onBack(): void; onConnected(team: string): void }) {
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  // Already connected (running the guide again): no need to paste the token again.
  const [already, setAlready] = useState<{ bot: string; team: string } | null>(null);
  useEffect(() => {
    if (!existingId) return;
    let live = true;
    call<{ ok: boolean; detail?: string }>("connector.test", { id: existingId })
      .then((r) => live && r.ok && setAlready(who(r.detail ?? "")))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [existingId]);
  const problem = tokenProblem("bot", token);
  async function connect() {
    setBusy(true);
    setError(null);
    try {
      const id = await ensure();
      await call("secret.set", {
        scope: "connector",
        id,
        name: "botToken",
        value: token.trim(),
      });
      const r = await call<{ ok: boolean; detail?: string }>("connector.test", {
        id,
      });
      if (!r.ok) throw new Error(explainSlackError(r.detail ?? ""));
      const w = who(r.detail ?? "");
      setOk(w ? `Connected to ${w.team} as ${w.bot}.` : "Connected.");
      setToken("");
      onConnected(w?.team ?? "");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <h3>Install the app and copy its token</h3>
      {already && !ok && (
        <p role="status" className="ok-text">
          Already connected to {already.team} as {already.bot}. Click Next to keep it, or paste a new token below to change it.
        </p>
      )}
      <ol className="howto">
        <li>
          On your new app's page in Slack, click <b>Install App</b> in the menu on the left, then the button to install it to your workspace, then <b>Allow</b>.
        </li>
        <li>
          Slack then shows a <b>Bot User OAuth Token</b>: a long code that starts with <span className="mono">xoxb-</span>. Copy it. (It's also on the <b>OAuth &amp; Permissions</b> page.)
        </li>
        <li>Paste it here. Night Shift keeps it encrypted on this computer and never shows it again.</li>
      </ol>
      <Field label="Bot User OAuth Token">
        <input
          type="password"
          autoComplete="off"
          placeholder="xoxb-…"
          value={token}
          onChange={(e) => (setToken(e.target.value), setError(null))}
          onKeyDown={(e) => e.key === "Enter" && !problem && token.trim() && void connect()}
        />
      </Field>
      {problem && <p className="warn-box small">{problem}</p>}
      <Err error={error} />
      <StatusText text={ok} stay />
      <p className="dim small">Lost the Slack page? Go to api.slack.com/apps, click your app, and choose Install App on the left.</p>
      {already && !token.trim() ? (
        <Nav onBack={onBack} onNext={() => onConnected(already.team)} />
      ) : (
        <Nav onBack={onBack} onNext={() => void connect()} nextLabel="Connect" nextDisabled={!token.trim() || !!problem} busy={busy} />
      )}
    </>
  );
}

function LiveStep({ id, onBack, onNext, onSkip, turnOn }: { id: string; onBack(): void; onNext(): void; onSkip(): Promise<void>; turnOn(): Promise<string> }) {
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const problem = tokenProblem("app", token);
  async function connect() {
    setBusy(true);
    setError(null);
    try {
      await turnOn();
      await call("secret.set", {
        scope: "connector",
        id,
        name: "appToken",
        value: token.trim(),
      });
      const r = await call<{ ok: boolean; detail?: string }>("connector.test", {
        id,
      });
      if (!r.ok) throw new Error(explainSlackError(r.detail ?? ""));
      onNext();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <h3>Hear about new messages right away (optional)</h3>
      <p>With a second token, Night Shift hears about new messages the moment they're posted. Without it, it checks Slack every couple of minutes, and only sees @mentions in channels it watches.</p>
      <ol className="howto">
        <li>
          On the Slack page, click <b>Basic Information</b> on the left and scroll down to <b>App-Level Tokens</b>.
        </li>
        <li>
          Click the button to make a token (<b>Generate Token and Scopes</b>). Name it <span className="mono">night-shift</span>, add the scope <span className="mono">connections:write</span>, and click{" "}
          <b>Generate</b>. Leave token rotation off.
        </li>
        <li>
          Copy the token it shows (it starts with <span className="mono">xapp-</span>) and paste it here.
        </li>
      </ol>
      <Field label="App-level token">
        <input type="password" autoComplete="off" placeholder="xapp-…" value={token} onChange={(e) => (setToken(e.target.value), setError(null))} />
      </Field>
      {problem && <p className="warn-box small">{problem}</p>}
      <Err error={error} />
      <div className="wizard-nav">
        <button className="ghost" onClick={onBack}>
          ← Back
        </button>
        <WizardCancel />
        <span className="grow" />
        <button disabled={busy} onClick={() => void onSkip()}>
          Skip this
        </button>
        <button className="primary" disabled={!token.trim() || !!problem || busy} onClick={() => void connect()}>
          {busy ? "Checking…" : "Connect"}
        </button>
      </div>
    </>
  );
}

function ChannelsStep({ id, mode, appName, onBack, onNext }: { id: string; mode: Mode; appName: string; onBack(): void; onNext(): void }) {
  const [list, setList] = useState<SlackChannel[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pick, setPick] = useState("");
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  // Only channels the app is in: the ones it can surely post to (and, for private ones, the only ones Slack shows it).
  // The list refreshes every few seconds, so a channel appears soon after the app is invited to it.
  useEffect(() => {
    let live = true;
    let failed = false;
    const load = () =>
      call<SlackChannel[]>("slack.channels", { id })
        .then((cs) => {
          if (!live) return;
          failed = false;
          setError(null);
          setList(cs.filter((c) => c.member).sort((a, b) => a.name.localeCompare(b.name)));
        })
        .catch((e) => {
          if (!live || failed) return;
          failed = true;
          setError(explainSlackError((e as Error).message));
        });
    void load();
    const timer = setInterval(() => void load(), 5000);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [id]);
  const label = (c: SlackChannel) => `${c.private ? "🔒 " : "#"}${c.name}`;
  const chosen = list?.find((c) => c.id === pick);
  async function test() {
    setBusy(true);
    setError(null);
    setSent(null);
    try {
      await call("connector.test-message", { connector: id, channel: pick });
      setSent(`Sent a test message to ${chosen ? label(chosen) : "the channel"}. Check that it arrived in Slack.`);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const inviteText = `/invite @${appName}`;
  return (
    <>
      <h3>{mode === "notices" ? "Add Night Shift to the channels for updates" : "Add Night Shift to the channels it should read"}</h3>
      <p>Night Shift only sees channels it has been added to, public or private. Channels it isn't in yet don't show up below. To add it to a channel:</p>
      <ol className="howto">
        <li>In Slack, open the channel.</li>
        <li>
          Send this message in it: <span className="mono">{inviteText}</span>{" "}
          <button className="ghost small" onClick={() => void copy(inviteText).then(setCopied)}>
            {copied ? "Copied" : "Copy"}
          </button>
          <br />
          <span className="dim small">If Slack asks whether to add the app, click Add.</span>
        </li>
        <li>The channel shows up below within a few seconds. Repeat for any other channels{mode === "notices" ? " you might want updates in" : " people will ask in"}.</li>
      </ol>
      <p className="dim small">
        You can add Night Shift to more channels at any time, the same way. It doesn't have to be while this guide is open.
        {mode === "notices" && " You'll choose which channel each kind of update goes to when you set up notices."}
      </p>
      <h4 className="channels-head">Channels Night Shift is in</h4>
      {list && list.length === 0 && <p className="dim">None yet. Add it to a channel as above; this list checks again every few seconds.</p>}
      {list && list.length > 0 && (
        <ul className="channel-list">
          {list.map((c) => (
            <li key={c.id}>
              <span className="ok-text">✓</span> {label(c)}
            </li>
          ))}
        </ul>
      )}
      {list && <p className="dim small">Watching for new channels…</p>}
      {!list && !error && <p className="dim small">Loading channels…</p>}
      {list && list.length > 0 && (
        <div className="row">
          <span className="dim small">Try it (optional):</span>
          <select aria-label="Channel for a test message" value={pick} onChange={(e) => (setPick(e.target.value), setSent(null))}>
            <option value="">Choose a channel…</option>
            {list.map((c) => (
              <option key={c.id} value={c.id}>
                {label(c)}
              </option>
            ))}
          </select>
          <button disabled={busy || !pick} onClick={() => void test()}>
            {busy ? "Sending…" : "Send a test message"}
          </button>
        </div>
      )}
      <Err error={error} />
      <StatusText text={sent} stay />
      <Nav onBack={onBack} onNext={onNext} />
    </>
  );
}
