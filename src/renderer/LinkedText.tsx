import { useEffect, useMemo, useState } from "react";
import { linkify, opensInApp } from "../shared/links";
import { Err, Modal } from "./components";
import { call } from "./lib";

/**
 * Text with its URLs and file paths as links. A URL opens in the browser; a path to a folder or a
 * document type opens with the default app (with a Folder button to show it instead), and any
 * other file is only shown in the file manager, never run; an image link also gets a View button
 * that shows it in a pop-up. Without a `workId` a relative path stays plain text, as there's no folder to look in.
 */
export function LinkedText({ text, workId }: { text: string; workId?: number }) {
  const tokens = useMemo(() => linkify(text), [text]);
  const [error, setError] = useState<string | null>(null);
  const [view, setView] = useState<{ title: string; url?: string; path?: string } | null>(null);
  return (
    <>
      {tokens.map((t, i) => {
        if (t.t === "text") return <span key={i}>{t.v}</span>;
        if (t.t === "url")
          return (
            <span key={i}>
              <a href={t.v} target="_blank" rel="noreferrer">
                {t.v}
              </a>
              {t.image && (
                <button type="button" className="ghost lt-view" onClick={() => setView({ title: t.v, url: t.v })}>
                  View
                </button>
              )}
            </span>
          );
        if (workId === undefined) return <span key={i}>{t.v}</span>;
        return (
          <span key={i}>
            <button
              type="button"
              className="link mono lt-path"
              title={opensInApp(t.open) || /[\\/]$/.test(t.open) ? "Open with the default app" : "Show in the file manager"}
              onClick={() => {
                setError(null);
                call("work.open-path", { id: workId ?? 0, path: t.open }).catch((e: Error) => setError(e.message));
              }}
            >
              {t.v}
            </button>
            {t.image && (
              <button type="button" className="ghost lt-view" onClick={() => setView({ title: t.open, path: t.open })}>
                View
              </button>
            )}
            {opensInApp(t.open) && (
              <button
                type="button"
                className="ghost lt-view"
                title="Show in folder"
                onClick={() => {
                  setError(null);
                  call("work.reveal-path", { id: workId ?? 0, path: t.open }).catch((e: Error) => setError(e.message));
                }}
              >
                Folder
              </button>
            )}
          </span>
        );
      })}
      {error && <small className="bad lt-err"> {error}</small>}
      {view && <ImagePreview {...view} workId={workId} onClose={() => setView(null)} />}
    </>
  );
}

/** The pop-up: the host loads the image (the page's policy allows only data: images) and it's scaled to fit. */
function ImagePreview({ title, url, path, workId, onClose }: { title: string; url?: string; path?: string; workId?: number; onClose(): void }) {
  const [img, setImg] = useState<{ dataUrl: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    call<{ dataUrl: string }>("work.image", { id: workId ?? 0, ...(url ? { url } : { path }) })
      .then((r) => live && setImg(r))
      .catch((e: Error) => live && setError(e.message));
    return () => {
      live = false;
    };
  }, [url, path, workId]);
  const name = (url ?? path ?? "image").split(/[\\/]/).pop()?.split("?")[0] ?? "image";
  return (
    <Modal title={name} onClose={onClose} wide>
      {!img && !error && <p className="dim">Loading…</p>}
      {img && <img className="lt-img" src={img.dataUrl} alt={name} />}
      <Err error={error} />
      <div className="row">
        {url ? (
          <a href={url} target="_blank" rel="noreferrer">
            Open in browser
          </a>
        ) : (
          <>
            <button type="button" onClick={() => void call("work.open-path", { id: workId ?? 0, path }).catch((e: Error) => setError(e.message))}>
              Open
            </button>
            <button type="button" onClick={() => void call("work.reveal-path", { id: workId ?? 0, path }).catch((e: Error) => setError(e.message))}>
              Show in folder
            </button>
          </>
        )}
        <span className="dim small mono">{title}</span>
      </div>
    </Modal>
  );
}
