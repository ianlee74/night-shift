import { useState } from "react";
import { ConfirmDialog, Err, Loading, Modal, StatusText } from "../../components";
import { call, useAction } from "../../lib";
import { useModules, type FolderModule } from "./shared";
import "./settings.css";

/** Modules: what's built in, and folder modules with their trust state and buttons to trust one, allow it full access, and end that. */

export function ModulesTab() {
  const m = useModules();
  const [asking, setAsking] = useState<{ f: FolderModule; what: "trust" | "full" | "untrust" } | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  if (m.error) return <Err error={m.error} />;
  if (!m.data) return <Loading />;
  const d = m.data;
  return (
    <div className="stack">
      <section className="card">
        <div className="row">
          <h2 style={{ margin: 0 }}>Folder modules</h2>
          <span className="grow" />
          <button onClick={() => void m.reload()}>Rescan</button>
        </div>
        <p className="dim small">
          Modules in <span className="mono">{d.dir}</span>. A folder module runs code on this machine, so it loads only after you trust its current contents. A change to its files needs trust
          again; until then the version you trusted keeps running. A module of functions only runs sandboxed: it reaches only its own folder, its step's workspace and what its package.json asks for. A module with a connector or provider runs inside
          the app with full access to this PC, which it asks for separately.
        </p>
        <StatusText text={said} stay testId="module-said" />
        {!d.folder.length ? (
          <p className="dim">None.</p>
        ) : (
          <table className="list" data-testid="folder-modules">
            <thead>
              <tr>
                <th>Name</th>
                <th>Contents hash</th>
                <th>State</th>
                <th>Provides</th>
                <th>May reach</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {d.folder.map((f) => (
                <tr key={f.name}>
                  <td className="mono">{f.name}</td>
                  <td className="mono small">{f.hash.slice(0, 16)}…</td>
                  <td>
                    <ModuleState f={f} />
                  </td>
                  <td className="small mono">
                    {f.provides.join(", ")}
                    {f.access === "full" && <span className="badge amber" title="It provides a connector or provider, which runs inside the app."> full access</span>}
                    {f.access === "sandboxed" && <span className="badge"> sandboxed</span>}
                  </td>
                  <td className="small">
                    <Reach p={f.permissions} />
                  </td>
                  <td>
                    <div className="row">
                      {!f.trusted && (
                        <button onClick={() => setAsking({ f, what: "trust" })} data-testid={`module-trust-${f.name}`}>
                          Trust…
                        </button>
                      )}
                      {f.trusted && f.needsFull && (
                        <button onClick={() => setAsking({ f, what: "full" })} data-testid={`module-full-${f.name}`}>
                          Allow full access…
                        </button>
                      )}
                      {(f.trusted || f.running) && (
                        <button className="ghost" onClick={() => setAsking({ f, what: "untrust" })} data-testid={`module-untrust-${f.name}`}>
                          Untrust…
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
      <section className="card">
        <h2>Installed</h2>
        <p className="dim small">
          {d.modules.length} module{d.modules.length === 1 ? "" : "s"} installed. They provide the connector types, functions and providers you can use.
        </p>
        <details className="set-details" data-testid="installed-modules">
          <summary>Details: every installed module</summary>
          <table className="list">
            <thead>
              <tr>
                <th>Kind</th>
                <th>Name</th>
                <th>Title</th>
                <th>From</th>
              </tr>
            </thead>
            <tbody>
              {d.modules.map((x) => (
                <tr key={`${x.kind}:${x.name}`}>
                  <td>{x.kind}</td>
                  <td className="mono">{x.name}</td>
                  <td>{x.title}</td>
                  <td className="dim mono small">{x.from}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>
      </section>
      {asking && asking.what !== "untrust" && (
        <Trust
          f={asking.f}
          full={asking.what === "full"}
          onClose={() => setAsking(null)}
          onDone={() => {
            setAsking(null);
            setSaid(null);
            void m.reload();
          }}
        />
      )}
      {asking?.what === "untrust" && (
        <Untrust
          f={asking.f}
          onClose={() => setAsking(null)}
          onDone={(restart) => {
            setAsking(null);
            setSaid(restart ? `${asking.f.name} isn't trusted any more. It ran inside Night Shift, so it stops when you restart the app.` : `${asking.f.name} isn't trusted any more.`);
            void m.reload();
          }}
        />
      )}
    </div>
  );
}

/** Where a module stands. One changed since you trusted it still runs the contents you trusted. */
export function ModuleState({ f }: { f: FolderModule }) {
  const old = !!f.running && f.running !== f.hash;
  return (
    <>
      {f.error ? (
        <span className="badge red">{f.error}</span>
      ) : f.trusted && f.needsFull ? (
        <span className="badge amber">needs full access</span>
      ) : f.loaded && !old ? (
        <span className="badge ok">loaded</span>
      ) : f.trusted ? (
        <span className="badge">trusted</span>
      ) : (
        <span className="badge amber">{old ? "changed" : "not trusted"}</span>
      )}
      {f.trusted && f.needsFull && <div className="small">It runs inside Night Shift, with full access to this PC. It isn't loaded until you allow that.</div>}
      {old && (
        <div className="small">
          Still running the version you trusted (<span className="mono">{f.running!.slice(0, 16)}…</span>). The changed files run once you trust them.
        </div>
      )}
    </>
  );
}

function Untrust({ f, onClose, onDone }: { f: FolderModule; onClose(): void; onDone(restart: boolean): void }) {
  const act = useAction();
  const go = async () => {
    const r = await act.attempt(() => call<{ restart?: boolean } | null>("module.untrust", { name: f.name }));
    if (r.ok) onDone(!!r.value?.restart);
  };
  return (
    <ConfirmDialog title={`Untrust ${f.name}?`} confirm="Untrust" busy={act.busy} error={act.error} onConfirm={() => void go()} onClose={onClose} testId="module-untrust-dialog">
      <p>Night Shift stops loading its code. Steps and connections that use it fail until you trust it again. Its files stay where they are.</p>
    </ConfirmDialog>
  );
}

function Trust({ f, full, onClose, onDone }: { f: FolderModule; full: boolean; onClose(): void; onDone(): void }) {
  const act = useAction();
  const go = async () => {
    const r = await act.attempt(() => call("module.trust", { name: f.name, hash: f.hash, ...(full ? { full: true } : {}) }));
    if (r.ok) onDone();
  };
  return (
    <Modal title={full ? `Allow ${f.name} full access?` : `Trust ${f.name}?`} onClose={onClose}>
      {full ? (
        <p data-testid="trust-full">
          {f.name} provides {f.provides.length ? <span className="mono">{f.provides.join(", ")}</span> : "a connector or a provider"}. That runs inside Night Shift, with full access to this PC: your files, your network and what Night Shift itself holds. Nothing keeps it to the access its package.json lists. Only allow it if you've read the code or trust who it comes from.
        </p>
      ) : (
        <>
          <p>Trusting lets Night Shift load and run this folder's code. Its functions run sandboxed, with just the access below. Only trust code you've read or that comes from someone you trust.</p>
          <p className="small" data-testid="trust-unknown">
            It isn't known yet whether it also needs full access to this PC: that shows once it's trusted. If it does, you're asked again before it gets it.
          </p>
          <div className="small" data-testid="trust-reach">
            <Reach p={f.permissions} />
          </div>
        </>
      )}
      <p className="mono small">hash {f.hash}</p>
      <Err error={act.error} />
      <div className="row">
        <span className="grow" />
        <button onClick={onClose}>Cancel</button>
        <button className="primary" disabled={act.busy} onClick={() => void go()} data-testid="module-trust-yes">
          {full ? "Allow full access" : "Trust"}
        </button>
      </div>
    </Modal>
  );
}

/** What a module's functions may reach besides their own folder and workspace. */
function Reach({ p }: { p?: FolderModule["permissions"] }) {
  if (!p || (!p.network.length && !p.read.length && !p.write.length)) return <span className="dim">Its own folder and workspace only</span>;
  return (
    <ul className="plain">
      {p.network.length > 0 && <li>Network: {p.network.map((h) => (h === "*" ? "any host" : h)).join(", ")}</li>}
      {p.read.length > 0 && <li>Reads: <span className="mono">{p.read.join(", ")}</span></li>}
      {p.write.length > 0 && <li>Writes: <span className="mono">{p.write.join(", ")}</span></li>}
    </ul>
  );
}
