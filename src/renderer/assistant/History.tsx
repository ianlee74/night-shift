import { useCallback, useEffect, useRef, useState } from "react";
import { cls, when } from "../lib";
import { rove } from "../roving";
import type { SessionInfo } from "./entries";
import { exec } from "./exec";

/** The saved conversations: open one, archive or bring it back, or delete it for good. */
export function History({ list, current, onList, onOpen, onGone }: { list: "recent" | "archived"; current: number | null; onList(l: "recent" | "archived"): void; onOpen(id: number): void; onGone(id: number): void }) {
  const [rows, setRows] = useState<SessionInfo[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<number | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const load = useCallback(() => {
    exec<SessionInfo[]>("assistant.sessions", list === "archived" ? { archived: true } : {})
      .then((r) => (setRows(r), setError(null)))
      .catch((e) => setError((e as Error).message));
  }, [list]);
  useEffect(() => {
    setRows(null);
    setDeleting(null);
    load();
  }, [load]);
  const act = (cmd: string, args: object, id: number) =>
    void exec(cmd, args)
      // The row's buttons are gone, so keep focus in History (Esc then closes it, not the panel).
      .then(() => (onGone(id), setDeleting(null), load(), box.current?.focus()))
      .catch((e) => setError((e as Error).message));
  return (
    <div className="as-log as-history" data-testid="assistant-history" ref={box} tabIndex={-1}>
      <div className="row as-tabs" role="tablist" aria-label="Which conversations" onKeyDown={(e) => rove(e, "tab")}>
        {(["recent", "archived"] as const).map((l) => (
          <button key={l} role="tab" aria-selected={list === l} tabIndex={list === l ? 0 : -1} className={cls("ghost small", list === l && "on")} data-testid={`assistant-history-${l}`} onClick={() => onList(l)}>
            {l === "recent" ? "Recent" : "Archived"}
          </button>
        ))}
      </div>
      {error && (
        <div className="small bad" role="alert">
          {error}
        </div>
      )}
      {rows === null && !error && <div className="small dim">Loading…</div>}
      {rows?.length === 0 && <div className="small dim">{list === "recent" ? "No saved conversations yet. Each conversation is saved here as you go." : "Nothing is archived."}</div>}
      {rows?.map((r) => (
        <div key={r.id} className={cls("as-session", r.id === current && "on")} data-testid="assistant-session">
          <button className="ghost as-session-open" onClick={() => onOpen(r.id)} title="Open this conversation">
            <span className="as-session-title">{r.title}</span>
            <span className="small dim">
              {when(r.updatedAt)} · {r.messages} message{r.messages === 1 ? "" : "s"}
              {r.id === current ? " · open now" : ""}
            </span>
          </button>
          {deleting === r.id ? (
            <div className="row as-actions">
              <span className="small">Delete it for good?</span>
              <button className="small danger" data-testid="assistant-session-delete-yes" onClick={() => act("assistant.session-delete", { id: r.id }, r.id)}>
                Delete
              </button>
              <button className="small" onClick={() => setDeleting(null)}>
                Keep
              </button>
            </div>
          ) : (
            <div className="row as-actions">
              <button className="small" data-testid="assistant-session-archive" onClick={() => act("assistant.session-archive", { id: r.id, archived: list !== "archived" }, list === "archived" ? -1 : r.id)}>
                {list === "archived" ? "Unarchive" : "Archive"}
              </button>
              <button className="small" data-testid="assistant-session-delete" onClick={() => setDeleting(r.id)}>
                Delete
              </button>
            </div>
          )}
        </div>
      ))}
    </div>
  );
}
