import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";
import type { RunSkill } from "../sdk/index.js";

/**
 * Night Shift's own plugin cache: Claude Code plugin marketplaces the owner adds, the plugins
 * installed from them, and their skills, kept under `<home>/plugins/` so any provider can be
 * given them, whatever is installed in the owner's own AI programs.
 *
 * - A marketplace is a git repo (GitHub `owner/name`, or a git address) cloned into
 *   `marketplaces/<name>/`, or a folder on this computer read where it is. Its
 *   `.claude-plugin/marketplace.json` lists the plugins.
 * - A plugin is a folder in the marketplace (a relative `source`) or a git repo of its own
 *   (`github`, `url`, `git-subdir` sources) cloned into `sources/<marketplace>/<plugin>/`, at the
 *   commit the marketplace pins when it pins one.
 * - Only a plugin's skills are used: each run gets a staged copy of the plugin (`staged/<hash>/`)
 *   holding only the skills its step picked and the folders of scripts and references they use; the
 *   plugin's hooks, MCP and LSP servers, agents, commands, programs and settings are left out. Each staged SKILL.md keeps only descriptive front matter (no
 *   `allowed-tools`, `hooks`, `model`…) and its inline `!` commands become plain code, so a skill
 *   can't widen the step's permissions, run hooks or run commands as it loads.
 */

export const MARKETPLACES_KEY = "plugins.marketplaces";
export const INSTALLED_KEY = "plugins.installed";

/** Where a marketplace comes from. */
export type MarketplaceSource = { type: "github"; repo: string; ref?: string } | { type: "git"; url: string; ref?: string } | { type: "directory"; path: string };

export interface Marketplace {
  name: string;
  source: MarketplaceSource;
  /** The commit its clone is at (git sources). */
  commit?: string;
  updatedAt: string;
}

export interface InstalledPlugin {
  /** `plugin@marketplace`. */
  id: string;
  name: string;
  marketplace: string;
  version?: string;
  /** The commit its files are from (git sources). */
  commit?: string;
  installedAt: string;
}

/** One skill of an installed plugin. */
export interface PluginSkill {
  /** `plugin@marketplace:skill`. */
  id: string;
  /** What the AI calls it: `plugin:skill`. */
  name: string;
  /** The skill's own name (its folder in the staged plugin). */
  skill: string;
  plugin: string;
  marketplace: string;
  description: string;
  /** Its folder (holding SKILL.md) in the cache. */
  dir: string;
}

/** A plugin as its marketplace lists it. */
export interface CatalogPlugin {
  id: string;
  name: string;
  description?: string;
  version?: string;
  /** "folder" (in the marketplace), "git", or the source type Night Shift can't fetch. */
  source: string;
  supported: boolean;
  installed: boolean;
}

interface Store {
  setting<T>(key: string, fallback: T): T;
  setSetting(key: string, value: unknown): void;
}

export type Git = (args: string[], cwd?: string) => Promise<string>;

const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
const GITHUB_REPO = /^[A-Za-z0-9][A-Za-z0-9._-]*\/[A-Za-z0-9._-]+$/;

/**
 * The parts of a plugin that Claude Code loads by itself, never staged (names compared in lower
 * case, as Windows finds `Hooks` where it looks for `hooks`).
 */
const NOT_STAGED = new Set([".git", ".claude-plugin", ".mcp.json", ".lsp.json", "settings.json", "settings.local.json", "hooks", "agents", "commands", "output-styles", "monitors", "workflows", "themes", "bin", "skills"]);
/** Folders of files that skills run or read, staged with them. Anything else is staged only when a picked skill names it. */
const SUPPORT = new Set(["scripts", "references", "reference", "assets", "templates", "resources", "shared", "lib", "src", "data", "docs", "examples", "schemas", "prompts", "tools", "utils", "node_modules", "package.json", "requirements.txt", "pyproject.toml"]);
/** Parts of a skill's own folder that would make it a plugin. */
const NOT_IN_SKILL = new Set([".git", ".claude-plugin", ".mcp.json", ".lsp.json"]);

const notStaged = (name: string) => NOT_STAGED.has(name.toLowerCase());

/** Front matter a staged SKILL.md keeps; anything else (allowed-tools, hooks, model, context…) could change what the run may do. */
const SAFE_FRONT_MATTER = new Set(["name", "description", "when_to_use", "argument-hint", "license", "version", "metadata"]);
/** Bumped when staging changes, so older staged copies are made again. */
const STAGE_FORMAT = "3";
/** Folders never hashed or copied from a plugin. */
const NEVER_COPIED = new Set([".git", "node_modules"]);

const GIT_URL = /^(https?:\/\/|ssh:\/\/|git:\/\/|file:\/\/|git@)[^\s]+$/i;
const GIT_REF = /^[A-Za-z0-9][A-Za-z0-9._\/-]{0,199}$/;
const GIT_SHA = /^[0-9a-f]{7,40}$/i;

function checkGit(url: string, ref?: string, sha?: string) {
  if (!GIT_URL.test(url)) throw new Error(`"${url}" isn't a git address Night Shift will fetch (https, ssh, git, file or git@).`);
  if (ref !== undefined && !GIT_REF.test(ref)) throw new Error(`"${ref}" isn't a branch or tag name.`);
  if (sha !== undefined && !GIT_SHA.test(sha)) throw new Error(`"${sha}" isn't a commit id.`);
}

/**
 * A SKILL.md's front matter and the rest. Read more loosely than Claude Code documents (a byte
 * order mark, spaces or blank lines around the `---`), so nothing it might take for front matter is
 * passed over. `yaml` is undefined when there is none.
 */
function splitFront(text: string): { yaml?: string; body: string } {
  const t = text.replace(/^[\s\uFEFF]+(?=---)|^\uFEFF/, "");
  const m = /^---[ \t]*\r?\n(?:([\s\S]*?)\r?\n)?---[ \t]*(?:\r?\n|$)/.exec(t);
  return m ? { yaml: m[1] ?? "", body: t.slice(m[0].length) } : { body: t };
}

/** The fields of a front matter, or none when it doesn't parse. */
function frontFields(yaml: string | undefined): Record<string, unknown> {
  try {
    const y: unknown = parseYaml(yaml ?? "");
    return y && typeof y === "object" && !Array.isArray(y) ? (y as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** Turns inline commands into plain code, again and again until none is left (taking one out can make another). */
function plainCommands(text: string): string {
  for (;;) {
    const next = text.replace(/(`{3,}|~{3,})[ \t]*!+/g, "$1").replace(/!+(?=`)/g, "");
    if (next === text) return text;
    text = next;
  }
}

/**
 * Rewrites a staged SKILL.md: only descriptive front matter (none of it when it doesn't parse), and
 * inline commands (`` !`cmd` ``, ```` ```! ```` blocks) turned into plain code the AI can read but
 * that doesn't run as it loads.
 */
export function sanitizeSkill(file: string) {
  const { yaml, body } = splitFront(fs.readFileSync(file, "utf8"));
  const kept = Object.fromEntries(Object.entries(frontFields(yaml)).filter(([k]) => SAFE_FRONT_MATTER.has(k)));
  // A body that starts with `---` gets ours before it, so it can't be read as front matter itself.
  const front = Object.keys(kept).length ? `---\n${stringifyYaml(kept).trimEnd()}\n---\n` : /^\s*---/.test(body) ? "---\n{}\n---\n" : "";
  fs.writeFileSync(file, plainCommands(front + body));
}

/** Sanitizes every SKILL.md in a staged copy, whatever the case of its name and however deep. */
function sanitizeAll(dir: string) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) sanitizeAll(full);
    else if (e.name.toLowerCase() === "skill.md") sanitizeSkill(full);
  }
}

/** The text of a skill's own files, to see which of its plugin's other files it names. */
function skillText(dir: string): string {
  let out = "";
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, e.name);
      if (e.isDirectory()) {
        if (!NEVER_COPIED.has(e.name)) walk(full);
      } else if (e.isFile() && fs.statSync(full).size < 512 * 1024) out += `${fs.readFileSync(full, "utf8")}\n`;
    }
  };
  walk(dir);
  return out;
}

/** The top-level names a skill's files point at in its plugin: `${CLAUDE_PLUGIN_ROOT}/name` or `../name`. */
function namedByText(text: string): Set<string> {
  return new Set([...text.matchAll(/(?:CLAUDE_PLUGIN_ROOT\}?["']?[\\/]+|(?:\.\.[\\/]+)+)([A-Za-z0-9_.-]+)/g)].map((m) => m[1]!.toLowerCase()));
}

/** A quick fingerprint of a folder (paths, sizes, change times), skipping .git and node_modules. */
function fingerprint(dir: string): string {
  const h = createHash("sha256");
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
      if (NEVER_COPIED.has(e.name)) continue;
      const full = path.join(d, e.name);
      if (e.isDirectory()) walk(full);
      else if (e.isFile()) {
        const st = fs.statSync(full);
        h.update(`${path.relative(dir, full).replaceAll("\\", "/")}\0${st.size}\0${st.mtimeMs}\0`);
      }
    }
  };
  walk(dir);
  return h.digest("hex");
}

const defaultGit: Git = (args, cwd) =>
  new Promise((resolve, reject) => {
    execFile("git", args, { cwd, windowsHide: true, maxBuffer: 16 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } }, (err, stdout, stderr) => {
      if (err) reject(new Error(`git ${args[0]} failed: ${String(stderr || err.message).trim().slice(0, 400)}`));
      else resolve(String(stdout).trim());
    });
  });

/** What the owner typed (owner/name, a git address or a folder) as a marketplace source. */
export function parseSource(s: string): MarketplaceSource {
  const t = s.trim();
  if (!t) throw new Error("Give a GitHub repo (owner/name), a git address or a folder.");
  const [base, ref] = t.split("#", 2) as [string, string | undefined];
  if (/^(https?:\/\/|git@|ssh:\/\/|git:\/\/)/i.test(base)) {
    const gh = base.match(/^https?:\/\/github\.com\/([^/]+\/[^/#]+?)(?:\.git)?\/?$/i);
    if (gh) return { type: "github", repo: gh[1]!, ...(ref ? { ref } : {}) };
    return { type: "git", url: base, ...(ref ? { ref } : {}) };
  }
  if (path.isAbsolute(t) || t.startsWith(".") || fs.existsSync(t)) {
    const p = path.resolve(t);
    if (!fs.existsSync(p)) throw new Error(`There's no folder ${p}.`);
    return { type: "directory", path: p };
  }
  if (GITHUB_REPO.test(base)) return { type: "github", repo: base, ...(ref ? { ref } : {}) };
  throw new Error(`"${t}" isn't a GitHub repo (owner/name), a git address or a folder.`);
}

/** `child` inside `root`, or an error: a marketplace or plugin can't point outside its own folder. */
function inside(root: string, child: string, what: string): string {
  const full = path.resolve(root, child);
  const rel = path.relative(root, full);
  if (rel.startsWith("..") || path.isAbsolute(rel)) throw new Error(`${what} points outside its folder (${child}).`);
  return full;
}

function readJson(file: string): any {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw new Error(`Couldn't read ${file}: ${(e as Error).message}`);
  }
}

/** A SKILL.md's frontmatter (name, description), if it has any. */
export function skillMeta(file: string): { name?: string; description?: string } {
  const y = frontFields(splitFront(fs.readFileSync(file, "utf8")).yaml);
  return { name: typeof y.name === "string" ? y.name : undefined, description: typeof y.description === "string" ? y.description : undefined };
}

/**
 * A plugin folder's skills: `skills/*` (each with a SKILL.md), plus the paths its marketplace entry
 * or plugin.json lists in `skills` (a skill folder, or a folder of them).
 */
export function scanSkills(pluginDir: string, extra: unknown): { skill: string; description: string; dir: string }[] {
  const manifest = readJson(path.join(pluginDir, ".claude-plugin", "plugin.json")) ?? {};
  const listed = [extra, manifest.skills].flatMap((v) => (typeof v === "string" ? [v] : Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []));
  const roots = [...new Set(["skills", ...listed])];
  const out = new Map<string, { skill: string; description: string; dir: string }>();
  const add = (dir: string) => {
    const meta = skillMeta(path.join(dir, "SKILL.md"));
    const skill = meta.name && NAME.test(meta.name) ? meta.name : path.basename(dir);
    if (!NAME.test(skill) || out.has(skill)) return;
    out.set(skill, { skill, description: (meta.description ?? "").trim(), dir });
  };
  for (const r of roots) {
    const root = inside(pluginDir, r, "A skills path");
    if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) continue;
    if (fs.existsSync(path.join(root, "SKILL.md"))) {
      add(root);
      continue;
    }
    for (const e of fs.readdirSync(root, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (e.isDirectory() && fs.existsSync(path.join(root, e.name, "SKILL.md"))) add(path.join(root, e.name));
    }
  }
  return [...out.values()];
}

function copyTree(from: string, to: string, skip?: (name: string) => boolean) {
  fs.mkdirSync(to, { recursive: true });
  for (const e of fs.readdirSync(from, { withFileTypes: true })) {
    if (skip?.(e.name)) continue;
    const a = path.join(from, e.name);
    const b = path.join(to, e.name);
    if (e.isDirectory()) copyTree(a, b, (n) => NEVER_COPIED.has(n));
    else if (e.isFile()) fs.copyFileSync(a, b);
  }
}

export class PluginCache {
  readonly dir: string;

  constructor(
    home: string,
    private readonly store: Store,
    private readonly git: Git = defaultGit,
    private readonly now: () => Date = () => new Date(),
  ) {
    this.dir = path.join(home, "plugins");
  }

  marketplaces(): Marketplace[] {
    return this.store.setting<Marketplace[]>(MARKETPLACES_KEY, []);
  }

  installed(): InstalledPlugin[] {
    return this.store.setting<InstalledPlugin[]>(INSTALLED_KEY, []);
  }

  private saveMarketplaces(m: Marketplace[]) {
    this.store.setSetting(MARKETPLACES_KEY, m);
  }

  private saveInstalled(p: InstalledPlugin[]) {
    this.store.setSetting(INSTALLED_KEY, p);
  }

  /** A marketplace's folder: its clone, or the owner's folder. */
  marketplaceDir(m: Marketplace): string {
    return m.source.type === "directory" ? m.source.path : path.join(this.dir, "marketplaces", m.name);
  }

  private manifest(dir: string): { name: string; plugins: any[] } {
    const j = readJson(path.join(dir, ".claude-plugin", "marketplace.json"));
    if (!j) throw new Error(`${dir} has no .claude-plugin/marketplace.json, so it isn't a plugin marketplace.`);
    if (typeof j.name !== "string" || !NAME.test(j.name)) throw new Error(`The marketplace's name ("${j.name}") isn't usable: letters, digits, dots, dashes and underscores.`);
    return { name: j.name, plugins: Array.isArray(j.plugins) ? j.plugins.filter((p: any) => p && typeof p.name === "string" && NAME.test(p.name)) : [] };
  }

  private async clone(url: string, into: string, ref?: string, sha?: string): Promise<string> {
    checkGit(url, ref, sha);
    fs.rmSync(into, { recursive: true, force: true });
    fs.mkdirSync(path.dirname(into), { recursive: true });
    await this.git(["clone", "--quiet", ...(ref && !sha ? ["--branch", ref] : []), "--", url, into]);
    if (sha) await this.git(["-c", "advice.detachedHead=false", "checkout", "--quiet", sha, "--"], into);
    return this.git(["rev-parse", "HEAD"], into);
  }

  private gitUrl(s: MarketplaceSource): string {
    return s.type === "github" ? `https://github.com/${s.repo}.git` : s.type === "git" ? s.url : s.path;
  }

  /** Adds a marketplace (cloning it) and returns it. */
  async addMarketplace(source: string | MarketplaceSource): Promise<Marketplace> {
    const src = typeof source === "string" ? parseSource(source) : source;
    let name: string;
    let commit: string | undefined;
    if (src.type === "directory") {
      name = this.manifest(src.path).name;
    } else {
      const tmp = path.join(this.dir, "marketplaces", `.adding-${process.pid}-${Date.now()}`);
      try {
        commit = await this.clone(this.gitUrl(src), tmp, src.ref);
        name = this.manifest(tmp).name;
        if (this.marketplaces().some((m) => m.name === name)) throw new Error(`A marketplace named ${name} is already added.`);
        const dest = path.join(this.dir, "marketplaces", name);
        fs.rmSync(dest, { recursive: true, force: true });
        fs.renameSync(tmp, dest);
      } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
      }
    }
    const list = this.marketplaces();
    if (list.some((m) => m.name === name)) throw new Error(`A marketplace named ${name} is already added.`);
    const m: Marketplace = { name, source: src, ...(commit ? { commit } : {}), updatedAt: this.now().toISOString() };
    this.saveMarketplaces([...list, m]);
    return m;
  }

  /**
   * Fetches a marketplace again (all of them when no name is given), then each of its installed
   * plugins at the commit it now pins.
   */
  async update(name?: string): Promise<{ marketplace: string; commit?: string; plugins: string[] }[]> {
    const list = this.marketplaces();
    const which = name ? list.filter((m) => m.name === name) : list;
    if (name && !which.length) throw new Error(`No marketplace named ${name}.`);
    const out: { marketplace: string; commit?: string; plugins: string[] }[] = [];
    for (const m of which) {
      if (m.source.type !== "directory") {
        const dir = this.marketplaceDir(m);
        m.commit = await this.clone(this.gitUrl(m.source), `${dir}.new`, m.source.ref);
        fs.rmSync(dir, { recursive: true, force: true });
        fs.renameSync(`${dir}.new`, dir);
      }
      m.updatedAt = this.now().toISOString();
      this.saveMarketplaces(list);
      const plugins: string[] = [];
      for (const p of this.installed().filter((x) => x.marketplace === m.name)) {
        await this.install(p.id);
        plugins.push(p.id);
      }
      out.push({ marketplace: m.name, ...(m.commit ? { commit: m.commit } : {}), plugins });
    }
    return out;
  }

  /** Removes a marketplace and the plugins installed from it. */
  removeMarketplace(name: string): { removed: boolean; plugins: string[] } {
    const list = this.marketplaces();
    const m = list.find((x) => x.name === name);
    if (!m) return { removed: false, plugins: [] };
    const plugins = this.installed().filter((p) => p.marketplace === name);
    this.saveInstalled(this.installed().filter((p) => p.marketplace !== name));
    this.saveMarketplaces(list.filter((x) => x.name !== name));
    if (m.source.type !== "directory") fs.rmSync(this.marketplaceDir(m), { recursive: true, force: true });
    fs.rmSync(path.join(this.dir, "sources", name), { recursive: true, force: true });
    return { removed: true, plugins: plugins.map((p) => p.id) };
  }

  /** Every plugin each marketplace lists, and whether it's installed. */
  catalog(): { marketplace: Marketplace; plugins: CatalogPlugin[]; error?: string }[] {
    const inst = new Set(this.installed().map((p) => p.id));
    return this.marketplaces().map((m) => {
      try {
        const man = this.manifest(this.marketplaceDir(m));
        return {
          marketplace: m,
          plugins: man.plugins.map((p) => {
            const kind = sourceKind(p.source);
            const id = `${p.name}@${m.name}`;
            return { id, name: p.name, ...(typeof p.description === "string" ? { description: p.description } : {}), ...(typeof p.version === "string" ? { version: p.version } : {}), source: kind, supported: kind === "folder" || kind === "git", installed: inst.has(id) };
          }),
        };
      } catch (e) {
        return { marketplace: m, plugins: [], error: (e as Error).message };
      }
    });
  }

  /** The folder an installed plugin's files are in. */
  pluginDir(p: InstalledPlugin): string {
    const m = this.marketplaces().find((x) => x.name === p.marketplace);
    if (!m) throw new Error(`The marketplace ${p.marketplace} of ${p.id} isn't added any more.`);
    const entry = this.entry(m, p.name);
    const s = entry.source;
    if (typeof s === "string") return inside(this.marketplaceDir(m), s, `${p.id}'s source`);
    const root = path.join(this.dir, "sources", m.name, p.name);
    return s?.source === "git-subdir" && typeof s.path === "string" ? inside(root, s.path, `${p.id}'s source`) : root;
  }

  private entry(m: Marketplace, plugin: string): any {
    const e = this.manifest(this.marketplaceDir(m)).plugins.find((p) => p.name === plugin);
    if (!e) throw new Error(`The marketplace ${m.name} has no plugin named ${plugin}.`);
    return e;
  }

  /** Installs (or reinstalls) `plugin@marketplace`, fetching its files when they're in a repo of their own. */
  async install(id: string): Promise<InstalledPlugin & { skills: string[] }> {
    const [name, mname] = id.split("@") as [string, string | undefined];
    if (!name || !mname) throw new Error(`Write a plugin as plugin@marketplace (e.g. sdlc@my-marketplace).`);
    const m = this.marketplaces().find((x) => x.name === mname);
    if (!m) throw new Error(`No marketplace named ${mname}. Add it first.`);
    const e = this.entry(m, name);
    const kind = sourceKind(e.source);
    let commit = m.commit;
    if (kind === "git") {
      const s = e.source;
      if (s.source === "github" && (typeof s.repo !== "string" || !GITHUB_REPO.test(s.repo))) throw new Error(`${id}'s source names no GitHub repo (owner/name).`);
      const url = s.source === "github" ? `https://github.com/${s.repo}.git` : s.url;
      if (typeof url !== "string" || !url) throw new Error(`${id}'s source has no repo address.`);
      commit = await this.clone(url, path.join(this.dir, "sources", m.name, name), typeof s.ref === "string" ? s.ref : undefined, typeof s.sha === "string" ? s.sha : undefined);
    } else if (kind !== "folder") {
      throw new Error(`${id} comes from a "${kind}" source, which Night Shift can't fetch yet.`);
    }
    const p: InstalledPlugin = { id: `${name}@${mname}`, name, marketplace: mname, ...(typeof e.version === "string" ? { version: e.version } : {}), ...(commit ? { commit } : {}), installedAt: this.now().toISOString() };
    const dir = this.pluginDir(p);
    if (!fs.existsSync(dir)) throw new Error(`${id}'s folder (${dir}) doesn't exist.`);
    const skills = scanSkills(dir, e.skills);
    this.saveInstalled([...this.installed().filter((x) => x.id !== p.id), p]);
    return { ...p, skills: skills.map((s) => s.skill) };
  }

  uninstall(id: string): { removed: boolean } {
    const list = this.installed();
    const p = list.find((x) => x.id === id);
    if (!p) return { removed: false };
    this.saveInstalled(list.filter((x) => x.id !== id));
    fs.rmSync(path.join(this.dir, "sources", p.marketplace, p.name), { recursive: true, force: true });
    return { removed: true };
  }

  /** Every installed plugin's skills. A plugin whose files can't be read is listed in `errors`. */
  skills(): { skills: PluginSkill[]; errors: { plugin: string; error: string }[] } {
    const skills: PluginSkill[] = [];
    const errors: { plugin: string; error: string }[] = [];
    for (const p of this.installed()) {
      try {
        const m = this.marketplaces().find((x) => x.name === p.marketplace);
        const dir = this.pluginDir(p);
        const extra = m ? this.entry(m, p.name).skills : undefined;
        for (const s of scanSkills(dir, extra)) skills.push({ id: `${p.id}:${s.skill}`, name: `${p.name}:${s.skill}`, skill: s.skill, plugin: p.name, marketplace: p.marketplace, description: s.description, dir: s.dir });
      } catch (e) {
        errors.push({ plugin: p.id, error: (e as Error).message });
      }
    }
    return { skills, errors };
  }

  /**
   * The skills a step picks: `all`, `plugin@marketplace`, `plugin@marketplace:skill`, or (when
   * only one installed plugin has that name) `plugin` and `plugin:skill`.
   */
  resolve(picks: string[]): { skills: PluginSkill[]; missing: string[] } {
    const { skills: all } = this.skills();
    const out = new Map<string, PluginSkill>();
    const missing: string[] = [];
    for (const raw of picks) {
      const pick = raw.trim();
      if (pick === "all") {
        for (const s of all) out.set(s.id, s);
        continue;
      }
      const [pluginPart, skill] = pick.split(":", 2) as [string, string | undefined];
      const [plugin, market] = pluginPart.split("@", 2) as [string, string | undefined];
      const owners = new Set(all.filter((s) => s.plugin === plugin && (!market || s.marketplace === market)).map((s) => s.marketplace));
      const found = owners.size === 1 ? all.filter((s) => s.plugin === plugin && owners.has(s.marketplace) && (!skill || s.skill === skill)) : [];
      if (!found.length) missing.push(owners.size > 1 ? `${pick} (more than one marketplace has a plugin ${plugin}: add @marketplace)` : pick);
      for (const s of found) out.set(s.id, s);
    }
    return { skills: [...out.values()], missing };
  }

  /**
   * Staged copies of the plugins these skills come from, each holding only these skills: what a
   * run is given. The same skills and files reuse the same copy.
   */
  stage(skills: PluginSkill[]): RunSkill[] {
    const byPlugin = new Map<string, PluginSkill[]>();
    for (const s of skills) byPlugin.set(`${s.plugin}@${s.marketplace}`, [...(byPlugin.get(`${s.plugin}@${s.marketplace}`) ?? []), s]);
    const out: RunSkill[] = [];
    for (const [id, list] of byPlugin) {
      const p = this.installed().find((x) => x.id === id);
      if (!p) throw new Error(`${id} isn't installed.`);
      const src = this.pluginDir(p);
      const picked = [...list].sort((a, b) => a.skill.localeCompare(b.skill));
      const skillDirs = new Set(picked.map((s) => path.resolve(s.dir)));
      const h = createHash("sha256").update(STAGE_FORMAT).update("\0").update(id).update("\0").update(fingerprint(src)).update("\0").update(picked.map((s) => s.skill).join(",")).digest("hex").slice(0, 16);
      const root = path.join(this.dir, "staged", h, p.name);
      if (!fs.existsSync(path.join(root, ".claude-plugin", "plugin.json"))) {
        const tmp = `${root}.tmp-${process.pid}`;
        fs.rmSync(tmp, { recursive: true, force: true });
        // The plugin's other files its skills run or read: the usual folders, and what the picked skills name.
        const named = new Set(picked.flatMap((s) => [...namedByText(skillText(s.dir))]));
        copyTree(src, tmp, (n) => notStaged(n) || !(SUPPORT.has(n.toLowerCase()) || named.has(n.toLowerCase())));
        for (const s of picked) {
          // A listed skill folder outside skills/ was copied with the rest; it moves under skills/.
          const rel = path.relative(src, s.dir);
          const top = rel.split(/[\\/]/)[0]!;
          if (rel && !notStaged(top) && !rel.startsWith("..")) fs.rmSync(path.join(tmp, top), { recursive: true, force: true });
          copyTree(s.dir, path.join(tmp, "skills", s.skill), rel ? (n) => NOT_IN_SKILL.has(n.toLowerCase()) : notStaged);
        }
        // Folders other listed skills came from aren't staged either.
        for (const s of this.skills().skills.filter((x) => x.plugin === p.name && x.marketplace === p.marketplace && !skillDirs.has(path.resolve(x.dir)))) {
          const rel = path.relative(src, s.dir);
          const top = rel.split(/[\\/]/)[0]!;
          if (rel && !rel.startsWith("..") && !notStaged(top)) fs.rmSync(path.join(tmp, top), { recursive: true, force: true });
        }
        sanitizeAll(tmp);
        fs.mkdirSync(path.join(tmp, ".claude-plugin"), { recursive: true });
        fs.writeFileSync(path.join(tmp, ".claude-plugin", "plugin.json"), JSON.stringify({ name: p.name, ...(p.version ? { version: p.version } : {}) }, null, 2));
        fs.rmSync(root, { recursive: true, force: true });
        fs.mkdirSync(path.dirname(root), { recursive: true });
        fs.renameSync(tmp, root);
      }
      for (const s of picked) out.push({ id: s.id, name: s.name, description: s.description, dir: path.join(root, "skills", s.skill), pluginDir: root });
    }
    return out;
  }
}

function sourceKind(s: unknown): string {
  if (typeof s === "string") return "folder";
  const t = (s as { source?: unknown } | null)?.source;
  if (t === "github" || t === "url" || t === "git-subdir") return "git";
  return typeof t === "string" ? t : "unknown";
}
