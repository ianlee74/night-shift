import { useState } from "react";
import { Err, Loading, Modal } from "../../components";
import { call, useAction } from "../../lib";
import { useModules, type FolderModule } from "./shared";
import "./settings.css";

/** Modules: what's built in, and folder modules with their trust state and a Trust button. */

export function ModulesTab() {
  const m = useModules();
  const [trusting, setTrusting] = useState<FolderModule | null>(null);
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
          again. A module of functions only runs sandboxed: it reaches only its own folder, its step's workspace and what its package.json asks for. A module with a connector or provider runs inside
          the app with full access to this PC.
        </p>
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
                    {f.error ? <span className="badge red">{f.error}</span> : f.loaded ? <span className="badge ok">loaded</span> : f.trusted ? <span className="badge">trusted</span> : <span className="badge amber">not trusted</span>}
                  </td>
                  <td className="small mono">
                    {f.provides.join(", ")}
                    {f.access === "full" && <span className="badge amber" title="It provides a connector or provider, which runs inside the app."> full access</span>}
                    {f.access === "sandboxed" && <span className="badge"> sandboxed</span>}
                  </td>
                  <td className="small">
                    <Reach p={f.permissions} />
                  </td>
                  <td>{!f.trusted && <button onClick={() => setTrusting(f)}>Trust…</button>}</td>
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
      {trusting && <Trust f={trusting} onClose={() => setTrusting(null)} onDone={() => (setTrusting(null), void m.reload())} />}
    </div>
  );
}

function Trust({ f, onClose, onDone }: { f: FolderModule; onClose(): void; onDone(): void }) {
  const act = useAction();
  return (
    <Modal title={`Trust ${f.name}?`} onClose={onClose}>
      <p>
        Trusting lets Night Shift load and run this folder's code. If it provides only functions, they run sandboxed with just the access below. If it provides a connector or a provider, that runs
        inside the app with your full permissions. Only trust code you've read or that comes from someone you trust.
      </p>
      <div className="small" data-testid="trust-reach">
        <Reach p={f.permissions} />
      </div>
      <p className="mono small">hash {f.hash}</p>
      <Err error={act.error} />
      <div className="row">
        <span className="grow" />
        <button onClick={onClose}>Cancel</button>
        <button className="primary" disabled={act.busy} onClick={() => void act.run(() => call("module.trust", { name: f.name, hash: f.hash })).then((r) => r && onDone())}>
          Trust and load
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
