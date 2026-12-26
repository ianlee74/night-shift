import { useState } from "react";
import { ConfirmDialog, Err, Loading } from "../../components";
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
          <input className="mono grow" aria-label="Marketplace to add" value={source} placeholder="anthropics/claude-plugins-official" onChange={(e) => setSource(e.target.value)} />
          <button className="primary" disabled={add.busy || !source.trim()} onClick={() => void add.attempt(() => call("plugin.marketplace-add", { source: source.trim() })).then((r) => r.ok && (setSource(""), void list.reload()))}>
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
  /** What's about to be taken away: a plugin, or the whole marketplace. */
  const [removing, setRemoving] = useState<CatalogPlugin | "marketplace" | null>(null);
  const remove = async () => {
    const r = await act.attempt(() => (removing === "marketplace" ? call("plugin.marketplace-remove", { name: m.name }) : call("plugin.uninstall", { id: (removing as CatalogPlugin).id })));
    if (!r.ok) return;
    setRemoving(null);
    onChange();
  };
  const installed = m.plugins.filter((p) => p.installed);
  const shown = all ? m.plugins : installed;
  return (
    <section className="card" data-testid={`marketplace-${m.name}`}>
      <div className="row">
        <h2 style={{ margin: 0 }}>{m.name}</h2>
        <span className="dim small mono">{sourceText(m.source)}</span>
        {m.commit && <span className="dim small mono">at {m.commit.slice(0, 12)}</span>}
        <span className="grow" />
        <button disabled={act.busy} onClick={() => void act.attempt(() => call("plugin.marketplace-update", { name: m.name })).then((r) => r.ok && onChange())}>
          Update
        </button>
        <button
          disabled={act.busy}
          onClick={() => setRemoving("marketplace")}
        >
          Remove…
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
                      <button disabled={act.busy} onClick={() => setRemoving(p)} data-testid={`plugin-uninstall-${p.id}`}>
                        Uninstall…
                      </button>
                    ) : p.supported ? (
                      <button className="primary" disabled={act.busy} onClick={() => void act.attempt(() => call("plugin.install", { id: p.id })).then((r) => r.ok && onChange())}>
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
      {removing && (
        <ConfirmDialog
          title={removing === "marketplace" ? `Remove ${m.name}?` : `Uninstall ${removing.name}?`}
          confirm={removing === "marketplace" ? "Remove" : "Uninstall"}
          busy={act.busy}
          error={act.error}
          onConfirm={() => void remove()}
          onClose={() => setRemoving(null)}
          testId="plugin-remove"
        >
          <p>
            {removing === "marketplace" && installed.length > 0 && `Its ${installed.length} installed plugin${installed.length === 1 ? " is" : "s are"} uninstalled too. `}
            Night Shift's copy is deleted. Steps that use its skills fail their check until you install it again.
          </p>
        </ConfirmDialog>
      )}
    </section>
  );
}
