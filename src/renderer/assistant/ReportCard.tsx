import { useEffect, useState } from "react";
import { Markdown } from "../Markdown";
import { ALLOWED_LABELS, newIssueUrl, REPORT_REPO, reportBody, reportLabels, reportMissing, type ReportContext } from "../../shared/report";
import type { ReportEntry } from "./report-draft";
import { exec } from "./exec";

/**
 * The issue report: what will be posted, exactly (the body is shown as it is posted), and the
 * buttons. Nothing is filed except by File issue; Ctrl+Enter does not file it.
 */
export function ReportCard({ e, shot, details, busy, onPatch, onFiled }: { e: ReportEntry; shot?: string; details: ReportContext; busy: boolean; onPatch(p: Partial<ReportEntry>): void; onFiled(f: NonNullable<ReportEntry["filed"]>): void }) {
  const d = e.draft;
  const [ctx, setCtx] = useState<ReportContext>({});
  const [conns, setConns] = useState<{ id: string; name: string }[]>([]);
  const [lastConn, setLastConn] = useState("");
  const [editing, setEditing] = useState(false);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  const [thumb, setThumb] = useState<string | null>(null);
  const [full, setFull] = useState<string | null>(null);
  const [showFull, setShowFull] = useState(false);
  const useShot = !!shot && d.includeShot;
  // What the owner chose is on the entry, since the AI's next reply makes a new card.
  const withDetails = !e.noDetails;
  const conn = conns.some((c) => c.id === e.connection) ? e.connection! : lastConn;

  useEffect(() => {
    if (!e.ready || e.filed) return;
    void exec<{ version: string; os: string; connector: string }>("assistant.report-context")
      .then((c) => setCtx({ version: c.version, os: c.os }))
      .catch(() => {});
    void exec<{ id: string; name: string; type: string; enabled: boolean }[]>("connector.list")
      .then(async (all) => {
        const gh = all.filter((c) => c.type === "github" && c.enabled);
        setConns(gh);
        const last = await exec<{ connector: string }>("assistant.report-context").then((c) => c.connector, () => "");
        setLastConn(gh.some((c) => c.id === last) ? last : (gh[0]?.id ?? ""));
      })
      .catch(() => {});
  }, [e.ready, e.filed]);
  useEffect(() => {
    if (!shot || !e.ready) return;
    void exec<{ dataUrl: string }>("assistant.report-shot", { shot, thumb: true })
      .then((r) => setThumb(r.dataUrl))
      .catch(() => setThumb(null));
  }, [shot, e.ready]);

  const labels = reportLabels(d.kind, [...ALLOWED_LABELS]);
  const shown: ReportContext = withDetails ? { ...ctx, ...details } : {};
  const built = reportBody(d, withDetails ? shown : undefined);
  const body = e.edited && e.body !== undefined ? e.body : built;
  const kindName = d.kind === "bug" ? "Bug" : d.kind === "feature" ? "Feature" : "Question";
  const missing = reportMissing(d);

  const file = async () => {
    setWorking(true);
    setError(null);
    try {
      const r = await exec<{ ref: string; url: string; shotError?: string }>("assistant.report-file", { connector: conn || undefined, title: d.title, body, kind: d.kind, shot: useShot ? shot : undefined });
      onFiled({ ...r, ...(shot && r.shotError ? { shot } : {}) });
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setWorking(false);
    }
  };
  const inBrowser = async () => {
    window.open(newIssueUrl(d.title, body, labels), "_blank");
    if (useShot) {
      try {
        await exec("desktop.copy-shot", { shot });
        setSaid("The screenshot is on your clipboard: paste it into the issue.");
      } catch (err) {
        setSaid(`Couldn't copy the screenshot: ${(err as Error).message}`);
      }
    }
  };
  const seeFull = async () => {
    if (!shot) return;
    if (!full) setFull((await exec<{ dataUrl: string }>("assistant.report-shot", { shot })).dataUrl);
    setShowFull((v) => !v);
  };

  if (e.filed) {
    const f = e.filed;
    return (
      <div className="as-entry" data-testid="assistant-report-filed">
        <div className="as-card">
          <div className="ok-text">Filed {f.ref}</div>
          {f.shotError ? <div className="small bad as-wrap">The screenshot wasn't added: {f.shotError}</div> : null}
          <div className="row as-actions">
            <button className="primary small" onClick={() => window.open(f.url, "_blank")}>
              Open issue
            </button>
            {f.shot && f.shotError ? (
              <>
                <button className="small" onClick={() => void exec("desktop.reveal-shot", { shot: f.shot }).catch((err) => setError((err as Error).message))}>
                  Show the screenshot
                </button>
                <button className="small" onClick={() => void exec("desktop.copy-shot", { shot: f.shot }).then(() => setSaid("The screenshot is on your clipboard: paste it into the issue.")).catch((err) => setError((err as Error).message))}>
                  Copy the screenshot
                </button>
              </>
            ) : null}
          </div>
          {said ? <div className="small dim">{said}</div> : null}
          {error ? <div className="small bad">{error}</div> : null}
        </div>
      </div>
    );
  }

  if (!e.ready) {
    return (
      <div className="as-entry small dim" data-testid="assistant-report-draft">
        Draft so far: {kindName}{d.title ? ` · ${d.title}` : ""}
        {missing.length ? ` · still needed: ${missing.join("; ")}` : " · tell the AI when it looks right"}
      </div>
    );
  }

  return (
    <div className="as-entry" data-testid="assistant-report-card" role="group" aria-label="Issue report">
      <div className="as-meta">ready to file · {kindName} · {REPORT_REPO}</div>
      <div className="as-card as-report">
        <label className="as-field">
          <span className="small dim">Title</span>
          <input type="text" value={d.title} maxLength={256} onChange={(ev) => onPatch({ draft: { ...d, title: ev.target.value } })} data-testid="assistant-report-title" />
        </label>
        <div className="as-field">
          <div className="row">
            <span className="small dim grow">Body, as it will be posted</span>
            {e.edited ? (
              <button className="link small" onClick={() => (onPatch({ edited: false, body: undefined }), setEditing(false))}>
                Rebuild from draft
              </button>
            ) : null}
            <button className="link small" onClick={() => setEditing((v) => !v)}>
              {editing ? "Preview" : "Edit"}
            </button>
          </div>
          {editing ? <textarea rows={10} value={body} onChange={(ev) => onPatch({ body: ev.target.value, edited: true })} data-testid="assistant-report-body" /> : <Markdown className="as-md as-report-body" text={body} breaks />}
        </div>
        <div className="small dim">
          Labels: {labels.length ? labels.join(", ") : "none"} (only the ones the repo has are set) · Type: {d.kind === "bug" ? "Bug" : d.kind === "feature" ? "Feature" : "none"}
        </div>
        <label className="row small">
          <input type="checkbox" checked={withDetails} onChange={(ev) => onPatch({ noDetails: !ev.target.checked })} /> Include app details{shown.version || shown.os || shown.page ? ` (${[shown.version && `Night Shift ${shown.version}`, shown.os, shown.page && `${shown.page} page`, shown.open].filter(Boolean).join("; ")})` : ""}
        </label>
        {shot ? (
          <div className="as-field">
            <label className="row small">
              <input type="checkbox" checked={d.includeShot} onChange={(ev) => onPatch({ draft: { ...d, includeShot: ev.target.checked } })} /> Include screenshot
            </label>
            {thumb && d.includeShot ? (
              <button className="link as-shot" onClick={() => void seeFull()} title="Click to see it full size">
                <img src={showFull && full ? full : thumb} alt="Screenshot of the page" />
              </button>
            ) : null}
          </div>
        ) : null}
        {conns.length > 1 ? (
          <label className="as-field">
            <span className="small dim">Connection</span>
            <select value={conn} onChange={(ev) => onPatch({ connection: ev.target.value })} data-testid="assistant-report-connection">
              {conns.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        <div className="small bad as-wrap" role="note">
          This repo is public: anyone can read what's posted, including the screenshot.
        </div>
        {error ? (
          <div className="small bad as-wrap" role="alert">
            {error}
          </div>
        ) : null}
        {said ? <div className="small dim">{said}</div> : null}
        <div className="row as-actions">
          <button className="primary" data-testid="assistant-report-file" disabled={busy || working || !d.title.trim() || !conns.length} title={conns.length ? "Posts this to GitHub" : "No GitHub connection: use Open on GitHub instead"} onClick={() => void file()}>
            File issue
          </button>
          <button data-testid="assistant-report-browser" disabled={working} onClick={() => void inBrowser()}>
            Open on GitHub instead
          </button>
          <button data-testid="assistant-report-keep" disabled={working} onClick={() => onPatch({ ready: false })}>
            Keep editing
          </button>
        </div>
      </div>
    </div>
  );
}
