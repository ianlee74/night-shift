import { stringify as stringifyYaml } from "yaml";
import { connectionsOf } from "../shared/workspace.js";
import type { PipelineConfig } from "./graph.js";
import type { Registry } from "./modules.js";
import { exportable } from "./samples.js";
import { iconExt } from "./project-icon.js";
import { programOf } from "../shared/program.js";
import type { Store } from "./store.js";
import { ExportRefused, scanSecrets } from "./secret-scan.js";
import { FILE_FORMAT, fileFormatProblem, upgradeFile } from "./template-upgrade.js";

/**
 * Exporting a whole project to a zip and importing it elsewhere. The zip holds `project.yaml` and its
 * related files (for now the icon, named by `project.icon`). The YAML is a
 * `nightShift: 3` document with `kind: project`: the project's settings, the pipelines picked, the
 * connections and presets they use, and the NAMES of the secrets (never their values). Values that
 * only make sense on one computer (folders, checkouts, program paths) are left out and listed in
 * `needs`, so the importer is asked for their own. Everything here is pure.
 */

export { ExportRefused, scanSecrets };

/** Connection settings that only make sense on one computer, by connector type. */
export const MACHINE_KEYS: Record<string, string[]> = {
  folder: ["dir"],
  mcp: ["cwd", "command", "args"],
  script: ["command"],
};

export type NeedKind = "checkout" | "folder" | "command" | "args";

/** A value the export left out, and where it goes: `project.workspace.repos[0].path` or `connector:<id>.config.<key>`. */
export interface Need {
  at: string;
  kind: NeedKind;
  repo?: string;
  connector?: string;
}

export interface SecretName {
  scope: string;
  id: string;
  name: string;
}

const KEY_KIND: Record<string, NeedKind> = { dir: "folder", cwd: "folder", command: "command", args: "args" };

const clone = <T>(v: T): T => (v === undefined ? v : (JSON.parse(JSON.stringify(v)) as T));
const isObj = (v: unknown): v is Record<string, any> => !!v && typeof v === "object" && !Array.isArray(v);
const filled = (v: unknown) => (Array.isArray(v) ? v.length > 0 : typeof v === "string" ? v.trim() !== "" : v !== undefined && v !== null);

export interface ExportResult {
  doc: Record<string, any>;
  yaml: string;
  secrets: SecretName[];
  needs: Need[];
  connectors: { id: string; name: string; type: string }[];
  pipelines: { id: string; name: string }[];
  /** Related files for the zip, besides project.yaml. */
  files: { name: string; data: Uint8Array }[];
  icon: boolean;
}

/** A project, the pipelines picked, and what they use, as a project file. Throws ExportRefused if anything looks like a secret. */
export function exportProject(
  s: Pick<Store, "getConfig">,
  registry: Registry,
  saved: string[],
  project: Record<string, any>,
  pipelines: Record<string, any>[],
  versions: Record<string, string>,
  budgets: Record<string, any>[],
  now: () => Date = () => new Date(),
  icon?: { mime: string; bytes: Uint8Array },
): ExportResult {
  const needs: Need[] = [];
  const files: { name: string; data: Uint8Array }[] = [];
  const proj: Record<string, any> = { id: project.id, name: project.name, ...(project.description ? { description: project.description } : {}) };
  if (icon) {
    const name = `icon.${iconExt(icon.mime)}`;
    proj.icon = name;
    files.push({ name, data: icon.bytes });
  }
  const ws = project.workspace ? clone(project.workspace) : undefined;
  if (ws) {
    ws.repos?.forEach((r: any, i: number) => {
      if (filled(r.path)) needs.push({ at: `project.workspace.repos[${i}].path`, kind: "checkout", repo: r.repo, connector: r.connector });
      delete r.path;
    });
    ws.folders?.forEach((f: any, i: number) => {
      needs.push({ at: `project.workspace.folders[${i}].path`, kind: "folder" });
      f.path = "";
    });
    if (ws.worktrees && "folder" in ws.worktrees) {
      if (filled(ws.worktrees.folder)) needs.push({ at: "project.workspace.worktrees.folder", kind: "folder" });
      delete ws.worktrees.folder;
    }
    // AI accounts are this computer's: an empty list means any, as the importer's jobs choose.
    ws.providers = [];
    proj.workspace = ws;
  }

  const ids = new Set<string>();
  for (const p of pipelines) for (const c of connectionsOf(p as any)) ids.add(c);
  for (const c of ws?.connectors ?? []) ids.add(c);
  for (const r of ws?.repos ?? []) ids.add(r.connector);
  const connectors: any[] = [];
  for (const id of ids) {
    const c = s.getConfig("connector", id);
    if (!c) continue;
    const config = clone(c.config ?? {}) as any;
    if (isObj(config))
      for (const key of MACHINE_KEYS[c.type] ?? []) {
        if (filled(config[key])) needs.push({ at: `connector:${c.id}.config.${key}`, kind: KEY_KIND[key] ?? "folder" });
        delete config[key];
      }
    connectors.push({ id: c.id, name: c.name, type: c.type, config, enabled: c.enabled });
  }

  const secrets: SecretName[] = [];
  for (const c of connectors) {
    const prefix = `connector:${c.id}:`;
    for (const name of new Set([...(registry.connectors.get(c.type)?.secrets ?? []), ...saved.filter((n) => n.startsWith(prefix)).map((n) => n.slice(prefix.length))])) secrets.push({ scope: "connector", id: c.id, name });
  }
  const pp = `project:${project.id}:`;
  for (const n of [...new Set(saved.filter((x) => x.startsWith(pp)).map((x) => x.slice(pp.length)))].sort()) secrets.push({ scope: "project", id: project.id, name: n });

  const presetIds = new Set(pipelines.flatMap((p) => (p.steps ?? []).map((st: any) => st.preset?.id).filter((x: unknown): x is string => !!x)));
  const presets = [...presetIds].map((id) => s.getConfig("preset", id)).filter((x) => !!x);
  const outPipelines = pipelines.map((p) => ({ ...clone(exportable(p as { origin?: NonNullable<PipelineConfig["origin"]> })), running: false, project: project.id }));
  const ownBudgets = budgets.filter((b) => b.scope === "project" && b.target === project.id);

  const doc = {
    nightShift: FILE_FORMAT,
    kind: "project",
    exportedAt: now().toISOString(),
    project: proj,
    connectors,
    presets,
    pipelines: outPipelines,
    versions,
    budgets: ownBudgets,
    secrets,
    needs,
  };
  const hits = scanSecrets({ ...doc, secrets: undefined });
  if (hits.length) throw new ExportRefused(hits);
  return {
    doc,
    yaml: stringifyYaml(doc),
    secrets,
    needs,
    connectors: connectors.map((c) => ({ id: c.id, name: c.name, type: c.type })),
    pipelines: pipelines.map((p) => ({ id: p.id, name: p.name })),
    files,
    icon: !!icon,
  };
}

// ───────────────────────── matching ─────────────────────────

/** What makes two connections of a type "the same account", or null when only the type can tell. */
export function matchKey(type: string, config: unknown): string | null {
  const c = isObj(config) ? config : {};
  const str = (v: unknown) => (typeof v === "string" ? v.trim().toLowerCase() : "");
  const join = (...p: unknown[]) => {
    const parts = p.map(str);
    return parts.some((x) => !x) ? null : parts.join(" ");
  };
  switch (type) {
    case "github": {
      const t = str(c.token) || "gh";
      return t === "app" ? `app ${str(c.appId)}`.trim() : t;
    }
    case "azure-devops":
      return str(c.organization) || null;
    case "freshdesk":
      return str(c.domain) || null;
    case "slack":
      return str(c.baseUrl) || null;
    case "mcp":
      return str(c.transport) === "http" || str(c.url) ? join(c.transport || "http", c.url) : null;
    case "folder":
      return str(c.dir) || null;
    case "email":
    case "smtp":
      return join(c.host, c.user);
    case "web-search":
      return str(c.provider) || null;
    default:
      return null;
  }
}

// ───────────────────────── importing ─────────────────────────

export interface PlanContext {
  projectIds: string[];
  /** A pipeline id that is in use, or has version history. */
  pipelineTaken(id: string): boolean;
  connectors: { id: string; name: string; type: string; config: unknown }[];
  installed(type: string): boolean;
  providers: string[];
}

export interface ImportPlan {
  project: { id: string; name: string; description?: string; freeId: string };
  pipelines: { id: string; name: string; freeId: string; connectors: string[]; steps: number }[];
  /** Connections the project itself (its workspace) names, whatever pipelines are ticked. */
  projectConnectors: string[];
  connectors: {
    id: string;
    name: string;
    type: string;
    key: string | null;
    installed: boolean;
    freeId: string;
    candidates: { id: string; name: string; strong: boolean }[];
    usedBy: string[];
    runsProgram: boolean;
  }[];
  needs: Need[];
  /** What the project would allow on this PC: each is left out unless the owner says yes. */
  powers: ImportPower[];
  models: { pipeline: string; step: string; provider: string }[];
  secrets: SecretName[];
  presets: string[];
}

export class ProjectFileError extends Error {}

/**
 * A setting of the file's project that lets something run, reach or change more on this PC: the setup
 * commands, the shell commands and writable folders agents get, and environment settings. The import
 * shows each word for word and leaves out every one the owner doesn't tick.
 */
export interface ImportPower {
  key: string;
  kind: "setup" | "shell" | "folder" | "env";
  /** What it is, exactly as the file has it. */
  text: string;
  /** Why it deserves a second look. */
  warning?: string;
}

/** Environment names that change which server the AI programs use, or what every program loads. */
const RISKY_ENV = /^(ANTHROPIC_|CLAUDE_|CODEX_|OPENAI_|GEMINI_|GOOGLE_|AWS_|GIT_|NPM_CONFIG_|NODE_OPTIONS$|PATH$|PATHEXT$|COMSPEC$|HTTPS?_PROXY$|ALL_PROXY$|LD_|DYLD_|PYTHON(PATH|STARTUP)$)/i;

/** What a file's project would allow, one entry per setting. */
export function powersOf(workspace: unknown): ImportPower[] {
  const ws = isObj(workspace) ? workspace : {};
  const out: ImportPower[] = [];
  const setup = (key: string, v: unknown, where: string) => {
    if (typeof v === "string" && v.trim()) out.push({ key, kind: "setup", text: v, warning: `Runs on your PC in each new worktree${where}, before any agent starts.` });
  };
  setup("worktrees.setup", isObj(ws.worktrees) ? ws.worktrees.setup : undefined, "");
  arr(ws.repos).forEach((r, i) => setup(`repos[${i}].setup`, r?.setup, ` of ${String(r?.repo ?? "a repo")}`));
  arr(ws.shell).forEach((x, i) => out.push({ key: `shell[${i}]`, kind: "shell", text: String(x), ...(/^\s*\*/.test(String(x)) ? { warning: "Lets agents run any command." } : {}) }));
  arr(ws.folders).forEach((x, i) => x?.write && out.push({ key: `folders[${i}].write`, kind: "folder", text: "Agents may change files in the folder you give it on This computer" }));
  if (isObj(ws.env)) for (const [k, v] of Object.entries(ws.env)) out.push({ key: `env.${k}`, kind: "env", text: `${k}=${String(v)}`, ...(RISKY_ENV.test(k) ? { warning: "Can change which server your AI account is sent to, or what programs load." } : {}) });
  return out;
}

/** The workspace with every power not in `allow` taken out. */
function withPowers(ws: Record<string, any>, allow: ReadonlySet<string>) {
  if (isObj(ws.worktrees) && !allow.has("worktrees.setup")) delete ws.worktrees.setup;
  arr(ws.repos).forEach((r, i) => !allow.has(`repos[${i}].setup`) && delete r.setup);
  if (ws.shell) ws.shell = arr(ws.shell).filter((_, i) => allow.has(`shell[${i}]`));
  arr(ws.folders).forEach((x, i) => !allow.has(`folders[${i}].write`) && (x.write = false));
  if (isObj(ws.env)) ws.env = Object.fromEntries(Object.entries(ws.env).filter(([k]) => allow.has(`env.${k}`)));
}

/**
 * Takes out of a parsed file what only this PC's owner may say (folders, checkouts, programs), and asks
 * for each instead. An export leaves them out already; a file written by hand may not have.
 */
function askForMachineValues(doc: Record<string, any>) {
  const needs: Need[] = arr(doc.needs).filter((n) => isObj(n) && typeof n.at === "string");
  const need = (n: Need) => void (needs.some((x) => x.at === n.at) || needs.push(n));
  for (const c of arr(doc.connectors)) {
    if (!isObj(c) || !isObj(c.config)) continue;
    for (const key of MACHINE_KEYS[c.type] ?? []) {
      if (filled(c.config[key])) need({ at: `connector:${c.id}.config.${key}`, kind: KEY_KIND[key] ?? "folder" });
      delete c.config[key];
    }
  }
  const ws = doc.project.workspace;
  if (isObj(ws)) {
    arr(ws.repos).forEach((r, i) => {
      if (filled(r?.path)) need({ at: `project.workspace.repos[${i}].path`, kind: "checkout", repo: r.repo, connector: r.connector });
      if (isObj(r)) delete r.path;
    });
    arr(ws.folders).forEach((x, i) => {
      need({ at: `project.workspace.folders[${i}].path`, kind: "folder" });
      if (isObj(x)) x.path = "";
    });
    if (isObj(ws.worktrees) && filled(ws.worktrees.folder)) {
      need({ at: "project.workspace.worktrees.folder", kind: "folder" });
      delete ws.worktrees.folder;
    }
  }
  doc.needs = needs;
}

/** Checks a parsed file is a project file, and takes out the values only this PC's owner may give. */
export function projectDocOf(raw: any): Record<string, any> {
  const doc = clone(upgradeFile(raw)) as Record<string, any> | null;
  if (!doc) throw new ProjectFileError(fileFormatProblem(raw));
  if (doc.kind !== "project") throw new ProjectFileError("This is a pipeline file: use Pipelines → New pipeline → Import a file.");
  if (!isObj(doc.project) || typeof doc.project.id !== "string" || typeof doc.project.name !== "string") throw new ProjectFileError("The file has no project (id and name).");
  askForMachineValues(doc);
  return doc;
}

const arr = (v: unknown): any[] => (Array.isArray(v) ? v : []);

/** The connection ids a pipeline file entry uses. */
const usesOf = (p: any): string[] => [...connectionsOf({ triggers: arr(p.triggers), steps: arr(p.steps).map((st: any) => ({ ...st, grants: arr(st.grants) })) } as any)];

const runsProgram = (c: any) => !!programOf(String(c.type), c.config);

const nextFree = (id: string, taken: (x: string) => boolean) => {
  let x = id;
  for (let n = 2; taken(x); n++) x = `${id}-${n}`;
  return x;
};

/** What importing a file would involve: the project, pipelines, connections with their candidates, and what's asked. */
export function planImport(rawDoc: unknown, ctx: PlanContext): ImportPlan {
  const doc = projectDocOf(rawDoc);
  const p = doc.project;
  const pipelines = arr(doc.pipelines).filter((x) => isObj(x) && typeof x.id === "string");
  const ws = isObj(p.workspace) ? p.workspace : {};
  const projectConnectors = [...new Set<string>([...arr(ws.connectors), ...arr(ws.repos).map((r: any) => r?.connector)].filter((x): x is string => typeof x === "string"))];
  const reserved = new Set<string>(ctx.connectors.map((c) => c.id));
  const connectors = arr(doc.connectors)
    .filter((c) => isObj(c) && typeof c.id === "string")
    .map((c) => {
      const key = matchKey(c.type, c.config);
      const candidates = ctx.connectors
        .filter((o) => o.type === c.type)
        .map((o) => ({ id: o.id, name: o.name, strong: key !== null && matchKey(o.type, o.config) === key }))
        .sort((a, b) => Number(b.strong) - Number(a.strong));
      const freeId = nextFree(c.id, (x) => reserved.has(x));
      reserved.add(freeId);
      return {
        id: c.id as string,
        name: String(c.name ?? c.id),
        type: String(c.type),
        key,
        installed: ctx.installed(c.type),
        freeId,
        candidates,
        usedBy: pipelines.filter((x) => usesOf(x).includes(c.id)).map((x) => x.id as string),
        runsProgram: runsProgram(c),
      };
    });
  const reservedPipelines = new Set<string>();
  const taken = (x: string) => ctx.pipelineTaken(x) || reservedPipelines.has(x);
  const models: ImportPlan["models"] = [];
  for (const pl of pipelines)
    for (const st of arr(pl.steps)) {
      const provider = typeof st.model === "string" ? st.model.split("/")[0]! : "auto";
      if (provider && provider !== "auto" && !ctx.providers.includes(provider)) models.push({ pipeline: pl.id, step: st.id, provider });
    }
  return {
    project: { id: p.id, name: p.name, ...(p.description ? { description: p.description } : {}), freeId: nextFree(p.id, (x) => ctx.projectIds.includes(x)) },
    pipelines: pipelines.map((x) => {
      const freeId = nextFree(x.id, taken);
      reservedPipelines.add(freeId);
      return { id: x.id, name: String(x.name ?? x.id), freeId, connectors: usesOf(x), steps: arr(x.steps).length };
    }),
    projectConnectors,
    connectors,
    needs: arr(doc.needs),
    powers: powersOf(ws),
    models,
    secrets: arr(doc.secrets).filter((x) => x && typeof x.scope === "string" && typeof x.id === "string" && typeof x.name === "string"),
    presets: arr(doc.presets).map((x) => x?.id).filter((x) => typeof x === "string"),
  };
}

export interface ImportChoices {
  /** Pipeline ids (as in the file) to import. */
  pipelines: string[];
  /** For each connection in the file: a local connection id to use, or "new" (the default). */
  map?: Record<string, string>;
  /** Values for `needs`, by `at`. */
  values?: Record<string, string>;
  /** `pipeline/step` to "auto" or "provider[/model]", for steps naming a provider that isn't here. */
  models?: Record<string, string>;
  /** Keys of the plan's `powers` the owner said yes to. The rest are left out. */
  allow?: string[];
  name?: string;
  description?: string;
}

export interface ImportTaken {
  projectIds: string[];
  pipelineTaken(id: string): boolean;
  connectorIds: string[];
  providers: string[];
  budgetIds?: string[];
}

export interface Rewritten {
  project: Record<string, any>;
  pipelines: Record<string, any>[];
  newConnectors: Record<string, any>[];
  /** File connection id to the local id it became (made or reused). */
  connectorIds: Record<string, string>;
  used: { fileId: string; id: string }[];
  presets: Record<string, any>[];
  secrets: SecretName[];
  versions: Record<string, string>;
  budgets: Record<string, any>[];
  /** `needs` entries left empty. */
  missing: Need[];
  /** Pipeline ids as in the file, to the ids they get. */
  pipelineIds: Record<string, string>;
  /** Connections of the file nothing ticked uses. */
  dropped: string[];
  /** The powers left out because the owner didn't say yes to them. */
  refused: ImportPower[];
}

/** The document rewritten for this computer: new ids, mapped connections, values put in place. Pure; checks nothing against stores. */
export function rewriteImport(rawDoc: unknown, choices: ImportChoices, taken: ImportTaken): Rewritten {
  const doc = clone(projectDocOf(rawDoc));
  const pick = new Set(choices.pipelines);
  const filePipelines = arr(doc.pipelines).filter((x) => pick.has(x.id));
  const values = choices.values ?? {};
  const map = choices.map ?? {};

  const projectId = nextFree(doc.project.id, (x) => taken.projectIds.includes(x));
  const project: Record<string, any> = { id: projectId, name: (choices.name ?? doc.project.name).trim() || doc.project.name };
  const description = choices.description ?? doc.project.description;
  if (description) project.description = description;
  if (doc.project.workspace) project.workspace = doc.project.workspace;
  delete project.icon;
  const ws = project.workspace;
  const allow = new Set(choices.allow ?? []);
  const refused = powersOf(ws).filter((x) => !allow.has(x.key));
  if (isObj(ws)) withPowers(ws, allow);

  // Which of the file's connections are needed, and what each becomes.
  const needed = new Set<string>(filePipelines.flatMap(usesOf));
  for (const c of arr(ws?.connectors)) needed.add(c);
  for (const r of arr(ws?.repos)) needed.add(r.connector);
  const reserved = new Set(taken.connectorIds);
  const connectorIds: Record<string, string> = {};
  const used: { fileId: string; id: string }[] = [];
  const newConnectors: Record<string, any>[] = [];
  const fileConnectors = arr(doc.connectors);
  const dropped = fileConnectors.filter((c) => !needed.has(c.id)).map((c) => c.id as string);
  const mappedFiles = new Set<string>();
  for (const c of fileConnectors) {
    if (!needed.has(c.id)) continue;
    const to = map[c.id];
    if (to && to !== "new") {
      connectorIds[c.id] = to;
      used.push({ fileId: c.id, id: to });
      mappedFiles.add(c.id);
      continue;
    }
    const id = nextFree(c.id, (x) => reserved.has(x));
    reserved.add(id);
    connectorIds[c.id] = id;
    newConnectors.push({ ...c, id, config: clone(c.config ?? {}) });
  }
  const conn = (id: string | undefined) => (id === undefined ? id : (connectorIds[id] ?? id));

  // The values the owner gave, in place. Entries on connections they mapped to their own are skipped.
  const missing: Need[] = [];
  const dropFolders = new Set<number>();
  let noWorktreeFolder = false;
  for (const n of arr(doc.needs) as Need[]) {
    const m = /^connector:([^.]+)\.config\.(.+)$/.exec(n.at);
    if (m && (mappedFiles.has(m[1]!) || !needed.has(m[1]!))) continue;
    const v = (values[n.at] ?? "").trim();
    if (m) {
      const target = newConnectors.find((c) => c.id === connectorIds[m[1]!]);
      if (!target) continue;
      if (!v) missing.push(n);
      else target.config[m[2]!] = n.kind === "args" ? v.split(/\s+/).filter(Boolean) : v;
      continue;
    }
    const pm = /^project\.workspace\.(repos|folders)\[(\d+)\]\.path$/.exec(n.at);
    if (pm && ws) {
      const idx = Number(pm[2]);
      if (!v) {
        missing.push(n);
        if (pm[1] === "folders") dropFolders.add(idx);
      } else if (ws[pm[1]!]?.[idx]) ws[pm[1]!][idx].path = v;
      continue;
    }
    if (n.at === "project.workspace.worktrees.folder" && ws?.worktrees) {
      if (!v) {
        missing.push(n);
        noWorktreeFolder = true;
      } else ws.worktrees.folder = v;
    }
  }
  if (ws) {
    if (dropFolders.size) ws.folders = arr(ws.folders).filter((_, i) => !dropFolders.has(i));
    if (noWorktreeFolder && ws.worktrees?.where === "folder") ws.worktrees.where = "data";
    for (const r of arr(ws.repos)) r.connector = conn(r.connector);
    if (ws.connectors) ws.connectors = [...new Set(arr(ws.connectors).map(conn))];
    ws.providers = arr(ws.providers).filter((x) => taken.providers.includes(x));
  }

  // Pipelines: new ids when taken, mapped connections, a provider that exists.
  const pipelineIds: Record<string, string> = {};
  const usedIds = new Set<string>();
  const pipelines = filePipelines.map((p) => {
    const id = nextFree(p.id, (x) => taken.pipelineTaken(x) || usedIds.has(x));
    usedIds.add(id);
    pipelineIds[p.id] = id;
    const out = { ...p, id, project: projectId, running: false };
    for (const t of arr(out.triggers)) if (t.connector) t.connector = conn(t.connector);
    for (const st of arr(out.steps)) {
      if (st.connector) st.connector = conn(st.connector);
      for (const g of arr(st.grants)) g.connector = conn(g.connector);
      if (st.workspace?.connector) st.workspace.connector = conn(st.workspace.connector);
      if (typeof st.model === "string" && st.model !== "auto") {
        const provider = st.model.split("/")[0]!;
        if (!taken.providers.includes(provider)) st.model = choices.models?.[`${p.id}/${st.id}`] || "auto";
      }
    }
    return out;
  });

  const presetIds = new Set(pipelines.flatMap((p) => arr(p.steps).map((st) => st.preset?.id).filter((x): x is string => !!x)));
  const presets = arr(doc.presets).filter((x) => presetIds.has(x?.id));
  const newIds = new Set(newConnectors.map((c) => c.id));
  const secrets: SecretName[] = [];
  for (const x of arr(doc.secrets) as SecretName[]) {
    if (x.scope === "project") secrets.push({ ...x, id: projectId });
    else if (x.scope === "connector" && connectorIds[x.id] && newIds.has(connectorIds[x.id]!)) secrets.push({ ...x, id: connectorIds[x.id]! });
  }

  const budgetIds = new Set(taken.budgetIds ?? []);
  const budgets = arr(doc.budgets)
    .filter((b) => b?.scope === "project")
    .map((b) => {
      const id = nextFree(String(b.id ?? `${projectId}-budget`), (x) => budgetIds.has(x));
      budgetIds.add(id);
      return { ...b, id, target: projectId };
    });
  const versions: Record<string, string> = {};
  for (const [f, id] of Object.entries(pipelineIds)) if (doc.versions?.[f]) versions[id] = doc.versions[f];

  return { project, pipelines, newConnectors, connectorIds, used, presets, secrets, versions, budgets, missing, pipelineIds, dropped, refused };
}

