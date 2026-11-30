import { useCallback, useEffect, useState } from "react";
import { api, type NeedsYouItem, type PrsResponse, type StatusResponse } from "./api";

/** Screens added in milestones 2–6: Needs you, Pull requests, Project settings, App settings, run controls. */

export function usePoll<T>(route: string | null, everyMs: number) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<Error | null>(null);
  const load = useCallback(async () => {
    if (!route) return;
    try {
      setData(await api<T>(route));
      setError(null);
    } catch (e) {
      setError(e as Error);
    }
  }, [route]);
  useEffect(() => {
    void load();
    const t = setInterval(() => void load(), everyMs);
    return () => clearInterval(t);
  }, [load, everyMs]);
  return { data, error, reload: load };
}

export function ago(iso: string | null | undefined): string {
  if (!iso) return "";
  const s = Math.max(0, (Date.now() - Date.parse(iso)) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return new Date(iso).toLocaleDateString();
}

export function applyTheme(t: string | undefined) {
  if (t === "light" || t === "dark") document.documentElement.dataset.theme = t;
  else delete document.documentElement.dataset.theme;
}

/** Runs an action, showing its error inline. */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const run = async (fn: () => Promise<unknown>, ok?: string) => {
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      await fn();
      if (ok) setDone(ok);
      return true;
    } catch (e) {
      setError((e as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, done, run };
}

const KIND_NAMES: Record<string, string> = {
  question: "Question",
  approval: "Approval",
  blocked: "Blocked",
  conflict: "Conflict",
  retries: "Keeps failing",
  signin: "Sign-in",
  usage: "Usage limit",
  review: "Needs review",
  cleanup: "Cleanup",
  release: "Release",
};

const shortRef = (ref: string) => ref.replace(/^[^/]+\//, "");

// ---------------------------------------------------------------- Needs you

export function NeedsYouPage() {
  const q = usePoll<{ items: NeedsYouItem[] }>("/api/needs-you", 15_000);
  return (
    <>
      <header className="pagehead">
        <div>
          <h1>Needs you</h1>
          <p className="muted">
            Questions, approvals and problems the jobs can't settle alone. Answers post as a comment from your GitHub
            account; the run waiting on it picks it up.
          </p>
        </div>
      </header>
      {q.error && <p className="banner bad">{q.error.message}</p>}
      {q.data && q.data.items.length === 0 && <p className="muted">Nothing needs you right now.</p>}
      <div className="stack">
        {q.data?.items.map((it) => <NeedsYouCard key={it.id} item={it} onChange={q.reload} />)}
      </div>
    </>
  );
}

function NeedsYouCard({ item, onChange }: { item: NeedsYouItem; onChange: () => void }) {
  const [text, setText] = useState("");
  const a = useAction();
  const answerable = item.ref.includes("/") && ["question", "approval", "blocked", "review", "conflict"].includes(item.kind);
  return (
    <article className="card wide">
      <div className="cardhead">
        <h3>
          <span className="pill warn">{KIND_NAMES[item.kind] ?? item.kind}</span>{" "}
          {item.url ? (
            <a href={item.url} target="_blank" rel="noreferrer">
              {shortRef(item.ref)}
            </a>
          ) : (
            shortRef(item.ref)
          )}
        </h3>
        <span className="muted small">
          {item.project} · {ago(item.created_at)}
        </span>
      </div>
      <p className="prewrap">{item.message}</p>
      {item.run_id && (
        <p className="small">
          <a href={`#/runs/${item.run_id}`}>Open the run</a>
        </p>
      )}
      {answerable && (
        <label className="field">
          {item.kind === "approval" ? "Approve or change the proposal" : "Your answer"}
          <textarea rows={4} value={text} onChange={(e) => setText(e.target.value)} maxLength={20000} />
        </label>
      )}
      <div className="row">
        {answerable && (
          <button
            type="button"
            className="btn primary"
            disabled={a.busy || !text.trim()}
            onClick={() => void a.run(() => api(`/api/needs-you/${item.id}/answer`, "POST", { text })).then((ok) => ok && (setText(""), onChange()))}
          >
            Post answer
          </button>
        )}
        {item.kind === "manual-review" && (
          <button type="button" className="btn primary" disabled={a.busy} onClick={() => void a.run(() => api(`/api/needs-you/${item.id}/tested`, "POST")).then(onChange)}>
            Tested, merge
          </button>
        )}
        <button type="button" className="btn" disabled={a.busy} onClick={() => void a.run(() => api(`/api/needs-you/${item.id}/dismiss`, "POST")).then(onChange)}>
          Dismiss
        </button>
      </div>
      {a.error && <p className="banner bad">{a.error}</p>}
    </article>
  );
}

// ---------------------------------------------------------------- Pull requests

export function PullRequestsPage() {
  const q = usePoll<PrsResponse>("/api/prs", 15_000);
  const a = useAction();
  const projects = Object.entries(q.data?.projects ?? {});
  return (
    <>
      <header className="pagehead">
        <div>
          <h1>Pull requests</h1>
          <p className="muted">
            What the pull-request job sees: gates, ready and conflict markers, and what happens next. Only PRs whose description
            carries a run marker are merged.
          </p>
        </div>
        <button type="button" className="btn" disabled={a.busy} onClick={() => void a.run(() => api("/api/tick", "POST", { job: "pull_requests" }), "Checking now")}>
          Check now
        </button>
      </header>
      {a.done && <p className="banner">{a.done}</p>}
      {q.error && <p className="banner bad">{q.error.message}</p>}
      {q.data && projects.length === 0 && (
        <p className="muted">No PR data yet. It appears after the first pull-request cycle on a project with automation on.</p>
      )}
      {projects.map(([key, v]) => (
        <section key={key} className="project">
          <div className="projecthead">
            <h2>{key}</h2>
            <span className="muted small">
              Checked {ago(v.at)}
              {v.notOurs > 0 && ` · ${v.notOurs} PR(s) by people, not merged by the app`}
            </span>
          </div>
          {v.unreleased.length > 0 && (
            <p className="banner warn">Merged but not released yet: {v.unreleased.join(", ")}</p>
          )}
          {v.prs.length === 0 ? (
            <p className="muted">No open PRs.</p>
          ) : (
            <div className="tablewrap">
              <table>
                <thead>
                  <tr>
                    <th>PR</th>
                    <th>Ticket</th>
                    <th>Checks</th>
                    <th>Gate</th>
                    <th>Claim</th>
                    <th>Next</th>
                  </tr>
                </thead>
                <tbody>
                  {v.prs.map((p) => (
                    <tr key={p.ref}>
                      <td>
                        <a href={p.url} target="_blank" rel="noreferrer" className="mono">
                          {p.short}
                        </a>
                        <div className="small">{p.title}</div>
                        <div className="small muted">
                          {p.draft && "draft · "}
                          {p.playerFacing && "player-facing · "}
                          {p.creator ?? (p.ours ? "" : "by a person")}
                        </div>
                      </td>
                      <td className="mono">{p.ticket ?? ""}</td>
                      <td>
                        <span className={`pill ${p.checks === "SUCCESS" ? "good" : p.checks === "FAILURE" || p.checks === "ERROR" ? "bad" : ""}`}>{p.checks ?? "none"}</span>
                      </td>
                      <td className="small">
                        {p.gate.length === 0 ? <span className="pill good">passes</span> : p.gate.map((g) => <div key={g}>{g}</div>)}
                        {p.conflictAt && <div className="pill bad">conflict {ago(p.conflictAt)}</div>}
                      </td>
                      <td className="small muted">{p.claim ? `${p.claim.job} · ${p.claim.instance} · ${ago(p.claim.at)}` : ""}</td>
                      <td className="small">{p.next}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      ))}
    </>
  );
}

// ---------------------------------------------------------------- Project settings

interface ProjectConfigResponse {
  repo: string;
  yaml: string | null;
  error: string | null;
  override: string | null;
  working: { ticket: string; job: string; instance: string; since: string }[];
  openConfigPRs: { number: number; url: string; title: string }[];
  secretSet: boolean | null;
  workflowInstalled: boolean | null;
  config: { release_notes?: { secret: string; workflow: string } } | null;
}

export function ProjectSettingsPage() {
  const st = usePoll<StatusResponse>("/api/status", 30_000);
  const [sel, setSel] = useState<string | null>(null);
  const repo = sel ?? st.data?.projects[0]?.repo ?? null;
  return (
    <>
      <header className="pagehead">
        <div>
          <h1>Project settings</h1>
          <p className="muted">
            Shared by everyone on the project: they live in <code>.nightshift/project.yaml</code> in the repo. Saving opens a
            pull request for review; the app never merges it.
          </p>
        </div>
        {st.data && st.data.projects.length > 1 && (
          <label>
            Project{" "}
            <select value={repo ?? ""} onChange={(e) => setSel(e.target.value)}>
              {st.data.projects.map((p) => (
                <option key={p.repo}>{p.repo}</option>
              ))}
            </select>
          </label>
        )}
      </header>
      {st.data && st.data.projects.length === 0 && <p className="muted">No projects on this machine.</p>}
      {repo && <ProjectSettings key={repo} repo={repo} status={st.data?.projects.find((p) => p.repo === repo)} onChange={st.reload} />}
    </>
  );
}

const JOBS: [string, string][] = [
  ["triage", "Triage"],
  ["implementation", "Implementation"],
  ["pull_requests", "Pull requests"],
];

function ProjectSettings({ repo, status, onChange }: { repo: string; status?: StatusResponse["projects"][number]; onChange: () => void }) {
  const enc = encodeURIComponent(repo);
  const q = usePoll<ProjectConfigResponse>(`/api/projects/${enc}/config`, 5 * 60_000);
  const [yaml, setYaml] = useState<string | null>(null);
  const [secret, setSecret] = useState("");
  const a = useAction();
  const text = yaml ?? q.data?.yaml ?? "";
  const rn = q.data?.config?.release_notes;
  return (
    <>
      {q.error && <p className="banner bad">{q.error.message}</p>}
      {q.data?.error && <p className="banner bad">The settings don't load: {q.data.error}</p>}
      {a.error && <p className="banner bad">{a.error}</p>}
      {a.done && <p className="banner">{a.done}</p>}

      <section className="project">
        <h2>On this machine</h2>
        <p className="muted small">These switches only affect this machine. Other people's instances keep running.</p>
        <div className="row wrap">
          <label className="check">
            <input
              type="checkbox"
              checked={!!status?.automation}
              disabled={a.busy}
              onChange={(e) => void a.run(() => api("/api/automation", "POST", { project: repo, on: e.target.checked })).then(onChange)}
            />
            Automation on (jobs write to GitHub)
          </label>
          {JOBS.map(([k, name]) => {
            const paused = status?.paused.includes(k as never) ?? false;
            return (
              <button key={k} type="button" className="btn" disabled={a.busy} onClick={() => void a.run(() => api("/api/pause", "POST", { project: repo, job: k, paused: !paused })).then(onChange)}>
                {paused ? `Resume ${name}` : `Pause ${name}`}
              </button>
            );
          })}
        </div>
      </section>

      {q.data && q.data.working.length > 0 && (
        <section className="project">
          <h2>Working now (all instances)</h2>
          <ul className="events">
            {q.data.working.map((w) => (
              <li key={w.ticket + w.job}>
                <span className="mono">{w.ticket}</span> {w.job} · {w.instance} · since {ago(w.since)}
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="project">
        <h2>Shared settings</h2>
        {q.data?.override && <p className="banner warn">This machine reads a local override: {q.data.override}</p>}
        {q.data && q.data.openConfigPRs.length > 0 && (
          <p className="banner">
            Open settings PRs:{" "}
            {q.data.openConfigPRs.map((p) => (
              <a key={p.number} href={p.url} target="_blank" rel="noreferrer">
                #{p.number}{" "}
              </a>
            ))}
          </p>
        )}
        <textarea className="code" rows={24} value={text} spellCheck={false} onChange={(e) => setYaml(e.target.value)} />
        <div className="row">
          <button type="button" className="btn primary" disabled={a.busy || yaml === null} onClick={() => void a.run(() => api<{ url: string }>(`/api/projects/${enc}/config`, "PUT", { yaml: text }).then((pr) => window.open(pr.url, "_blank")), "Opened a settings PR")}>
            Save as pull request
          </button>
          {yaml !== null && (
            <button type="button" className="btn" onClick={() => setYaml(null)}>
              Discard changes
            </button>
          )}
          <button type="button" className="btn" disabled={a.busy} onClick={() => void a.run(() => api<{ created: string[] }>(`/api/projects/${enc}/labels`, "POST").then((r) => r), "Created any missing labels")}>
            Create missing labels
          </button>
        </div>
      </section>

      {rn && (
        <section className="project">
          <h2>Release notes</h2>
          <dl className="facts">
            <dt>Workflow</dt>
            <dd>
              <code>{rn.workflow}</code> {q.data?.workflowInstalled ? <span className="pill good">installed</span> : <span className="pill warn">not installed</span>}
            </dd>
            <dt>Webhook secret</dt>
            <dd>
              <code>{rn.secret}</code> {q.data?.secretSet ? <span className="pill good">set</span> : q.data?.secretSet === false ? <span className="pill warn">not set</span> : <span className="pill">unknown</span>}
            </dd>
          </dl>
          <p className="muted small">
            The webhook is stored only as a GitHub Actions secret. This page sends it straight to GitHub and never keeps it.
            Setting it needs admin rights on the repo.
          </p>
          <div className="row wrap">
            {!q.data?.workflowInstalled && (
              <button type="button" className="btn" disabled={a.busy} onClick={() => void a.run(() => api<{ url: string }>(`/api/projects/${enc}/workflow`, "POST").then((pr) => window.open(pr.url, "_blank")), "Opened a PR that adds the workflow")}>
                Install workflow (opens a PR)
              </button>
            )}
            <input type="password" autoComplete="off" placeholder="https://discord.com/api/webhooks/…" value={secret} onChange={(e) => setSecret(e.target.value)} aria-label="Discord webhook URL" />
            <button type="button" className="btn" disabled={a.busy || !secret} onClick={() => void a.run(() => api(`/api/projects/${enc}/secret`, "POST", { value: secret }).then(() => setSecret("")), "Secret set")}>
              Set secret
            </button>
            <button type="button" className="btn" disabled={a.busy || !q.data?.workflowInstalled} onClick={() => void a.run(() => api(`/api/projects/${enc}/test-post`, "POST"), "Test post sent")}>
              Send a test post
            </button>
          </div>
        </section>
      )}
    </>
  );
}

// ---------------------------------------------------------------- App settings

interface AppSettingsShape {
  instance_name?: string;
  provider: { auth: string; permission_profile: string; machine_cap: number };
  display: { theme: string; notifications: string };
  daemon: { port: number };
  [k: string]: unknown;
}

export function AppSettingsPage() {
  const q = usePoll<AppSettingsShape>("/api/settings/app", 60_000);
  const st = usePoll<StatusResponse>("/api/status", 15_000);
  const [draft, setDraft] = useState<AppSettingsShape | null>(null);
  const a = useAction();
  const s = draft ?? q.data;
  const set = (fn: (d: AppSettingsShape) => void) => {
    const d = structuredClone(s!) as AppSettingsShape;
    fn(d);
    setDraft(d);
  };
  return (
    <>
      <header className="pagehead">
        <div>
          <h1>App settings</h1>
          <p className="muted">This machine only. Nothing here is shared, and no tokens or webhooks are stored.</p>
        </div>
        <button type="button" className="btn" disabled={a.busy} onClick={() => void a.run(() => api("/api/pause", "POST", { project: "*", paused: true }).then(st.reload), "Paused every job on this machine")}>
          Pause everything here
        </button>
      </header>
      {a.error && <p className="banner bad">{a.error}</p>}
      {a.done && <p className="banner">{a.done}</p>}
      {st.data?.signInProblem && <p className="banner bad">{st.data.signInProblem}</p>}
      {st.data?.usagePausedUntil && <p className="banner warn">Claude usage limit reached. New runs wait until {new Date(st.data.usagePausedUntil).toLocaleString()}.</p>}
      {st.data && (
        <p className="muted small">
          {st.data.instance} · {st.data.running} of {st.data.machineCap} run slots in use
        </p>
      )}
      {s && (
        <section className="project form">
          <label className="field">
            Instance name
            <input value={s.instance_name ?? ""} placeholder="login@computer" onChange={(e) => set((d) => (d.instance_name = e.target.value || undefined))} />
          </label>
          <label className="field">
            Claude sign-in
            <select value={s.provider.auth} onChange={(e) => set((d) => (d.provider.auth = e.target.value))}>
              <option value="subscription">Subscription (your Claude plan)</option>
              <option value="api_key">API key from the environment</option>
            </select>
            <span className="muted">An API key is read from ANTHROPIC_API_KEY in the daemon's environment and billed to that key; the app never stores it.</span>
          </label>
          <label className="field">
            Permission profile
            <select value={s.provider.permission_profile} onChange={(e) => set((d) => (d.provider.permission_profile = e.target.value))}>
              <option value="standard">Standard</option>
              <option value="strict">Strict</option>
            </select>
          </label>
          <label className="field">
            Runs at once on this machine
            <input type="number" min={1} max={32} value={s.provider.machine_cap} onChange={(e) => set((d) => (d.provider.machine_cap = Number(e.target.value)))} />
          </label>
          <label className="field">
            Theme
            <select value={s.display.theme} onChange={(e) => set((d) => (d.display.theme = e.target.value))}>
              <option value="dark">Dark</option>
              <option value="light">Light</option>
              <option value="system">Follow the system</option>
            </select>
          </label>
          <label className="field">
            Notifications
            <select value={s.display.notifications} onChange={(e) => set((d) => (d.display.notifications = e.target.value))}>
              <option value="needs_you">Only when something needs me</option>
              <option value="all">Everything</option>
              <option value="off">Off</option>
            </select>
          </label>
          <p className="muted small">The port ({s.daemon.port}) and project list change from the command line.</p>
          <div className="row">
            <button type="button" className="btn primary" disabled={a.busy || !draft} onClick={() => void a.run(() => api("/api/settings/app", "PUT", draft).then(() => (applyTheme(draft?.display.theme), setDraft(null), q.reload())), "Saved")}>
              Save
            </button>
            {draft && (
              <button type="button" className="btn" onClick={() => setDraft(null)}>
                Discard
              </button>
            )}
          </div>
        </section>
      )}
    </>
  );
}

// ---------------------------------------------------------------- Run controls and transcript

function Screenshots({ id }: { id: string }) {
  const s = usePoll<{ items: { name: string; at: string; data: string }[]; dir?: string }>(`/api/runs/${encodeURIComponent(id)}/screenshots`, 15_000);
  if (!s.data?.items.length) return null;
  return (
    <section>
      <h2>Screenshots</h2>
      <div className="shots">
        {s.data.items.map((it) => (
          <figure key={it.name}>
            <img src={it.data} alt={it.name} loading="lazy" />
            <figcaption className="muted small">
              {it.name} · {new Date(it.at).toLocaleString()}
            </figcaption>
          </figure>
        ))}
      </div>
    </section>
  );
}

export function RunControls({ id, status }: { id: string; status: string }) {
  const t = usePoll<{ items: { kind: string; text: string }[]; running: boolean }>(`/api/runs/${encodeURIComponent(id)}/transcript?tail=300`, 5_000);
  const [msg, setMsg] = useState("");
  const a = useAction();
  const running = t.data?.running ?? false;
  return (
    <>
      <div className="row wrap">
        {running && (
          <button type="button" className="btn" disabled={a.busy} onClick={() => void a.run(() => api(`/api/runs/${encodeURIComponent(id)}/stop`, "POST"), "Stopping")}>
            Stop run
          </button>
        )}
      </div>
      {!running && status !== "queued" && (
        <section className="project">
          <label className="field">
            Send a message (resumes this run's session)
            <textarea rows={3} value={msg} onChange={(e) => setMsg(e.target.value)} />
          </label>
          <button
            type="button"
            className="btn primary"
            disabled={a.busy || !msg.trim()}
            onClick={() =>
              void a.run(() =>
                api<{ run: string }>(`/api/runs/${encodeURIComponent(id)}/send`, "POST", { message: msg }).then((r) => {
                  setMsg("");
                  location.hash = `#/runs/${r.run}`;
                }),
              )
            }
          >
            Send
          </button>
        </section>
      )}
      {a.error && <p className="banner bad">{a.error}</p>}
      {a.done && <p className="banner">{a.done}</p>}
      <Screenshots id={id} />
      <h2>Transcript</h2>
      {t.error && <p className="muted">{t.error.message}</p>}
      {t.data && (
        <ol className="transcript">
          {t.data.items.map((it, i) => (
            <li key={i} className={`tx ${it.kind}`}>
              <span className="muted small">{it.kind}</span>
              <pre>{it.text}</pre>
            </li>
          ))}
        </ol>
      )}
    </>
  );
}
