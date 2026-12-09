import { useState } from "react";
import { Err, Loading } from "../../components";
import { call, useAction, useCall } from "../../lib";
import "./settings.css";

/**
 * Plugins: Claude Code plugin marketplaces added to Night Shift's own plugin cache, the plugins
 * installed from them, and their skills, which agent steps pick under Skills it may use.
 */

interface CatalogPlugin {
  id: string;
  name: string;
  description?: string;
  version?: string;
  source: string;
  supported: boolean;
  installed: boolean;
}
interface MarketplaceRow {
  name: string;
  source: { type: "github"; repo: string; ref?: string } | { type: "git"; url: string; ref?: string } | { type: "directory"; path: string };
  commit?: string;
  updatedAt: string;
  plugins: CatalogPlugin[];
  error?: string;
}
interface SkillRow {
  id: string;
  name: string;
  plugin: string;
  marketplace: string;
  description: string;
}
interface PluginList {
  dir: string;
  marketplaces: MarketplaceRow[];
  skills: SkillRow[];
  errors: { plugin: string; error: string }[];
}

const sourceText = (s: MarketplaceRow["source"]) => (s.type === "github" ? s.repo : s.type === "git" ? s.url : s.path) + ("ref" in s && s.ref ? `#${s.ref}` : "");

export function PluginsTab() {
  const list = useCall<PluginList>("plugin.list");
  const [source, setSource] = useState("");
  const add = useAction();
  if (list.error) return <Err error={list.error} />;
  if (!list.data) return <Loading />;
  const d = list.data;
  return (
    <div className="stack">
      <section className="card">
        <h2>Add a marketplace</h2>
        <p className="dim small">
          A Claude Code plugin marketplace: a GitHub repo (<span className="mono">owner/name</span>), a git address (add <span className="mono">#branch</span> for one branch or tag) or a folder on
          this computer. Night Shift keeps its own copy in <span className="mono">{d.dir}</span>, so any agent step can use the skills you install, whatever is installed in your own Claude Code.
          A plugin's skills are instructions and scripts the AI may follow and run, so only add marketplaces you trust.
        </p>
        <div className="row">
          <input className="mono grow" value={source} placeholder="anthropics/claude-plugins-official" onChange={(e) => setSource(e.target.value)} />
          <button className="primary" disabled={add.busy || !source.trim()} onClick={() => void add.run(() => call("plugin.marketplace-add", { source: source.trim() })).then((r) => r && (setSource(""), void list.reload()))}>
            {add.busy ? "Adding…" : "Add"}
          </button>
        </div>
        <Err error={add.error} />
      </section>
      {d.marketplaces.map((m) => (
        <Marketplace key={m.name} m={m} skills={d.skills} onChange={() => void list.reload()} />
      ))}
      {d.errors.map((x) => (
        <p key={x.plugin} className="bad">
          {x.plugin}: {x.error}
        </p>
      ))}
    </div>
  );
}

function Marketplace({ m, skills, onChange }: { m: MarketplaceRow; skills: SkillRow[]; onChange(): void }) {
  const act = useAction();
  const [all, setAll] = useState(false);
  const installed = m.plugins.filter((p) => p.installed);
  const shown = all ? m.plugins : installed;
  return (
    <section className="card" data-testid={`marketplace-${m.name}`}>
      <div className="row">
        <h2 style={{ margin: 0 }}>{m.name}</h2>
        <span className="dim small mono">{sourceText(m.source)}</span>
        {m.commit && <span className="dim small mono">at {m.commit.slice(0, 12)}</span>}
        <span className="grow" />
        <button disabled={act.busy} onClick={() => void act.run(() => call("plugin.marketplace-update", { name: m.name })).then((r) => r && onChange())}>
          Update
        </button>
        <button
          disabled={act.busy}
          onClick={() => {
            if (window.confirm(`Remove ${m.name} and uninstall its ${installed.length} installed plugin${installed.length === 1 ? "" : "s"}? Steps that use their skills will fail their check.`))
              void act.run(() => call("plugin.marketplace-remove", { name: m.name })).then((r) => r && onChange());
          }}
        >
          Remove
        </button>
      </div>
      <Err error={m.error ?? act.error} />
      <p className="dim small">
        {installed.length} of {m.plugins.length} plugin{m.plugins.length === 1 ? "" : "s"} installed.{" "}
        <button className="ghost small" onClick={() => setAll(!all)}>
          {all ? "Show installed only" : "Show all plugins"}
        </button>
      </p>
      {shown.length > 0 && (
        <table className="list">
          <thead>
            <tr>
              <th>Plugin</th>
              <th>Skills</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {shown.map((p) => {
              const own = skills.filter((s) => s.plugin === p.name && s.marketplace === m.name);
              return (
                <tr key={p.id}>
                  <td>
                    <span className="mono">{p.name}</span>
                    {p.version && <span className="dim small"> {p.version}</span>}
                    {p.description && <div className="dim small">{p.description.length > 200 ? `${p.description.slice(0, 197)}...` : p.description}</div>}
                  </td>
                  <td className="small mono">{p.installed ? own.map((s) => <div key={s.id} title={s.description}>{s.name}</div>) : null}</td>
                  <td>
                    {p.installed ? (
                      <button disabled={act.busy} onClick={() => void act.run(() => call("plugin.uninstall", { id: p.id })).then((r) => r && onChange())}>
                        Uninstall
                      </button>
                    ) : p.supported ? (
                      <button className="primary" disabled={act.busy} onClick={() => void act.run(() => call("plugin.install", { id: p.id })).then((r) => r && onChange())}>
                        Install
                      </button>
                    ) : (
                      <span className="dim small">Can't fetch a {p.source} source yet</span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </section>
  );
}
