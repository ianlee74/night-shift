import { useState } from "react";
import { Err, StatusText } from "../../components";
import { call, copy, useAction } from "../../lib";
import type { Detail } from "./types";

/** The inspector's Links and Raw tabs. */

const RECORD_ROLES = new Set(["change", "comment", "note", "reaction", "closed"]);

/** Writes nothing can reverse (a label removed, a PR merged), listed so you know to check them. */
const UNDOABLE_NOT = "write";

/** Where the work came from and what was made for it: places, single writes kept for undo, folder and sessions. */
export function LinksPanel({ w, sessions }: { w: Detail; sessions: string[] }) {
  const act = useAction();
  // Places (ticket, issue, PR, thread) first; single writes kept for undo (a comment, a file change) after.
  const chain = w.links.filter((l) => !RECORD_ROLES.has(l.role ?? "") && l.role !== UNDOABLE_NOT);
  const ordered = [...chain.filter((l) => l.role === "origin"), ...chain.filter((l) => l.role !== "origin")];
  const records = w.links.filter((l) => RECORD_ROLES.has(l.role ?? ""));
  const kept = w.links.filter((l) => l.role === UNDOABLE_NOT);
  const allSessions = [...new Set([...sessions, ...w.ai.map((c) => c.session_id).filter((s): s is string => !!s), ...(w.ask?.session ? [w.ask.session] : [])])];
  const originShown = ordered.some((l) => l.role === "origin");
  const row = (l: Detail["links"][number], i: number) => (
    <li key={i}>
      <span className="badge">{l.role ?? "link"}</span>
      {l.url ? (
        <a href={l.url} target="_blank" rel="noreferrer">
          {l.title ?? l.ref}
        </a>
      ) : (
        <span>{l.title ?? l.ref}</span>
      )}
      <span className="dim small mono">
        {l.connector}
        {l.created ? " · made by Night Shift" : ""}
        {l.undone ? " · undone" : ""}
      </span>
    </li>
  );
  return (
    <>
      {!originShown && w.origin?.connector && (
        <ul className="wk-links" aria-label="Source">
          <li>
            <span className="badge">origin</span>
            {w.origin.url ? (
              <a href={w.origin.url} target="_blank" rel="noreferrer">
                {w.origin.ref}
              </a>
            ) : (
              <span>{w.origin.ref}</span>
            )}
            <span className="dim small mono">{w.origin.connector}</span>
          </li>
        </ul>
      )}
      {ordered.length > 0 && (
        <ul className="wk-links" aria-label="Linked items">
          {ordered.map(row)}
        </ul>
      )}
      {records.length > 0 && (
        <>
          <div className="wk-cap">Writes kept for undo</div>
          <ul className="wk-links">{records.map(row)}</ul>
        </>
      )}
      {kept.length > 0 && (
        <>
          <div className="wk-cap">Writes Cancel can't undo</div>
          <ul className="wk-links">{kept.map(row)}</ul>
        </>
      )}
      {!ordered.length && !records.length && !kept.length && !w.origin?.connector && <p className="dim small">Nothing is linked to this item.</p>}
      {w.ask?.dir && (
        <>
          <div className="wk-cap">Folder</div>
          <div className="row">
            <span className="mono wk-wrap">{w.ask.dir}</span>
            <button disabled={act.busy} onClick={() => void act.run(() => call("ask.open-folder", { id: w.id }), "Opened the folder.")}>
              Open folder
            </button>
          </div>
        </>
      )}
      {allSessions.length > 0 && (
        <>
          <div className="wk-cap">AI sessions</div>
          <ul className="wk-links">
            {allSessions.map((s) => (
              <li key={s}>
                <span className="mono wk-wrap">{s}</span>
                <CopyButton text={s} label="Copy id" />
              </li>
            ))}
          </ul>
        </>
      )}
      <Err error={act.error} />
      <StatusText text={act.done} />
    </>
  );
}

function CopyButton({ text, label = "Copy" }: { text: string; label?: string }) {
  const [state, setState] = useState<"" | "ok" | "bad">("");
  return (
    <button
      className="ghost small"
      onClick={() =>
        void copy(text).then((ok) => {
          setState(ok ? "ok" : "bad");
          setTimeout(() => setState(""), 1500);
        })
      }
    >
      {state === "ok" ? "Copied" : state === "bad" ? "Couldn't copy" : label}
    </button>
  );
}

/** Everything the engine returns for the item, as JSON. */
export function RawPanel({ value }: { value: unknown }) {
  const text = JSON.stringify(value, null, 2);
  return (
    <>
      <div className="row">
        <span className="dim small">The whole record as the engine returns it.</span>
        <span className="grow" />
        <CopyButton text={text} />
      </div>
      <pre className="wk-code wk-raw" data-testid="work-raw">
        {text}
      </pre>
    </>
  );
}
