import { dropUnusedWorkspaces } from "../core/validate.js";
import fs from "node:fs";
import path from "node:path";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";
import { z } from "zod";
import { eventsOf as claudeEventsOf } from "../providers/claude-code.js";
import { eventsOf as codexEventsOf } from "../providers/codex.js";
import { checkPrograms, detectClaude, detectCodex } from "../providers/programs.js";

/** Steps from a transcript line of either agent program (Codex lines are "thread.*", "turn.*", "item.*"). */
const eventsOf = (j: any) => (typeof j?.type === "string" && /^(thread|turn|item)\./.test(j.type) ? codexEventsOf(j) : claudeEventsOf(j));
import { backupFolder, exportDoc, removeBackupWorktree } from "../core/backup.js";
import { CONFIG_KINDS, type ConfigKind, type ConnectorConfig, type ProjectConfig } from "../core/config.js";
import { LOG_DAYS_DEFAULT, LOG_DAYS_KEY, PROJECT_LOG_DAYS_KEY, OWNER_KEY, WORKTREE_FOLDER_KEY, type Engine, type OwnerSettings } from "../core/engine.js";
import { diffSettings } from "../core/pipeline-diff.js";
import { PipelineConfig, parseVersion, stepHash, versionLabel, type PresetConfig, type Step, type Trigger } from "../core/graph.js";
import { fileFormatProblem, upgradeFile } from "../core/template-upgrade.js";
import { checkRequirements, setupRequirements } from "./requirements-check.js";
import { RETENTION_KEY, retentionDays, transcriptDisk } from "../core/retention.js";
import { scrub, type WorkRow } from "../core/store.js";
import { connectorDir, secretName } from "../core/gateway.js";
import { preview as projectPreview, runSetup, setupOf, worktreeRoot } from "../core/projects.js";
import { git } from "../github/exec.js";
import { addWorktree, removeFolder, removeWorktree, safeBranch } from "../github/worktrees.js";
import { BLOCK_STATE, TASK_KINDS } from "../core/ai.js";
import { periodStart } from "../core/budgets.js";
import { BUILT_IN_FUNCTIONS, LOG_LEVELS } from "../core/validate.js";
import type { ProjectLogEntry } from "../shared/ui.js";
import { docsFor, fillSample, samplesNow, SAMPLE_GROUPS, updateFor, type Sample } from "../core/samples.js";
import type { VersionSource } from "../core/runs.js";
import { customizationsOf, mergeUpgrade } from "../core/upgrade-merge.js";
import { sampleRequirements } from "../core/sample-requirements.js";
import type { SampleCodeHostNeed } from "../shared/samples.js";

/** Each sample's labels and issue types, worked out the first time it is listed. */
const sampleCodeHost = new Map<string, SampleCodeHostNeed[]>();
import { ExportRefused, ProjectFileError, exportProject, planImport, rewriteImport } from "../core/project-export.js";
import { atLeast } from "../core/projects.js";
import { IconError, iconFromInput, iconOf, toDataUrl, type ProjectIcon } from "../core/project-icon.js";
import { ZIP_INPUT_MAX, ZipError, readZip, writeZip } from "../core/zip.js";
import { freeId } from "../shared/ids.js";
import { creditWindow } from "../shared/limits.js";
import { itemRef, normRef, safeJson } from "../shared/reference.js";
import type { SampleAdded, SampleGroup, SampleInfo } from "../shared/samples.js";
import { seedWorkspace, type SeedPipeline, type Workspace } from "../shared/workspace.js";
import type { Capability, Price, ToolDef } from "../sdk/index.js";
import { slackManifest } from "../connectors/slack.js";
import { workItemTypes } from "../azure-devops/work-item-types.js";
import { projectSummary, runsList, workScope, usageSummary, apiUsage, workGrid, type RunsFilter, type UsageArgs, type ApiUsageArgs } from "./reports.js";
import { CommandFailure, type CommandTable } from "./commands.js";
import { loadImage, revealPath } from "./files.js";
import { byPipelineName } from "../shared/pipeline-order.js";

/**
 * The engine's commands: work, needs you, pipelines, workers, connectors, providers, secrets and
 * modules. Names accept an id or a unique prefix of one.
 */

export interface EngineCommandDeps {
  engine: Engine;
  home: string;
  modulesDir: string;
  /** Reloads folder modules after a trust change. */
  reloadModules(): Promise<void>;
}

const bad = (m: string) => new CommandFailure("bad_args", m);

function num(v: unknown, what = "id"): number {
  const n = typeof v === "number" ? v : typeof v === "string" ? Number(v.replace(/^#/, "")) : NaN;
  if (!Number.isInteger(n) || n <= 0) throw bad(`A ${what} number is needed.`);
  return n;
}

export function engineCommands(d: EngineCommandDeps): CommandTable {
  const e = d.engine;
  const s = e.store;

  /** The AI runs of a work item (work.transcript, and the tail work.research-data shows). */
  const transcriptOf = (id: number, a: { full?: boolean; session?: string }) => {
    const dir = path.join(d.home, "transcripts", String(id));
    let names: string[] = [];
    try {
      names = fs.readdirSync(dir).filter((n) => n.endsWith(".jsonl"));
    } catch {}
    const files = names
      .map((n) => ({ session: n.slice(0, -6), file: path.join(dir, n), at: fs.statSync(path.join(dir, n)).mtimeMs }))
      .filter((f) => !a.session || f.session.startsWith(a.session))
      .sort((x, y) => x.at - y.at);
    return files.map((f) => {
      const lines = fs.readFileSync(f.file, "utf8").split("\n").filter((l) => l.trim());
      // A line cut off by a crash is given as its text.
      if (a.full)
        return {
          session: f.session,
          lines: lines.map((l) => {
            try {
              return JSON.parse(l) as unknown;
            } catch {
              return { unreadable: l };
            }
          }),
        };
      const steps = lines.flatMap((l) => {
        try {
          return eventsOf(JSON.parse(l));
        } catch {
          return [];
        }
      });
      return { session: f.session, steps };
    });
  };

  /** What an open Ask me shows: question, checklist, preview, the build's session and folder. */
  const askCard = (w: WorkRow) => {
    const n = s.listNeeds({ open: true, workId: w.id }).find((x) => x.worker.startsWith("ask:"));
    if (!n) return null;
    const det = e.askDetails(n.id);
    const bs = e.buildSession(w.id);
    let dir: string | null = null;
    try {
      dir = e.workDir(w.id);
    } catch {
      /* gone */
    }
    return {
      needs: n.id,
      question: n.question,
      choices: n.choices ? (JSON.parse(n.choices) as string[]) : [],
      checklist: det?.checklist ?? [],
      questions: det?.questions ?? null,
      goOn: det?.goOn ?? null,
      source: det?.source ?? null,
      preview: det?.preview ? [det.preview.command, ...det.preview.args].join(" ") : null,
      previewRunning: e.previewRunning(w.id),
      dir,
      session: bs?.session ?? null,
      sessionApp: bs && s.getConfig("provider", bs.provider)?.type === "codex" ? "Codex" : "Claude Code",
      held: e.isHeld(w.id),
      chatting: e.isChatting(w.id),
    };
  };

  /** Resolves an id or a unique prefix to a config id. */
  const resolve = (kind: ConfigKind, name: unknown): string => {
    if (typeof name !== "string" || !name) throw bad(`Which ${kind}?`);
    const all = s.listConfig(kind).map((c) => c.id);
    if (all.includes(name)) return name;
    const hits = all.filter((id) => id.startsWith(name));
    if (hits.length === 1) return hits[0]!;
    throw bad(hits.length ? `"${name}" matches ${hits.join(", ")}; be more specific.` : `No ${kind} "${name}".`);
  };

  /** Checks a config against its zod schema and its module's own config schema. */
  const validate = (kind: ConfigKind, raw: unknown, planned?: { connectors: Set<string> }) => {
    const parsed = CONFIG_KINDS[kind].safeParse(raw);
    if (!parsed.success) throw bad(parsed.error.issues.map((i) => `${i.path.join(".") || kind}: ${i.message}`).join("; "));
    const v = parsed.data as any;
    const r = e.registry;
    const check = (schema: ((zz: typeof z) => z.ZodType) | undefined, config: unknown, what: string) => {
      if (!schema) return;
      const c = schema(z).safeParse(config);
      if (!c.success) throw bad(`${what} config: ${c.error.issues.map((i) => `${i.path.join(".")} ${i.message}`).join("; ")}`);
    };
    if (kind === "connector") {
      const t = r.connectors.get(v.type);
      if (!t) throw bad(`Connector type "${v.type}" isn't installed.`);
      check(t.configSchema, v.config, t.title);
    } else if (kind === "provider") {
      const m = r.providers.get(v.type);
      if (!m) throw bad(`Provider type "${v.type}" isn't installed.`);
      check(m.configSchema, v.config, m.title);
      for (const f of v.failover) if (!s.getConfig("provider", f.to)) throw bad(`Failover names provider "${f.to}", which doesn't exist.`);
    } else if (kind === "project") {
      if (v.backup) checkBackup(v);
      if (v.workspace) checkWorkspace(v);
    } else if (kind === "pipeline") {
      if (v.project && !s.getConfig("project", v.project)) throw bad(`Project "${v.project}" doesn't exist.`);
      void planned;
      return dropUnusedWorkspaces(v as PipelineConfig) as typeof v;
    }
    return v;
  };

  /** A project's backup: nothing here touches the disk, so saves and imports don't depend on this PC. */
  const checkBackup = (v: ProjectConfig) => {
    const b = v.backup!;
    const c = s.getConfig("connector", b.connector);
    if (!c) throw bad(`The backup names connection "${b.connector}", which doesn't exist.`);
    const host = e.registry.connectors.get(c.type)?.codeHost;
    if (!host) throw bad(`The backup names ${c.name}, which isn't a code connection (GitHub or Azure DevOps).`);
    if (!new RegExp(`^(?:${host.repoPattern})$`).test(b.repo)) throw bad(`${b.repo} isn't a repo on ${c.name}: write it as ${host.repoHint}.`);
    if (!path.isAbsolute(b.path)) throw bad(`${b.path} isn't a full path.`);
    const raw = (b.folder ?? "").trim();
    if (raw) {
      const f = raw.replace(/\\/g, "/");
      if (f.startsWith("/") || /^[A-Za-z]:/.test(f)) throw bad(`The backup folder ${raw} must be inside the repo, not a full path.`);
      if (f.split("/").some((x) => x === "..")) throw bad(`The backup folder ${raw} can't use "..".`);
      if (!f.split("/").some((x) => x && x !== ".")) throw bad("The backup folder can't be the repo's root: name a folder in it.");
    }
    for (const [what, br] of [["Branch", b.branch], ["PR branch", b.prBranch]] as const) if (br && !safeBranch(br)) throw bad(`${what} "${br}" isn't a branch name Night Shift will use.`);
    const mine = backupFolder(v).toLowerCase();
    const inside = (a: string, z: string) => a === z || a.startsWith(`${z}/`) || z.startsWith(`${a}/`);
    for (const o of s.listConfig("project")) {
      if (o.id === v.id || !o.backup) continue;
      if (o.backup.connector !== b.connector || o.backup.repo.toLowerCase() !== b.repo.toLowerCase()) continue;
      if (inside(mine, backupFolder(o).toLowerCase())) throw bad(`${o.name} already backs up to ${backupFolder(o)}/ in ${b.repo}. Each backup deletes files in its folder that it doesn't write, so two projects can't use the same folder or one inside the other. Pick another folder.`);
    }
  };

  const checkWorkspace = (v: ProjectConfig & { workspace: NonNullable<ProjectConfig["workspace"]> }) => {
    {
      const seen = new Set<string>();
      for (const r of v.workspace.repos) {
        const c = s.getConfig("connector", r.connector);
        if (!c) throw bad(`The repo ${r.repo} names connection "${r.connector}", which doesn't exist.`);
        const host = e.registry.connectors.get(c.type)?.codeHost;
        if (!host) throw bad(`The repo ${r.repo} names ${c.name}, which isn't a code connection (GitHub or Azure DevOps).`);
        if (!new RegExp(`^(?:${host.repoPattern})$`).test(r.repo)) throw bad(`${r.repo} isn't a repo on ${c.name}: write it as ${host.repoHint}.`);
        const key = `${r.connector}:${r.repo.toLowerCase()}`;
        if (seen.has(key)) throw bad(`${r.repo} is in the project twice.`);
        seen.add(key);
        if (r.path && !path.isAbsolute(r.path)) throw bad(`${r.path} isn't a full path.`);
      }
      for (const c of v.workspace.connectors) if (!s.getConfig("connector", c)) throw bad(`Connection "${c}" doesn't exist.`);
      // A removed account stays in the list (fail closed), so saving asks you to take it out.
      const accounts = new Set<string>();
      for (const a of v.workspace.providers) {
        if (!s.getConfig("provider", a)) throw bad(`AI account "${a}" doesn't exist.`);
        if (accounts.has(a)) throw bad(`${a} is in the project twice.`);
        accounts.add(a);
      }
      if (v.workspace.worktrees.where === "folder" && !v.workspace.worktrees.folder?.trim()) throw bad("Say which folder worktrees go in.");
      for (const f of v.workspace.folders) if (!path.isAbsolute(f.path)) throw bad(`${f.path} isn't a full path.`);
    }
  };

  /** Every pipeline belongs to a project: saving, importing and starting one needs it. */
  const needProject = (p: { id: string; name?: string; project?: string }) => {
    if (!p.project) {
      const any = s.listConfig("project").length > 0;
      throw bad(`${p.name ?? p.id} needs a project: every pipeline belongs to one. ${any ? "Pick one" : "Make one in Projects → Settings first"}.`);
    }
  };

  /** A pipeline's problems (errors and warnings), from the graph checker. */
  const problemsOf = (p: PipelineConfig) => e.check(p);

  const pipelineOf = (a: { id?: string; config?: unknown }): PipelineConfig => (a.config !== undefined ? (validate("pipeline", a.config) as PipelineConfig) : s.getConfig("pipeline", resolve("pipeline", a.id))!);

  /** What the live requirements check needs: the connections, and the gateway as the owner. */
  const requirementsDeps = (p: PipelineConfig) => {
    const scope = s.getConfig("pipeline", p.id) ? p.id : undefined;
    return {
      connectors: s.listConfig("connector").map((c) => ({ id: c.id, type: c.type, enabled: c.enabled })),
      scope,
      call: (connector: string, tool: string, input: unknown, sc?: string) => e.gateway.callAsOwner(connector, tool, input, undefined, sc),
    };
  };

  /**
   * Whether a new pipeline can't have this id: one has it, or a deleted one had it (it has version
   * history). A deleted pipeline's items stay under its id, so a new one with it would take them over,
   * in whatever project it is in.
   */
  const pipelineTaken = (id: string) => !!s.getConfig("pipeline", id) || e.runs.listVersions(id).length > 0;

  /**
   * Imports a parsed pipeline file: its pipelines (arriving stopped, in `project`), connections and
   * presets that aren't here yet, and versions. A dry run checks and saves nothing. `checkAs` is the
   * project the pipelines are checked against, when it isn't saved yet. `untouched`: the pipelines are
   * a sample as it comes; from a file, what the owner had changed isn't known.
   */
  const importDoc = (doc: any, o: { project?: string; dryRun?: boolean; checkAs?: ProjectConfig; untouched?: boolean }) => {
    const arr = (v: unknown) => (Array.isArray(v) ? v : []);
    // Whatever the file says, its pipelines arrive stopped and Not reviewed: someone else may have written it.
    const pipelines = arr(doc.pipelines).map((p: any) => validate("pipeline", { ...p, ...(o.project ? { project: o.project } : {}), running: false, unreviewed: true }) as PipelineConfig);
    if (!o.dryRun) for (const p of pipelines) needProject(p);
    const taken = pipelines.filter((p) => s.getConfig("pipeline", p.id)).map((p) => p.id);
    if (taken.length) throw bad(`Already exists: pipeline ${taken.join(", ")}. Change the ids in the file, or remove the existing ones.`);
    // A deleted pipeline can be imported again, but not into another project while its items are unfinished: they'd run there.
    for (const p of pipelines) {
      const was = e.runs.listVersions(p.id)[0];
      const from = was && e.runs.graphAt(p.id, was.version)?.project;
      if (!from || !p.project || from === p.project) continue;
      const left = e.runs.unfinished(p.id);
      if (left) throw bad(`A deleted pipeline in the project ${s.getConfig("project", from)?.name ?? from} had the id ${p.id} and still has ${left} unfinished item${left === 1 ? "" : "s"}, which would run in this project. Change the id in the file, or cancel the item${left === 1 ? "" : "s"} first.`);
    }
    const newConnectors = arr(doc.connectors).filter((c: any) => c?.id && !s.getConfig("connector", c.id)).map((c: any) => validate("connector", c));
    const presets = arr(doc.presets).filter((x: any) => x?.id && !s.getConfig("preset", x.id)).map((x: any) => validate("preset", x));
    const secrets = arr(doc.secrets).filter((x: any) => x && typeof x.scope === "string" && typeof x.id === "string" && typeof x.name === "string");
    if (!o.dryRun)
      s.tx(() => {
        for (const c of newConnectors) s.putConfig("connector", c);
        for (const x of presets) s.putConfig("preset", x);
        for (const p of pipelines) {
          s.putConfig("pipeline", p);
          const given = parseVersion(doc.versions?.[p.id]);
          e.runs.saveVersion(p, "import", { ...(given?.major !== undefined ? { major: given.major, minor: given.minor } : {}), ...(p.origin ? { sampleBase: o.untouched ? p : null } : {}) });
        }
      });
    return {
      dryRun: !!o.dryRun,
      pipelines: pipelines.map((p) => ({ id: p.id, name: p.name, problems: e.check(p, newConnectors, o.checkAs ? { project: o.checkAs } : {}) })),
      connectors: newConnectors.map((c: any) => c.id),
      programs: programsOf(newConnectors as ConnectorConfig[]),
      presets: presets.map((x: any) => x.id),
      secrets,
    };
  };

  /** The programs these connections would start and the owner hasn't approved, to show with an import. */
  const programsOf = (list: { id: string; name: string; type: string; config?: unknown }[]) =>
    list.flatMap((c) => {
      const p = s.programs.state(c);
      return p && !p.approved ? [{ id: c.id, name: c.name, line: p.line, hash: p.hash }] : [];
    });

  /** A project file (a zip, or YAML text) as a parsed document, its icon, and notes on what was left out. */
  const readProjectInput = (a: { yaml?: unknown; zip?: unknown }) => {
    const hasZip = typeof a.zip === "string" && a.zip !== "";
    const hasYaml = typeof a.yaml === "string" && a.yaml.trim() !== "";
    if (hasZip && hasYaml) throw bad("Give either the zip or the YAML, not both.");
    const notes: string[] = [];
    const parse = (text: string) => {
      try {
        return parseYaml(text);
      } catch (err) {
        throw bad(`Not valid YAML: ${(err as Error).message}`);
      }
    };
    if (!hasZip) {
      if (!hasYaml) throw bad("The file's YAML (or zip) is needed.");
      const doc = parse(a.yaml as string);
      if (typeof doc?.project?.icon === "string") notes.push("This file names an icon, but only a zip export carries it; the project is imported without one.");
      return { doc, icon: undefined as ProjectIcon | undefined, notes };
    }
    const b64 = a.zip as string;
    if (b64.length > ZIP_INPUT_MAX * 1.4) throw bad("The zip is too big (the most is 25 MB).");
    const bytes = new Uint8Array(Buffer.from(b64, "base64"));
    if (bytes.length > ZIP_INPUT_MAX) throw bad("The zip is too big (the most is 25 MB).");
    let files: Map<string, Uint8Array>;
    try {
      files = readZip(bytes);
    } catch (err) {
      if (err instanceof ZipError) throw bad(err.message);
      throw err;
    }
    const main = files.get("project.yaml");
    if (!main) throw bad("The zip has no project.yaml: is it a Night Shift project export?");
    const doc = parse(Buffer.from(main).toString("utf8"));
    let icon: ProjectIcon | undefined;
    if (typeof doc?.project?.icon === "string") {
      const data = files.get(doc.project.icon);
      if (!data) notes.push("The icon the file names isn't in the zip, so it was left out.");
      else {
        try {
          icon = iconOf(data);
        } catch (err) {
          if (!(err instanceof IconError)) throw err;
          notes.push(
            {
              type: "The icon in the file isn't a PNG, JPEG, WebP or SVG image, so it was left out.",
              size: "The icon in the file is too big (the most is 256 KB), so it was left out.",
              svg: `The icon in the file was left out. ${err.message}`,
            }[err.code],
          );
        }
      }
    }
    return { doc, icon, notes };
  };

  const planContext = () => ({
    projectIds: s.listConfig("project").map((p) => p.id),
    pipelineTaken,
    connectors: s.listConfig("connector").map((c) => ({ id: c.id, name: c.name, type: c.type, config: c.config })),
    installed: (type: string) => e.registry.connectors.has(type),
    providers: s.listConfig("provider").map((p) => p.id),
  });

  /** A secret a connection asks for only in some settings (its module's `secretWhen`). */
  const secretApplies = (type: string, config: any, name: string) => {
    const when = e.registry.connectors.get(type)?.secretWhen?.[name];
    return !when || Object.entries(when).every(([k, v]) => config?.[k] === v);
  };

  /** Thrown inside a dry run's transaction, to undo what it wrote and carry the result out. */
  class Rollback extends Error {
    constructor(public result: unknown) {
      super("rollback");
    }
  }

  const projectFileCommands = (): CommandTable => ({
    "project.icons": {
      access: "read",
      summary: "The projects' icons: {}. Returns {projectId: data URL}. Projects without an icon are left out.",
      run: () => Object.fromEntries(s.listProjectIcons().map((i) => [i.project, toDataUrl(i)])),
    },
    "project.icon-set": {
      access: "write",
      summary: "Sets a project's icon: {id, data (base64 or a data: URL of a PNG, JPEG, WebP or SVG image, up to 256 KB)}. Returns {id, mime, bytes}.",
      run: (a: { id: string; data: string }) => {
        const id = resolve("project", a.id);
        if (typeof a.data !== "string" || !a.data) throw bad("The image data is needed.");
        let icon: ProjectIcon;
        try {
          icon = iconFromInput(a.data);
        } catch (err) {
          if (err instanceof IconError) throw bad(err.message);
          throw err;
        }
        s.setProjectIcon(id, icon.mime, icon.bytes);
        s.onConfig("project", id);
        return { id, mime: icon.mime, bytes: icon.bytes.length };
      },
    },
    "project.create": {
      access: "write",
      summary: "Adds a new, empty project: {name, id?}. The id is made from the name (made unique) unless given; a given id that is taken is refused. Returns the project.",
      run: (a: { name: string; id?: string }) => {
        const name = typeof a.name === "string" ? a.name.trim() : "";
        if (!name) throw new Error("Give the project a name.");
        const taken = s.listConfig("project").map((p) => p.id);
        let id: string;
        if (a.id !== undefined) {
          id = String(a.id).trim();
          if (taken.includes(id)) throw new Error(`There is already a project with the id ${id}.`);
        } else id = freeId(name, taken);
        const v = validate("project", { id, name });
        s.putConfig("project", v);
        return v;
      },
    },
    "project.icon-clear": {
      access: "write",
      summary: "Removes a project's icon: {id}. Returns {removed}.",
      run: (a: { id: string }) => {
        const id = resolve("project", a.id);
        const removed = s.deleteProjectIcon(id);
        s.onConfig("project", id);
        return { removed };
      },
    },
    "project.export": {
      access: "read",
      summary: "A project as a zip (project.yaml plus its icon) with no secret values: {id, pipelines?: [ids to include; default all]}. Returns {zip (base64), fileName, icon (whether it has one), yaml (the project file's text alone), secrets, needs, connectors, pipelines}. Refused if a value looks like a key or token.",
      run: async (a: { id: string; pipelines?: string[] }) => {
        const id = resolve("project", a.id);
        const project = s.getConfig("project", id)!;
        const mine = s.listConfig("pipeline").filter((p) => p.project === id);
        const want = Array.isArray(a.pipelines) ? a.pipelines : undefined;
        for (const w of want ?? []) if (!mine.some((p) => p.id === w)) throw bad(`${w} isn't a pipeline of ${project.name}.`);
        const picked = want ? mine.filter((p) => want.includes(p.id)) : mine;
        const versions: Record<string, string> = {};
        for (const p of picked) {
          const v = versionInfo(p.id);
          if (v) versions[p.id] = v.label;
        }
        try {
          const r = exportProject(s, e.registry, await e.secrets.list(), project, picked, versions, e.ai.budgets.list(), undefined, s.getProjectIcon(id));
          const zip = Buffer.from(writeZip([{ name: "project.yaml", data: new Uint8Array(Buffer.from(r.yaml, "utf8")) }, ...r.files])).toString("base64");
          return { zip, fileName: `${id}.night-shift-project.zip`, icon: r.icon, yaml: r.yaml, secrets: r.secrets, needs: r.needs, connectors: r.connectors, pipelines: r.pipelines };
        } catch (err) {
          if (err instanceof ExportRefused) throw bad(err.message);
          throw err;
        }
      },
    },
    "project.import-plan": {
      access: "read",
      summary: "What importing a project file would involve (nothing is saved): {zip (base64) | yaml}. Returns {project, pipelines, projectConnectors, connectors (with candidates among yours), needs, powers (setup commands, shell commands, writable folders and environment settings the project asks for: each {key, kind, text, warning?}), models, secrets, presets, icon (a data URL or null), notes}.",
      run: (a: { yaml?: string; zip?: string }) => {
        try {
          const { doc, icon, notes } = readProjectInput(a);
          return { ...planImport(doc, planContext()), icon: icon ? toDataUrl(icon) : null, notes };
        } catch (err) {
          if (err instanceof ProjectFileError) throw bad(err.message);
          throw err;
        }
      },
    },
    "project.import": {
      access: "write",
      summary:
        'Imports a project file (a zip, or older YAML) as a NEW project, stopped: {zip (base64) | yaml, name?, description?, pipelines?: [ids in the file], map?: {file connection: your connection id | "new"}, values?: {at: value}, models?: {"pipeline/step": "auto" | "provider[/model]"}, allow?: [keys of the powers in the plan to keep; the rest are left out], dryRun?}. Everything is written together or not at all. Pipelines arrive not reviewed, and a connection that starts a program waits for connector.approve-program. Returns {project, pipelines, connectors: {made, used}, programs (to approve), refused (powers left out), presets, secrets (still to set), missing, notes, dryRun}.',
      run: async (a: { yaml?: string; zip?: string; name?: string; description?: string; pipelines?: string[]; map?: Record<string, string>; values?: Record<string, string>; models?: Record<string, string>; allow?: string[]; dryRun?: boolean }) => {
        const { doc, icon: fileIcon, notes } = readProjectInput(a);
        let plan;
        try {
          plan = planImport(doc, planContext());
        } catch (err) {
          if (err instanceof ProjectFileError) throw bad(err.message);
          throw err;
        }
        const ids = Array.isArray(a.pipelines) ? a.pipelines : plan.pipelines.map((x) => x.id);
        for (const id of ids) if (!plan.pipelines.some((x) => x.id === id)) throw bad(`The file has no pipeline "${id}".`);
        if (!ids.length) throw bad("Pick at least one pipeline to import.");
        const map = a.map ?? {};
        for (const [fileId, to] of Object.entries(map)) {
          if (to === "new") continue;
          const f = plan.connectors.find((c) => c.id === fileId);
          if (!f) throw bad(`The file has no connection "${fileId}".`);
          const mine = s.getConfig("connector", to);
          if (!mine) throw bad(`There is no connection "${to}" here to use for ${f.name}.`);
          if (mine.type !== f.type) throw bad(`${mine.name} is a ${mine.type} connection, but ${f.name} is a ${f.type} one.`);
        }
        const r = rewriteImport(doc, { pipelines: ids, map, values: a.values, models: a.models, allow: Array.isArray(a.allow) ? a.allow : [], name: a.name, description: a.description }, { ...planContext(), connectorIds: s.listConfig("connector").map((c) => c.id), budgetIds: e.ai.budgets.list().map((b) => b.id) });
        // A connection from a module this app doesn't have can't be made: the pipelines using it wait.
        for (const c of r.newConnectors) {
          if (e.registry.connectors.has(c.type)) continue;
          const fileId = Object.keys(r.connectorIds).find((k) => r.connectorIds[k] === c.id);
          const users = plan.pipelines.filter((x) => ids.includes(x.id) && fileId && x.connectors.includes(fileId)).map((x) => x.id);
          throw bad(`${c.name} needs the module ${c.type}; install and trust it in Settings → Modules, then try again.${users.length ? ` Pipelines using it: ${users.join(", ")} (untick them to import the rest).` : ""}`);
        }
        // Folders and checkouts the owner typed must exist.
        for (const n of plan.needs) {
          const v = (a.values?.[n.at] ?? "").trim();
          if (!v || (n.kind !== "checkout" && n.kind !== "folder")) continue;
          const m = /^connector:([^.]+)\./.exec(n.at);
          if (m && !r.newConnectors.some((c) => c.id === r.connectorIds[m[1]!])) continue;
          if (!fs.existsSync(v) || !fs.statSync(v).isDirectory()) throw bad(`${v} isn't a folder that exists here.`);
          if (n.kind === "checkout") {
            const g = await git(["-C", v, "rev-parse", "--is-inside-work-tree"], { timeoutMs: 20_000 });
            if (g.code !== 0 || g.stdout.trim() !== "true") throw bad(`${v} isn't a git checkout: pick the folder the repo was cloned into.`);
          }
        }
        const dry = !!a.dryRun;
        const keep = s.onConfig;
        if (dry) s.onConfig = () => {};
        const build = () => {
          for (const c of r.newConnectors) s.putConfig("connector", validate("connector", c));
          const presets: string[] = [];
          for (const x of r.presets) {
            if (s.getConfig("preset", x.id)) continue;
            s.putConfig("preset", validate("preset", x));
            presets.push(x.id);
          }
          const project = validate("project", r.project) as ProjectConfig;
          s.putConfig("project", project);
          if (fileIcon) s.setProjectIcon(project.id, fileIcon.mime, fileIcon.bytes);
          const out = r.pipelines.map((p) => {
            const v = validate("pipeline", { ...p, unreviewed: true }) as PipelineConfig;
            s.putConfig("pipeline", v);
            if (!dry) {
              const given = parseVersion(r.versions[v.id]);
              e.runs.saveVersion(v, "import", { ...(given?.major !== undefined ? { major: given.major, minor: given.minor } : {}), ...(v.origin ? { sampleBase: null } : {}) });
            }
            return v;
          });
          if (r.budgets.length) e.ai.budgets.set([...e.ai.budgets.list(), ...r.budgets]);
          const secrets = [
            ...r.secrets.filter((x) => x.scope === "project"),
            ...r.secrets.filter((x) => x.scope === "connector" && secretApplies(s.getConfig("connector", x.id)?.type ?? "", s.getConfig("connector", x.id)?.config, x.name)),
          ];
          const result = {
            dryRun: dry,
            project: { id: project.id, name: project.name },
            pipelines: out.map((p) => ({ id: p.id, name: p.name, problems: e.check(p, [], { project }) })),
            connectors: { made: r.newConnectors.map((c) => c.id as string), used: r.used },
            programs: programsOf(r.newConnectors as unknown as ConnectorConfig[]),
            refused: r.refused,
            presets,
            secrets,
            missing: r.missing,
            notes,
          };
          if (dry) throw new Rollback(result);
          return { result, ids: out.map((p) => p.id) };
        };
        try {
          const done = s.tx(build);
          if (fileIcon) s.onConfig("project", done.result.project.id);
          for (const id of done.ids) await e.gateway.resetPipeline(id);
          return done.result;
        } catch (err) {
          if (err instanceof Rollback) return err.result;
          throw err;
        } finally {
          s.onConfig = keep;
        }
      },
    },
  });

  /** Saves a pipeline; one with errors is saved (the canvas keeps drafts) but can't run. */
  type SaveOpts = { source?: VersionSource; note?: string; unreviewed?: true; origin?: PipelineConfig["origin"]; sampleBase?: PipelineConfig | null; /** The build the change was made from. */ base?: number };
  /**
   * The synchronous core of a save: validates, then writes the config and its new build (the caller
   * holds the transaction and resets the gateway). Not reviewed and the sample origin are owned by Night
   * Shift: a save of an existing pipeline keeps what's stored. Only `opts` changes them (`origin` present,
   * even undefined, sets it: a restore or an upgrade).
   */
  const savePipelineSync = (raw: unknown, opts: SaveOpts = {}) => {
    const { unreviewed, origin, ...given } = validate("pipeline", raw) as PipelineConfig;
    const prev = s.getConfig("pipeline", given.id);
    const keptOrigin = "origin" in opts ? opts.origin : prev ? prev.origin : origin;
    if (opts.base !== undefined && prev) {
      const live = e.runs.listVersions(given.id)[0]?.version;
      if (live !== undefined && live !== opts.base) throw new CommandFailure("conflict", `${prev.name} was saved since you opened it (build ${live}; your changes are from build ${opts.base}). Nothing was saved.`);
      // Started or stopped meanwhile: that isn't part of the design being saved.
      given.running = prev.running;
    }
    const v: PipelineConfig = { ...given, ...(opts.unreviewed || (prev ? prev.unreviewed : unreviewed) ? { unreviewed: true as const } : {}), ...(keptOrigin ? { origin: keptOrigin } : {}) };
    needProject(v);
    const problems = problemsOf(v);
    const errors = problems.filter((x) => x.level === "error");
    // Not reviewed can't start: a save doesn't turn it on (one already running, as after an upgrade, stays on).
    const held = v.running && !!v.unreviewed && !prev?.running;
    const stoppedByErrors = errors.length > 0 && v.running;
    const saved = stoppedByErrors || held ? { ...v, running: false } : v;
    // The config and its new build go in together: a saved change is a new build.
    s.putConfig("pipeline", saved);
    const ver = e.runs.saveVersion(saved, opts.source ?? "save", { ...(opts.note ? { note: opts.note } : {}), ...("sampleBase" in opts ? { sampleBase: opts.sampleBase } : {}) });
    return { pipeline: saved, problems, stopped: stoppedByErrors, version: ver.version, label: ver.label };
  };

  /** Saves a pipeline; one with errors is saved (the canvas keeps drafts) but can't run. */
  const putPipeline = async (raw: unknown, opts: SaveOpts = {}) => {
    const r = s.tx(() => savePipelineSync(raw, opts));
    await e.gateway.resetPipeline(r.pipeline.id);
    return r;
  };

  /** What's wrong with a sample's answers: their shape (`shape`, from checkAnswers) and what they name (a connection, a folder, a checkout) not being there. */
  const checkSampleAnswers = async (sample: Sample, answers: Record<string, unknown>, shape: Record<string, string>) => {
    const answerErrors = { ...shape };
    for (const i of sample.inputs) {
      const v = typeof answers[i.id] === "string" ? (answers[i.id] as string) : "";
      if (!v || answerErrors[i.id]) continue;
      if (i.kind === "connection") {
        const c = s.getConfig("connector", v);
        if (!c) answerErrors[i.id] = "There is no such connection.";
        else if (i.codeHost ? !e.registry.connectors.get(c.type)?.codeHost : !i.types?.includes(c.type)) answerErrors[i.id] = `${c.name} isn't a ${i.codeHost ? "GitHub or Azure DevOps" : (i.types ?? []).map((t) => e.registry.connectors.get(t)?.title ?? t).join(" or ")} connection.`;
      } else if (i.kind === "folder") {
        if (!fs.existsSync(v) || !fs.statSync(v).isDirectory()) answerErrors[i.id] = "That folder doesn't exist.";
      } else if (i.kind === "checkout") {
        if (!fs.existsSync(v) || !fs.statSync(v).isDirectory()) answerErrors[i.id] = "That folder doesn't exist.";
        else {
          const r = await git(["-C", v, "rev-parse", "--is-inside-work-tree"], { timeoutMs: 20_000 });
          if (r.code !== 0 || r.stdout.trim() !== "true") answerErrors[i.id] = "That isn't a git checkout: pick the folder the repo was cloned into.";
        }
      }
    }
    return answerErrors;
  };

  const DISMISSED_KEY = "samples.dismissedUpdates";
  const dismissedUpdates = () => s.setting<Record<string, number>>(DISMISSED_KEY, {});
  /** The update notice a pipeline gets now (null: none, or dismissed). */
  const updateOf = (p: PipelineConfig) => updateFor(p, samplesNow(), dismissedUpdates());
  const updateField = (p: PipelineConfig) => {
    const update = updateOf(p);
    return update ? { update } : {};
  };

  /**
   * What Upgrade would do to one pipeline: the sample's new version filled with the stored answers
   * (and `extra`, the owner's), merged into the pipeline. What the owner changed since is a choice each
   * (`picks`: keep it, or take the sample's). Throws when it can't be upgraded in place.
   */
  const planUpgrade = async (id: string, extra: Record<string, unknown>, picks: Record<string, unknown>) => {
    const cur = s.getConfig("pipeline", id)!;
    const was = cur.origin;
    if (!was) throw bad(`${cur.name} was made before Night Shift kept track of sample versions, so it can't be upgraded in place: use New from latest.`);
    if (!updateFor(cur, samplesNow(), {})) throw bad(`${cur.name} is already on the latest version of its sample.`);
    const sample = samplesNow().find((x) => x.id === was.sample)!;
    // The stored answers, then the owner's; a question the new version no longer asks is dropped.
    const answers: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(was.answers)) if (sample.inputs.some((i) => i.id === k)) answers[k] = v;
    for (const [k, v] of Object.entries(extra)) {
      const t = typeof v === "string" ? v.trim() : v;
      if (!sample.inputs.some((i) => i.id === k)) continue;
      if (t === "") delete answers[k];
      else answers[k] = t;
    }
    const filled = fillSample(sample, answers, { pipelineTaken, connectorTaken: (x) => !!s.getConfig("connector", x) }, { pipelineId: cur.id, connectors: was.connectors });
    const answerErrors = await checkSampleAnswers(sample, answers, filled.errors);
    const kept = Object.fromEntries(sample.inputs.map((i) => [i.id, typeof answers[i.id] === "string" ? (answers[i.id] as string) : ""] as const).filter(([, v]) => v));
    const origin = { sample: sample.id, version: sample.version, answers: kept, ...(Object.keys(filled.connectorMap).length ? { connectors: filled.connectorMap } : {}) };
    const raw = { ...filled.doc.pipelines[0], id: cur.id, name: cur.name, project: cur.project, running: cur.running, unreviewed: true, origin };
    const failed = Object.keys(answerErrors).length > 0;
    let config = raw as PipelineConfig;
    let sampleBase = config;
    let merge: Omit<ReturnType<typeof mergeUpgrade>, "config"> = { choices: [], notes: [] };
    const base = e.runs.buildFromSample(cur.id, was.version);
    let newConnectors: any[] = [];
    try {
      sampleBase = validate("pipeline", raw) as PipelineConfig;
      const { config: merged, ...rest } = mergeUpgrade(base, cur, sampleBase, picks);
      config = validate("pipeline", merged) as PipelineConfig;
      merge = rest;
      newConnectors = (filled.doc.connectors ?? []).filter((c: { id: string }) => !filled.reused.includes(c.id)).map((c: unknown) => validate("connector", c));
    } catch (err) {
      // With wrong answers the document may not be complete; the answers come first.
      if (!failed) throw err;
    }
    const problems = failed ? [] : e.check(config, newConnectors);
    const after = new Set([...(config.triggers ?? []), ...(config.steps ?? [])].map((x) => x.id));
    const view = {
      id: cur.id,
      name: cur.name,
      sample: sample.id,
      title: sample.title,
      from: was.version,
      to: sample.version,
      edited: merge.choices.length > 0,
      baseKnown: !!base,
      choices: merge.choices,
      notes: merge.notes,
      customizations: customizationsOf(cur).map((x) => (after.has(x.id) ? x : { ...x, gone: true as const })),
      before: stringifyYaml(cur),
      after: stringifyYaml(config),
      answerErrors,
      // The questions to show: the ones with a problem, and the ones being answered now (so a field stays while it is typed in).
      inputs: sample.inputs.filter((i) => answerErrors[i.id] || i.id in extra),
      answers: kept,
      problems,
      newConnectors: newConnectors.map((c) => ({ id: c.id as string, name: c.name as string })),
    };
    return { view, config, newConnectors, sampleBase };
  };

  /** The current build of a pipeline, for the canvas and lists. */
  const versionInfo = (id: string) => {
    const cur = e.runs.listVersions(id)[0];
    return cur ? { version: cur.version, label: cur.label } : null;
  };

  /** A version argument (a label or a build number) that names a saved build of this pipeline. */
  const versionArg = (id: string, x: unknown) => {
    const pv = parseVersion(x);
    if (!pv) throw bad(`"${String(x)}" isn't a version: use a label like 1.2.17 or a build number like 17.`);
    const row = e.runs.versionRow(id, pv.version);
    if (!row) throw bad(`${id} has no version ${String(x)}.`);
    if ((pv.major !== undefined && pv.major !== row.major) || (pv.minor !== undefined && pv.minor !== row.minor)) throw bad(`Version ${String(x)} doesn't exist: build ${row.version} is ${versionLabel(row)}.`);
    return row;
  };

  /** A pipeline id made from a name that no pipeline has yet: name, name-2, name-3… */
  const freePipelineId = (name: string) => {
    const base =
      name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 56)
        .replace(/-+$/, "") || "pipeline";
    let id = base;
    for (let n = 2; pipelineTaken(id); n++) id = `${base}-${n}`;
    return id;
  };

  /** The connections a pipeline uses: its triggers', its steps', their grants' and workspaces'. */

  const configCommands = (kind: ConfigKind): CommandTable => ({
    [`${kind}.list`]: { access: "read", summary: `Lists ${kind}s.`, run: () => s.listConfig(kind) },
    [`${kind}.show`]: { access: "read", summary: `Shows one ${kind}.`, run: (a: { id: string }) => s.getConfig(kind, resolve(kind, a.id)) },
    [`${kind}.put`]: {
      access: "write",
      summary:
        kind === "pipeline"
          ? 'Adds or replaces a pipeline (the whole config): {config, base?}. With base, the build the change was made from (pipeline.live has it), a pipeline saved since is left alone (error "conflict"), and whether it runs stays as it is.'
          : `Adds or replaces a ${kind} (the whole config).`,
      run: async (a: { config: unknown; base?: unknown }) => {
        if (kind === "pipeline") return putPipeline(a.config, a.base === undefined ? {} : { base: num(a.base) });
        const v = validate(kind, a.config);
        const before = kind === "project" ? s.getConfig("project", v.id) : undefined;
        if (kind === "connector") {
          // Typing the program here is the owner's OK for it. Saving one that came from a file, with its
          // program as it was, isn't: that still waits for connector.approve-program.
          const c = v as unknown as ConnectorConfig;
          const old = s.getConfig("connector", c.id);
          const was = old && s.programs.state(old);
          const now = s.programs.state(c);
          s.tx(() => {
            s.putConfig("connector", v);
            if (now && !(was && !was.approved && was.hash === now.hash)) s.programs.approve(c);
          });
        } else s.putConfig(kind, v);
        // Backup turned off or moved: its worktree goes (never forced), and the status with it.
        if (before?.backup && (!v.backup || !v.backup.enabled || v.backup.path !== before.backup.path || v.backup.repo !== before.backup.repo)) {
          await removeBackupWorktree(d.home, before, before.backup.path).catch(() => {});
          if (!v.backup) e.backups.forget(v.id);
        }
        if (kind === "connector") await e.gateway.reset(v.id);
        // Its pipelines' connections are made again with what the project now allows.
        if (kind === "project") for (const p of s.listConfig("pipeline")) if (p.project === v.id) await e.gateway.resetPipeline(p.id);
        if (kind === "provider") {
          e.ai.reset(v.id);
          // An old-style failover list (an import) goes into the job chains.
          if (v.failover.length) e.ai.migrateChains();
        }
        return v;
      },
    },
    [`${kind}.remove`]: {
      access: "write",
      summary: `Removes a ${kind}.`,
      run: async (a: { id: string }) => {
        const id = resolve(kind, a.id);
        if (kind === "connector") {
          await e.gateway.reset(id);
          s.programs.forget(id);
        }
        if (kind === "pipeline") await e.gateway.resetPipeline(id);
        if (kind === "pipeline") e.setPipelinePaused(id, false);
        if (kind === "provider") {
          e.ai.reset(id);
          e.ai.dropProvider(id);
        }
        if (kind === "project") {
          // Every pipeline belongs to a project, so one with pipelines stays until they're moved or deleted. Its budgets go with it.
          const mine = s.listConfig("pipeline").filter((p) => p.project === id);
          if (mine.length) throw bad(`Move or delete its pipelines first: ${mine.map((p) => p.name).join(", ")}.`);
          e.ai.budgets.set(e.ai.budgets.list().filter((b) => !(b.scope === "project" && b.target === id)));
          e.setProjectPaused(id, false);
          const was = s.getConfig("project", id);
          e.backups.forget(id);
          if (was?.backup) await removeBackupWorktree(d.home, was, was.backup.path).catch(() => {});
          for (const n of await e.secrets.list()) if (n.startsWith(secretName("project", id, ""))) await e.secrets.delete(n);
        }
        const removed = s.deleteConfig(kind, id);
        if (kind === "connector" && removed) {
          await e.gateway.reset(id);
          fs.rmSync(connectorDir(d.home, id), { recursive: true, force: true });
        }
        if (kind === "project" && removed) {
          s.deleteProjectLog(id);
          s.deleteProjectIcon(id);
        }
        return { removed };
      },
    },
  });

  /** Each installed module's config as JSON Schema (for the settings forms), its secrets' names and presets. */
  const schemaOf = (f: ((zz: typeof z) => z.ZodType) | undefined) => {
    if (!f) return null;
    try {
      return z.toJSONSchema(f(z), { io: "input", unrepresentable: "any" }) as Record<string, unknown>;
    } catch {
      return null;
    }
  };
  /** A tool as the app and the AI see it: name, reads or writes, what it does, its input's JSON Schema. */
  const toolInfo = (t: ToolDef) => ({ name: t.name, access: t.access, description: t.description, input: t.inputSchema ?? schemaOf(t.input) });
  const moduleTypes = () => {
    const r = e.registry;
    return [
      ...[...r.connectors.values()].map((m) => ({ kind: "connector" as const, name: m.type, title: m.title, description: m.description, secrets: m.secrets ?? [], secretHelp: m.secretHelp ?? {}, secretWhen: m.secretWhen ?? {}, schema: schemaOf(m.configSchema), querySchema: schemaOf(m.intakeQuery), itemData: m.itemData ?? null, pipelineSchema: schemaOf(m.pipelineSchema), codeHost: m.codeHost ?? null, wholeResults: !!m.wholeResults, trustGate: !!m.trustGate, hideable: !!m.hideable, answerable: !!m.answerable, tools: m.toolList ? m.toolList().map(toolInfo) : null })),
      ...[...r.functions.values()].map((m) => ({ kind: "function" as const, name: m.name, title: m.title, description: m.description, step: m.step, outputs: m.outputs, writes: m.writes ?? {}, secrets: [] as string[], secretHelp: {}, schema: schemaOf(m.configSchema) })),
      ...[...r.providers.values()].map((m) => ({ kind: "provider" as const, name: m.type, title: m.title, description: m.description, secrets: m.secrets ?? [], secretHelp: m.secretHelp ?? {}, schema: schemaOf(m.configSchema) })),
    ];
  };

  const secretScope = (scope: unknown) => {
    if (scope !== "connector" && scope !== "provider" && scope !== "project") throw bad("Scope is connector, provider or project.");
    return scope;
  };

  return {
    ...configCommands("pipeline"),
    ...configCommands("preset"),
    ...configCommands("connector"),
    ...configCommands("provider"),
    ...configCommands("project"),

    // ── a project's workspace ──
    "project.preview": {
      access: "read",
      summary: "What an agent step in a project starts with: its folder, branch, setup, folders, variables (secret values hidden), shell commands and what it may do in a repo ({id, repo?}).",
      run: async (a: { id: string; repo?: string }) => {
        const p = s.getConfig("project", resolve("project", a.id))!;
        const entry = a.repo ? p.workspace?.repos.find((r) => r.repo.toLowerCase() === a.repo!.toLowerCase()) : p.workspace?.repos[0];
        const secrets = (await e.secrets.list()).filter((n) => n.startsWith(secretName("project", p.id, ""))).map((n) => n.slice(secretName("project", p.id, "").length));
        return {
          repo: entry?.repo ?? null,
          ...projectPreview(p, d.home, entry ? { repo: entry.repo, connector: entry.connector, path: entry.path ?? null, defaultBranch: entry.defaultBranch ?? "the default branch" } : null, secrets, e.worktreeFolder),
        };
      },
    },
    "project.repo-choices": {
      access: "read",
      summary: "The repos each code connection's (GitHub, Azure DevOps) account can reach, to add to a project, with the local checkout Night Shift knows for each ({connector?}).",
      run: async (a: { connector?: string }) => {
        // Checkouts moved from old GitHub connections, by owner/name (GitHub's only).
        const known = s.setting<Record<string, { path?: string; defaultBranch?: string }>>("github.checkouts", {});
        const out = [];
        const hostOf = (type: string) => e.registry.connectors.get(type)?.codeHost;
        for (const c of s.listConfig("connector").filter((x) => hostOf(x.type) && x.enabled && (!a.connector || x.id === a.connector))) {
          const host = hostOf(c.type)!;
          const mine = c.type === "github" ? known : {};
          try {
            const repos = (await e.gateway.callAsOwner(c.id, "account_repos", {})) as { repo: string; private: boolean; defaultBranch: string }[];
            out.push({ connector: c.id, name: c.name, type: c.type, host, repos: repos.map((r) => ({ ...r, ...mine[r.repo.toLowerCase()] })) });
          } catch (err) {
            out.push({ connector: c.id, name: c.name, type: c.type, host, repos: [], error: (err as Error).message });
          }
        }
        return { connections: out, known };
      },
    },
    "project.log": {
      access: "read",
      summary: "A project's log, newest first ({id, before?, limit? (default 100), level?, pipeline?, q?}). `more` says whether older entries remain.",
      run: (a: { id: string; before?: number; limit?: number; level?: string; pipeline?: string; q?: string }) => {
        const project = resolve("project", a.id);
        const limit = Math.min(Math.max(Math.floor(Number(a.limit)) || 100, 1), 500);
        if (a.level !== undefined && a.level !== "" && !(LOG_LEVELS as readonly string[]).includes(a.level)) throw bad(`Level is one of ${LOG_LEVELS.join(", ")}.`);
        const rows = s.projectLog({
          project,
          limit: limit + 1,
          ...(a.before ? { before: Number(a.before) } : {}),
          ...(a.level ? { level: a.level } : {}),
          ...(a.pipeline ? { pipeline: String(a.pipeline) } : {}),
          ...(typeof a.q === "string" && a.q.trim() ? { q: a.q.trim() } : {}),
        });
        const pipelines = new Map(s.listConfig("pipeline").map((p) => [p.id, p.name]));
        const entries: ProjectLogEntry[] = rows.slice(0, limit).map((r) => ({
          ...r,
          pipelineName: r.pipeline ? (pipelines.get(r.pipeline) ?? r.pipeline) : null,
          workTitle: r.workId ? (s.work(r.workId)?.title ?? null) : null,
        }));
        return { entries, more: rows.length > limit };
      },
    },
    "project.log-write": {
      access: "write",
      summary: "Writes an entry to a project's log ({id, text, title?, level? info|success|warning|error}). It has no pipeline or item.",
      run: (a: { id: string; text: string; title?: string; level?: string }) => {
        const project = resolve("project", a.id);
        const text = scrub(typeof a.text === "string" ? a.text : "") as string;
        if (!text.trim()) throw bad("What should the entry say? (text)");
        const level = a.level ?? "info";
        if (!(LOG_LEVELS as readonly string[]).includes(level)) throw bad(`Level is one of ${LOG_LEVELS.join(", ")}.`);
        const title = typeof a.title === "string" ? (scrub(a.title.trim().slice(0, 300)) as string) : "";
        return { id: e.writeProjectLog({ project, level, title: title || null, text: text.trim().slice(0, 20_000) }) };
      },
    },
    "project.summary": {
      access: "read",
      summary: "What was done in a project over a range ({id, from?, to?} in ms; none is all time): items done, failed, cancelled and active, open needs, success rate, median time to done, AI cost and calls, log counts, a breakdown by pipeline and the last 20 finished items.",
      run: (a: { id: string; from?: number; to?: number }) => projectSummary(e, resolve("project", a.id), a.from === undefined ? 0 : Number(a.from), a.to === undefined ? undefined : Number(a.to)),
    },
    "project.worktrees": {
      access: "read",
      summary: "The git worktrees a project's items have open ({id}), newest first.",
      run: (a: { id: string }) => e.openWorktrees(resolve("project", a.id)),
    },
    "project.backup": {
      access: "write",
      summary: "Backs a project up to its repo now, without the wait ({id}). Returns the result: commit, branch, pull request, what changed, or the error.",
      run: async (a: { id: string }) => {
        const id = resolve("project", a.id);
        if (!s.getConfig("project", id)?.backup) throw bad("This project has no backup settings. Set them in Projects → Settings.");
        return e.backups.now(id);
      },
    },
    "project.backup-status": {
      access: "read",
      summary: "The last backup of a project and whether another is waiting ({id}).",
      run: (a: { id: string }) => e.backups.status(resolve("project", a.id)),
    },
    "project.try-worktree": {
      access: "write",
      summary: "Makes a test worktree of one of a project's repos where its worktrees go, runs the setup command in it, then removes it. No AI is used ({id, repo}).",
      run: async (a: { id: string; repo: string }) => {
        const p = s.getConfig("project", resolve("project", a.id))!;
        const entry = p.workspace?.repos.find((r) => r.repo.toLowerCase() === String(a.repo ?? "").toLowerCase());
        if (!entry) throw bad(`${a.repo} isn't one of ${p.name}'s repos.`);
        if (!entry.path) throw bad(`Set where ${entry.repo} is checked out on this computer: its local checkout, on the repo in ${p.name}.`);
        const info = { repo: entry.repo, path: entry.path, defaultBranch: entry.defaultBranch ?? ((await e.gateway.callAsOwner(entry.connector, "repo_info", { repo: entry.repo })) as { defaultBranch: string }).defaultBranch };
        const dir = path.join(worktreeRoot(p, d.home, info.path, "try", String(Date.now()), e.worktreeFolder), "repo");
        const started = Date.now();
        await addWorktree({ checkout: info.path, dir, defaultBranch: info.defaultBranch });
        try {
          const setup = setupOf(p, entry.connector, entry.repo);
          const pe = await e.projectEnv(p);
          const r = setup ? await runSetup(setup, dir, pe.env, { hide: pe.hide }) : { ok: true, output: "", ms: 0 };
          return { ok: r.ok, dir, setup: setup ?? null, output: r.output, ms: Date.now() - started };
        } finally {
          // A test worktree holds nobody's work: it goes even with files the setup made.
          await removeWorktree(info.path, dir, { force: true });
          await removeFolder(path.dirname(dir));
        }
      },
    },

    // ── providers ──
    "provider.program": {
      access: "read",
      summary: "Shows the Claude Code or Codex program a saved account uses, and its version.",
      run: async (a: { name: string }) => {
        const provider = s.getConfig("provider", resolve("provider", a.name));
        const detect = provider?.type === "codex" ? detectCodex : provider?.type === "claude-code" ? detectClaude : null;
        if (!provider || !detect) throw bad("Choose a Claude Code or Codex account.");
        const command = (provider.config as { command?: string[] }).command;
        return detect(command);
      },
    },
    "provider.status": {
      access: "read",
      summary: "Checks each AI provider's sign-in now, and shows usage-limit pauses.",
      run: async (a: { name?: string }) => e.ai.checkStatus(true, a.name ? resolve("provider", a.name) : undefined),
    },
    "provider.test": {
      access: "write",
      summary: "Checks a provider's sign-in, then asks it one tiny question (uses a little of your quota).",
      run: async (a: { name: string }) => {
        const id = resolve("provider", a.name);
        const st = (await e.ai.checkStatus(true, id))[id];
        if (!st?.ok) return { status: st, answer: null };
        const answer = await e.ai.ask(id, { prompt: 'Reply with {"ok": true}.', schema: (zz) => zz.object({ ok: zz.boolean() }) }, { task: "test" });
        return { status: st, answer };
      },
    },
    // ── models ──
    "models.list": {
      access: "read",
      summary: "Each provider's models from its vendor (cached a day), with capabilities, prices (priceFrom: vendor, built-in, earlier or owner) and, for an alias, aliasOf: the version it uses now. refresh: list again and read the vendors' price pages.",
      run: async (a: { provider?: string; refresh?: boolean }) => {
        const out: Record<string, unknown> = {};
        for (const p of s.listConfig("provider")) {
          if (a.provider && p.id !== resolve("provider", a.provider)) continue;
          try {
            const models = await e.ai.models(p.id, !!a.refresh);
            // listedAt: when the list was last read from the vendor (older than a refresh: that refresh failed).
            out[p.id] = { name: p.name, type: p.type, models, listedAt: e.ai.listedAt(p.id) };
          } catch (err) {
            out[p.id] = { name: p.name, type: p.type, error: (err as Error).message, models: [] };
          }
        }
        return out;
      },
    },
    "models.routing": {
      access: "read",
      summary: "Each job's chain (task kind → ordered provider/model steps, with a stand-in's daily cap and switch-back). `routing` is what's saved; `chains` is what each job uses now (its own, else the default); with a project's id, only the accounts it may use.",
      run: (a: { project?: string } = {}) => ({ tasks: [...TASK_KINDS], routing: e.ai.routing(), chains: Object.fromEntries(TASK_KINDS.map((t) => [t, e.ai.chainFor(t, a?.project)])) }),
    },
    "models.set-routing": {
      access: "write",
      summary:
        'Sets a job chain, e.g. {"task":"build","choices":[{"provider":"claude-code","model":"opus"},{"provider":"anthropic","model":"claude-opus-5-5","maxDailyUsd":5,"switchBack":true}]}. A later step stands in while an earlier one is held, within its maxDailyUsd a day. Empty clears it (back to the default chain); {"off":true} turns the job off.',
      run: (a: { task: string; choices?: { provider: string; model?: string; maxDailyUsd?: number; switchBack?: boolean }[]; off?: boolean }) => {
        if (!a.task) throw bad("Give a task kind.");
        const choices = a.off
          ? []
          : (a.choices ?? []).map((c) => {
              if (c.maxDailyUsd !== undefined && !(typeof c.maxDailyUsd === "number" && c.maxDailyUsd > 0)) throw bad("maxDailyUsd is a number of dollars above 0.");
              return {
                provider: resolve("provider", c.provider),
                ...(c.model ? { model: c.model } : {}),
                ...(c.maxDailyUsd !== undefined ? { maxDailyUsd: c.maxDailyUsd } : {}),
                ...(c.switchBack === false ? { switchBack: false } : {}),
              };
            });
        e.ai.setRouting(a.task, choices, !!a.off);
        return { task: a.task, choices, off: !!a.off };
      },
    },
    "models.offer": {
      access: "write",
      summary: "Turns a model on or off in every model list (off: not offered, nor picked by capability or newest:).",
      run: (a: { provider: string; model: string; offered: boolean }) => {
        e.ai.setOffered(resolve("provider", a.provider), a.model, a.offered !== false);
        return { ok: true };
      },
    },
    "provider.today": {
      access: "read",
      summary: "Each AI provider's spend today (billed dollars) and whether it's held right now.",
      run: () =>
        Object.fromEntries(
          s.listConfig("provider").map((p) => {
            const b = e.ai.blocked(p.id);
            return [p.id, { usd: s.spend({ from: periodStart("day", Date.now()), provider: p.id }).usd, held: b ? { code: b.code, text: b.message } : null }];
          }),
        ),
    },
    "provider.limits": {
      access: "read",
      summary:
        "Each AI account's usage-limit windows (5-hour, weekly) as last read from Claude Code / Codex during an agent run: {name, type, kind: subscription|api|prepaid|unknown, at, windows[{kind, label, usedPct, resetsAt, state, remainingUsd, topOffUsd}], pausedUntil}. API-key accounts have no windows. Subscription windows come from Claude Code / Codex during an agent run (Night Shift never asks the vendor between runs); a prepaid TypeSafe account has one credit window, read from TypeSafe on each status check.",
      run: (a: { name?: string }) =>
        Object.fromEntries(
          s
            .listConfig("provider")
            .filter((p) => !a.name || p.id === resolve("provider", a.name))
            .map((p) => {
              const auth = (p.config as { auth?: string } | undefined)?.auth;
              const kind = p.type === "claude-code" || p.type === "codex" ? (auth === "api_key" ? "api" : "subscription") : p.type === "anthropic" || p.type === "openai" || p.type === "gemini" ? "api" : p.type === "typesafe" ? "prepaid" : "unknown";
              const lim = kind === "api" ? null : e.ai.limitsOf(p.id);
              if (lim && kind === "prepaid") {
                const top = Number((p.config as { topOffUsd?: number } | undefined)?.topOffUsd ?? 25);
                lim.windows = lim.windows.map((w) => (w.kind === "credit" && typeof w.remainingUsd === "number" ? creditWindow(w.remainingUsd, top) : w));
              }
              const paused = e.ai.pausedUntil(p.id);
              return [p.id, { name: p.name, type: p.type, kind, ...(lim ? { at: lim.at } : {}), windows: lim?.windows ?? [], ...(paused ? { pausedUntil: new Date(paused).toISOString() } : {}) }];
            }),
        ),
    },
    "models.tag": {
      access: "write",
      summary: "Sets a model's capabilities (replacing what its provider reports); null clears it.",
      run: (a: { provider: string; model: string; capabilities: Capability[] | null }) => {
        e.ai.setTags(resolve("provider", a.provider), a.model, a.capabilities ?? null);
        return { ok: true };
      },
    },
    "models.price": {
      access: "write",
      summary: "Sets your price for a model (it wins over the vendor's): dollars per million input/output/cacheRead/cacheWrite tokens, per image, and longContext {above, ...rates} for a question whose prompt is over `above` tokens. null clears it (back to the vendor's).",
      run: (a: { provider: string; model: string; price: Price | null }) => {
        e.ai.setPrice(resolve("provider", a.provider), a.model, a.price ?? null);
        return { ok: true };
      },
    },
    "models.decide": {
      access: "write",
      summary: "Asks the decision maker to pick one choice (a test of the decide task's models).",
      run: (a: { question: string; choices: string[] | Record<string, string>; context?: string }) => e.ai.decide({}, a, { task: "decide" }),
    },

    "budgets.list": {
      access: "read",
      summary: "Budgets with this period's spend.",
      run: () => ({
        budgets: e.ai.budgets.list().map((b) => {
          const st = e.ai.budgets.state(b);
          return { ...b, spent: st.spent, unknownCalls: st.unknownCalls, resetsAt: st.resetsAt, state: b.enabled ? st.state : "off", text: e.ai.budgets.describe(st) };
        }),
      }),
    },
    "retention.get": {
      access: "read",
      summary: "How long transcripts and full logs are kept, and the disk transcripts use.",
      run: () => ({ transcriptDays: retentionDays(s), logDays: s.setting(LOG_DAYS_KEY, LOG_DAYS_DEFAULT), projectLogDays: s.setting<number>(PROJECT_LOG_DAYS_KEY, 0), disk: transcriptDisk(e.home) }),
    },
    "retention.set": {
      access: "write",
      summary: "Days to keep transcripts of finished work, and full step and AI logs (0 keeps them forever). Cost, timing and each run's path are always kept.",
      run: (a: { transcriptDays?: number; logDays?: number; projectLogDays?: number }) => {
        const days = (v: unknown) => {
          const n = Number(v);
          if (!Number.isInteger(n) || n < 0 || n > 36500) throw bad("Days must be a whole number, 0 or more (0 keeps them forever).");
          return n;
        };
        if (a.transcriptDays !== undefined) s.setSetting(RETENTION_KEY, days(a.transcriptDays));
        if (a.logDays !== undefined) s.setSetting(LOG_DAYS_KEY, days(a.logDays));
        if (a.projectLogDays !== undefined) s.setSetting(PROJECT_LOG_DAYS_KEY, days(a.projectLogDays));
        return { transcriptDays: retentionDays(s), logDays: s.setting(LOG_DAYS_KEY, LOG_DAYS_DEFAULT), projectLogDays: s.setting<number>(PROJECT_LOG_DAYS_KEY, 0), pruned: e.prune() };
      },
    },
    "limits.get": {
      access: "read",
      summary: "How many steps may run at once across all pipelines (machineCap).",
      run: () => ({ machineCap: s.setting("machineCap", 4) }),
    },
    "limits.set": {
      access: "write",
      summary: "Sets how many steps may run at once across all pipelines (machineCap, 1 to 32). Running steps finish; the next ones wait for a free slot.",
      run: (a: { machineCap?: number }) => {
        const n = Number(a.machineCap);
        if (!Number.isInteger(n) || n < 1 || n > 32) throw bad("Steps at once must be a whole number from 1 to 32.");
        s.setSetting("machineCap", n);
        return { machineCap: n };
      },
    },
    "worktrees.get": {
      access: "read",
      summary: "The app's default worktree folder (folder; null: Night Shift's data folder) and the data folder used without one (dataFolder).",
      run: () => ({ folder: e.worktreeFolder ?? null, dataFolder: path.join(e.home, "workspaces") }),
    },
    "worktrees.set": {
      access: "write",
      summary: "Sets the app's default worktree folder ({folder}: a full path; empty: Night Shift's data folder). Projects whose worktrees go in the default folder make them in <folder>/<project id>; new worktrees only.",
      run: (a: { folder?: string | null }) => {
        const f = String(a.folder ?? "").trim();
        if (f && !path.isAbsolute(f)) throw bad("Give the full path of the folder, e.g. D:\\worktrees.");
        s.setSetting(WORKTREE_FOLDER_KEY, f || null);
        return { folder: f || null, dataFolder: path.join(e.home, "workspaces") };
      },
    },
    "programs.check": {
      access: "read",
      summary: "Checks whether Claude Code and Codex are installed on this computer, and how to install them.",
      run: (a: { fresh?: boolean }) => checkPrograms({ freshPath: !!a?.fresh }),
    },
    "owner.get": { access: "read", summary: "Who Ask me steps go to, and how they're told a question is waiting.", run: () => e.owner },
    "owner.set": {
      access: "write",
      summary: "Sets the owner: name, and optionally notify {connector, tool, input} (input may use {{question}}, {{title}}, {{id}}, {{pipeline}}, {{url}}).",
      run: (a: OwnerSettings) => {
        const o: OwnerSettings = { ...(a.name ? { name: String(a.name) } : {}) };
        if (a.notify) {
          if (!s.getConfig("connector", a.notify.connector)) throw bad(`No connector "${a.notify.connector}".`);
          if (!a.notify.tool) throw bad("Say which tool tells you.");
          o.notify = { connector: a.notify.connector, tool: a.notify.tool, input: a.notify.input ?? {} };
        }
        s.setSetting(OWNER_KEY, o);
        return o;
      },
    },
    "budgets.set": {
      access: "write",
      summary: "Replaces the budgets ({id, scope: app|project|pipeline|provider, target?, period: day|week|month, limitUsd, warnAt?, includeEquivalent?, enabled?}). There are no per-item ceilings: every step's cost is shown instead.",
      run: (a: { budgets?: unknown }) => {
        if (a.budgets !== undefined) {
          try {
            e.ai.budgets.set(a.budgets);
          } catch (err) {
            throw bad((err as Error).message);
          }
        }
        // Project budgets are part of a project's backup; they live in settings, so no config change tells it.
        e.backups.touchedAll();
        e.tick();
        return { ok: true };
      },
    },
    "limits.list": {
      access: "read",
      summary: "What holds AI work right now: usage-limit pauses, sign-in problems, providers that aren't answering and budgets.",
      run: () => {
        const rows: { kind: string; name: string; state: string; detail: string; until?: number }[] = [];
        for (const p of s.listConfig("provider")) {
          const b = e.ai.blocked(p.id);
          const fo = e.ai.failoverTargets(p.id);
          const detail = (b?.message ?? "available") + (fo.length ? `; fails over to ${fo.join(", then ")}` : "");
          rows.push({ kind: "provider", name: p.name, state: b ? BLOCK_STATE[b.code] : "ok", detail, ...(b ? { until: b.until } : {}) });
        }
        for (const st of e.ai.budgets.states())
          rows.push({ kind: "budget", name: st.budget.id, state: st.state, detail: `${e.ai.budgets.describe(st)}; resets ${new Date(st.resetsAt).toLocaleString()}${st.unknownCalls ? `; ${st.unknownCalls} calls with unknown cost` : ""}`, until: st.resetsAt });
        return rows;
      },
    },
    "provider.sign-in": {
      access: "write",
      summary: "Opens a provider's own sign-in (e.g. Claude Code's login in a console window). Work waiting on it goes on once it's signed in.",
      run: async (a: { name: string }) => e.signIn(resolve("provider", a.name)),
    },
    "provider.clear-pause": {
      access: "write",
      summary: "Lifts a provider's usage-limit pause early (e.g. after you add credits).",
      run: (a: { name: string }) => {
        const id = resolve("provider", a.name);
        e.ai.clearPause(id);
        e.wakeHeld();
        return { ok: true };
      },
    },

    // ── work ──
    "work.transcript": {
      access: "read",
      summary: "The AI runs of a work item: their steps (the agent's words and tool calls), or the raw lines with full.",
      run: (a: { id: unknown; full?: boolean; session?: string }) => {
        const id = num(a.id);
        if (!s.work(id)) throw bad(`No work item #${id}`);
        return transcriptOf(id, a);
      },
    },
    "work.research-data": {
      access: "read",
      summary: "A work item's problems, compact and failures first, for /research: the item, branches, failed and latest step runs, failed AI calls, needs, timeline, transcript tail and fields.",
      run: (a: { id: unknown }) => {
        const w = s.work(num(a.id));
        if (!w) throw bad(`No work item #${a.id}`);
        const cut = (v: unknown, n: number) => {
          const t = typeof v === "string" ? v : v == null ? "" : JSON.stringify(v);
          return t.length > n ? `${t.slice(0, n)}… (cut)` : t;
        };
        const view = s.view(w);
        const runs = e.runs.stepRuns(w.id);
        const failed = runs.filter((r) => !!r.error || r.status === "error");
        // Many failures: the first few (the cause) and the latest ones.
        const failedShown = failed.length > 20 ? [...failed.slice(0, 10), ...failed.slice(-10)] : failed;
        const slim = (r: (typeof runs)[number], errMax: number) => ({ id: r.id, step: r.step, kind: r.kind, attempt: r.attempt, status: r.status, output: r.output ? cut(r.output, 500) : null, error: r.error ? cut(r.error, errMax) : null, startedAt: r.started_at, endedAt: r.ended_at, costUsd: r.cost_usd });
        const lastRuns = runs.slice(-15);
        const ai = s.aiCalls(w.id) as unknown as { id: number; ok: number; error: string | null; cost_usd: number | null; session_id: string | null; worker: string | null; model: string | null; provider: string; at: number; stage: string | null }[];
        const aiFailed = ai.filter((c) => c.ok === 0);
        const aiFailedShown = (aiFailed.length > 20 ? [...aiFailed.slice(0, 10), ...aiFailed.slice(-10)] : aiFailed).map((c) => ({ id: c.id, at: c.at, provider: c.provider, model: c.model, worker: c.worker, stage: c.stage, error: cut(c.error, 1000) }));
        const aiOk = ai.filter((c) => c.ok !== 0);
        const needs = s.listNeeds({ workId: w.id });
        const openNeeds = needs
          .filter((n) => n.status === "open")
          .map((n) => ({
            id: n.id,
            stage: n.stage,
            worker: n.worker,
            question: cut(n.question, 2000),
            choices: n.choices ? JSON.parse(n.choices) : null,
            actions: s.actions(n.id).map((x) => ({ connector: x.connector, tool: x.tool, summary: cut(x.summary, 500), status: x.status, input: cut(x.input, 1000), error: x.error ? cut(x.error, 500) : null })),
          }));
        const closedNeeds = needs
          .filter((n) => n.status !== "open")
          .slice(-5)
          .map((n) => ({ stage: n.stage, worker: n.worker, status: n.status, answer: n.answer ? cut(n.answer, 500) : null }));
        // The newest AI session of the latest failed AI call (else the latest call that has one): its last events.
        const sess = [...aiFailed, ...ai].reverse().find((c) => c.session_id)?.session_id ?? null;
        const sessions = transcriptOf(w.id, {}) as unknown as { session: string; steps?: unknown[] }[];
        const tail = (sess ? sessions.find((x) => x.session.startsWith(sess) || sess.startsWith(x.session)) : undefined) ?? sessions.at(-1);
        const fields = w.graph_version != null ? e.itemFields(w) : undefined;
        const timeline = s.timeline(w.id) as unknown as unknown[];
        const result: Record<string, unknown> = {
          item: {
            id: w.id,
            title: w.title,
            description: cut(w.description, 4000),
            pipeline: w.pipeline,
            graphVersionLabel: e.runs.labelOf(w.pipeline, w.graph_version),
            stage: w.stage,
            reason: w.reason,
            outcome: w.outcome,
            running: e.isRunning(w.id),
            attempts: w.attempts,
            notBefore: w.not_before,
            origin: { connector: w.origin_connector, ref: w.origin_ref, url: w.origin_url },
            // Worked out here because originData below is cut and may no longer parse.
            ref: w.origin_connector ? itemRef({ connector: w.origin_connector, ref: w.origin_ref, url: w.origin_url, data: safeJson(w.origin_data) }) : null,
            originData: cut(w.origin_data, 4000),
            links: view.links,
          },
          branches: e.runs.branches(w.id),
          appPaused: e.paused,
          pipelinePaused: e.pausedPipelines.includes(w.pipeline),
          failedStepRuns: failedShown.map((r) => slim(r, 2000)),
          failedStepRunCount: failed.length,
          lastStepRuns: lastRuns.map((r) => slim(r, 500)),
          earlierStepRuns: Math.max(0, runs.length - lastRuns.length),
          aiFailed: aiFailedShown,
          aiOther: { count: aiOk.length, costUsd: aiOk.reduce((n, c) => n + (c.cost_usd ?? 0), 0) },
          openNeeds,
          closedNeeds,
          ask: askCard(w),
          timeline: timeline.slice(-30),
          transcriptTail: tail ? { session: tail.session, events: (tail.steps ?? []).slice(-40).map((x) => cut(x, 500)) } : null,
          fields: fields ? Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, cut(v, 1000)])) : undefined,
        };
        // Stay under one attachment's room: drop the least useful parts first, never the failures.
        for (const drop of ["transcriptTail", "fields", "timeline", "lastStepRuns"]) {
          if (JSON.stringify(result).length <= 38_000) break;
          result[drop] = drop === "timeline" ? timeline.slice(-10) : null;
        }
        return result;
      },
    },
    "work.list": {
      access: "read",
      summary: "Lists work items (filters: pipeline, project, stage, active, limit, ref).",
      run: (a: { pipeline?: string; project?: string; stage?: string; active?: boolean; limit?: number; ref?: string }) =>
        s.listWork({ ...workScope(e, a.pipeline ? resolve("pipeline", a.pipeline) : undefined, a.project ? resolve("project", a.project) : undefined), stage: a.stage, active: a.active, limit: a.limit, ref: a.ref ? normRef(String(a.ref)) : undefined }).map((w) => ({
          id: w.id,
          ref: itemRef({ connector: w.origin_connector, ref: w.origin_ref, url: w.origin_url, data: safeJson(w.origin_data) }),
          pipeline: w.pipeline,
          stage: w.stage,
          title: w.title,
          trigger: w.trigger,
          reason: w.reason,
          steps: e.runs.liveBranches(w.id).map((b) => ({ step: b.step, status: b.status })),
          running: e.isRunning(w.id),
          updatedAt: w.updated_at,
          createdAt: w.created_at,
          stageSince: w.stage_since,
        })),
    },
    "work.show": {
      access: "read",
      summary: "One work item: details, links, timeline, questions, stage times and AI calls.",
      run: (a: { id: unknown }) => {
        const w = s.work(num(a.id));
        if (!w) throw bad(`No work item #${a.id}`);
        return {
          ...s.view(w),
          fields: w.graph_version != null ? e.itemFields(w) : undefined,
          graphVersionLabel: e.runs.labelOf(w.pipeline, w.graph_version),
          // What pauses its pipeline (all, project, pipeline, focus) or null: cancel with again is refused while one does.
          heldBy: e.holdOf(s.getConfig("pipeline", w.pipeline)),
          reason: w.reason,
          outcome: w.outcome,
          visits: e.runs.visits(w),
          running: e.isRunning(w.id),
          ask: askCard(w),
          branches: e.runs.branches(w.id),
          steps: e.runs.stepRuns(w.id).map((r) => ({ ...r, input: undefined, result: undefined })),
          timeline: s.timeline(w.id),
          needs: s.listNeeds({ workId: w.id }).map((n) => ({
            ...n,
            choices: n.choices ? JSON.parse(n.choices) : null,
            answer: n.answer ? JSON.parse(n.answer) : null,
            actions: s.actions(n.id).map((x) => ({ ...x, input: JSON.parse(x.input), result: x.result ? JSON.parse(x.result) : null })),
          })),
          stages: s.stageEvents(w.id),
          ai: s.aiCalls(w.id),
        };
      },
    },
    "work.retry-from": {
      access: "write",
      summary: "Carries an item on as the same item from a step you pick (where it stopped, or an earlier one), by default with the pipeline as it is now. Keeps its worktree, sessions and fields.",
      run: (a: { id: unknown; step: string; version?: "current" | "pinned"; note?: string }) => e.retryFrom(num(a.id), { step: String(a.step), version: a.version === "pinned" ? "pinned" : "current", note: a.note }),
    },
    "work.retry-points": { access: "read", summary: "The steps an item can be retried from, where it stopped, and problems to know about.", run: (a: { id: unknown }) => e.retryPoints(num(a.id)) },
    "work.retry": { access: "write", summary: "Retries a failed item, or retries now instead of waiting.", run: (a: { id: unknown }) => (e.retry(num(a.id)), { ok: true }) },
    "work.cancel": {
      access: "write",
      summary:
        "Cancels a work item, undoes what was done for it, then runs the pipeline's When cancelled steps. Then, with retry: true, its trigger may take the source in again at its next check if it still matches; with never: true, this pipeline never takes that source in again; with again: true, it is run again at once from its source with the pipeline as it is now (give at most one of the three). With revert: true, commits it pushed to a branch other items share are reverted too (otherwise they're kept).",
      run: (a: { id: unknown; again?: unknown; retry?: unknown; never?: unknown; revert?: unknown }) => {
        const plan = e.undoPlan(num(a.id));
        e.cancel(num(a.id), { again: a.again === true, retry: a.retry === true, never: a.never === true, revert: a.revert === true });
        return { ok: true, ...plan };
      },
    },
    "work.run-again": { access: "write", summary: "Runs a done, cancelled or failed item again as a new item, from its source, with the pipeline as it is now.", run: (a: { id: unknown }) => ({ id: e.runAgain(num(a.id)) }) },
    "work.undo-again": { access: "write", summary: "Tries again the undo steps that failed when a work item was cancelled.", run: (a: { id: unknown }) => e.undoAgain(num(a.id)) },
    "work.undo-plan": { access: "read", summary: "What cancelling a work item would undo, and what it can't.", run: (a: { id: unknown }) => e.undoPlan(num(a.id)) },
    "work.step": {
      access: "read",
      summary: "One step run in full: what went in, what came out, every AI request and response, and every tool call.",
      run: (a: { id: unknown }) => {
        const r = e.runs.stepRun(num(a.id));
        if (!r) throw bad(`No step run #${a.id}`);
        const j = (v: string | null) => (v ? JSON.parse(v) : null);
        return {
          ...r,
          input: j(r.input),
          result: j(r.result),
          ai: (e.runs.aiCallsFor({ stepRun: r.id }) as { request: string | null; response: string | null }[]).map((c) => ({ ...c, request: j(c.request), response: j(c.response) })),
          tools: (e.runs.toolCalls({ stepRun: r.id }) as { input: string | null; result: string | null }[]).map((c) => ({ ...c, input: j(c.input), result: j(c.result) })),
        };
      },
    },
    "work.release": {
      access: "write",
      summary: "Lets a branch paused before a step go on (branch id), or every branch paused at one step (pipeline and step).",
      run: (a: { branch?: unknown; pipeline?: string; step?: string }) => {
        const r = e.release({ branch: a.branch !== undefined ? num(a.branch, "branch") : undefined, pipeline: a.pipeline ? resolve("pipeline", a.pipeline) : undefined, step: a.step });
        e.tick();
        return r;
      },
    },
    "work.start-now": {
      access: "write",
      summary: "Runs the item now even though its pipeline is stopped.",
      run: (a: { id: unknown }) => {
        e.startNow(num(a.id));
        e.tick();
        return { ok: true };
      },
    },

    // ── Ask me: the build's session, preview and folder while you decide ──
    "ask.list": {
      access: "read",
      summary: "Ask me questions waiting for you, with what each shows.",
      run: () => s.listWork({ stage: "needs_you" }).flatMap((w) => {
        const c = askCard(w);
        return c ? [{ id: w.id, title: w.title, pipeline: w.pipeline, since: w.stage_since, ...c }] : [];
      }),
    },
    "ask.preview": {
      access: "write",
      summary: "Starts (or with stop: true, stops) the Ask me step's preview command in the work's folder.",
      run: (a: { id: unknown; stop?: boolean }) => (a.stop ? { stopped: e.stopPreview(num(a.id)) } : e.startPreview(num(a.id))),
    },
    "ask.open-folder": { access: "write", summary: "Opens the work's folder (its worktree) in the file manager.", run: (a: { id: unknown }) => e.openFolder(num(a.id)) },
    // Write, not read: the Assistant runs read commands by itself, and these act on text from outside.
    "work.reveal-path": {
      access: "write",
      summary: "Shows a path from an item's question in the file manager (never opens or runs it). Relative paths are looked up in the item's folder.",
      run: (a: { id: unknown; path?: unknown }) => revealPath(e.workDirs(num(a.id)), String(a.path ?? "")),
    },
    "work.image": {
      access: "write",
      summary: "Loads an image from a link (http or https) or a path in an item's question and returns it as a data URL, for the pop-up.",
      run: async (a: { id: unknown; url?: unknown; path?: unknown }) => {
        const id = num(a.id);
        const url = typeof a.url === "string" && a.url ? a.url : undefined;
        const p = typeof a.path === "string" && a.path ? a.path : undefined;
        if (!url && !p) throw bad("A url or a path is needed.");
        try {
          return await loadImage(e.workDirs(id), url ? { url } : { path: p });
        } catch (err) {
          throw new CommandFailure("failed", (err as Error).message);
        }
      },
    },
    "ask.open-session": {
      access: "write",
      summary: "Opens the AI work step's own session for you to continue by hand; the item is held by you until you close it.",
      run: (a: { id: unknown }) => e.openSession(num(a.id)),
    },
    "ask.chat": {
      access: "write",
      summary: "Sends a message into the AI work step's own session while an Ask me waits; the reply streams live and lands on the timeline.",
      run: (a: { id: unknown; text?: string }) => e.askChat(num(a.id), String(a.text ?? "")),
    },
    "ask.chat-stop": { access: "write", summary: "Stops the reply to your chat message.", run: (a: { id: unknown }) => ({ stopped: e.askChatStop(num(a.id)) }) },

    // ── needs you ──
    "needs.list": {
      access: "read",
      summary: "Open questions and approvals (all: include resolved).",
      run: (a: { all?: boolean }) =>
        s.listNeeds({ open: !a.all }).map((n) => {
          const w = s.work(n.work_id);
          return { ...n, kind: n.worker.split(":")[0], step: n.worker.split(":").slice(1).join(":"), choices: n.choices ? JSON.parse(n.choices) : null, workTitle: w?.title, workRef: w ? itemRef({ connector: w.origin_connector, ref: w.origin_ref, url: w.origin_url, data: safeJson(w.origin_data) }) : null, pipeline: w?.pipeline, ask: n.status === "open" ? e.askDetails(n.id) : null, actions: s.actions(n.id).map((x) => ({ ...x, input: JSON.parse(x.input) })) };
        }),
    },
    "needs.answer": {
      access: "write",
      summary: "Answers a question.",
      run: (a: { id: unknown; text?: string; choice?: string; answers?: unknown }) => {
        if (a.text === undefined && a.choice === undefined) throw bad("An answer (text or choice) is needed.");
        if (a.answers !== undefined && !(Array.isArray(a.answers) && a.answers.every((x) => Array.isArray(x) && x.every((y) => typeof y === "string")))) throw bad("answers must be a list with one list of strings per question.");
        e.answer(num(a.id), { text: a.text, choice: a.choice, ...(a.answers !== undefined ? { answers: a.answers as string[][] } : {}) });
        e.tick();
        return { ok: true };
      },
    },
    "needs.approve": {
      access: "write",
      summary: "Approves one or more approvals; each runs its actions once.",
      run: async (a: { id?: unknown; ids?: unknown[] }) => {
        const ids = (a.ids ?? (a.id !== undefined ? [a.id] : [])).map((x) => num(x));
        if (!ids.length) throw bad("Which approval?");
        const out: { id: number; ok: boolean; error?: string }[] = [];
        for (const id of ids) {
          try {
            await e.approve(id);
            out.push({ id, ok: true });
          } catch (err) {
            out.push({ id, ok: false, error: (err as Error).message });
          }
        }
        if (out.every((o) => !o.ok)) throw new CommandFailure("failed", out.map((o) => `#${o.id}: ${o.error}`).join("\n"));
        return out;
      },
    },
    "needs.reject": {
      access: "write",
      summary: "Rejects an approval; the function runs again and sees your note.",
      run: (a: { id: unknown; note?: string }) => (e.reject(num(a.id), a.note), { ok: true }),
    },

    // ── pipelines ──
    "pipeline.check": {
      access: "read",
      summary: "Checks a pipeline (saved, by id, or a config not yet saved): its errors and warnings.",
      run: (a: { id?: string; config?: unknown }) => {
        const p = a.config !== undefined ? (validate("pipeline", a.config) as PipelineConfig) : s.getConfig("pipeline", resolve("pipeline", a.id))!;
        return problemsOf(p);
      },
    },
    "pipeline.requirements": {
      access: "read",
      summary: "What a pipeline needs set up on its code host (labels, issue types) and whether it's there: {id} or {config}. Returns {items: [{kind, name, connector, host, repo, status: present|missing|unknown|unresolved, usedBy, color?, description?, error?, madeOnUse?}], canCreate}. A failed read gives unknown, never an error.",
      run: async (a: { id?: string; config?: unknown }) => {
        const p = pipelineOf(a);
        return checkRequirements(p, requirementsDeps(p));
      },
    },
    "pipeline.setup": {
      access: "write",
      summary: "Makes the labels a pipeline needs that its GitHub connections don't have yet: {id | config, labels?: [{connector, repo, name}] (only these)}. Checks again first. Returns {results: [{connector, repo, name, result: created|exists|failed, error?}]}. Issue types, Azure DevOps tags and names with item fields are never made.",
      run: async (a: { id?: string; config?: unknown; labels?: { connector: string; repo: string; name: string }[] }) => {
        const p = pipelineOf(a);
        return setupRequirements(p, requirementsDeps(p), a.labels);
      },
    },
    "pipeline.start": {
      access: "write",
      summary: "Starts a pipeline: its triggers are watched and its items run. A pipeline with errors doesn't start, and nor does one that is Not reviewed (pipeline.mark-reviewed first).",
      run: (a: { id: string }) => {
        const id = resolve("pipeline", a.id);
        needProject(s.getConfig("pipeline", id)!);
        try {
          e.setRunning(id, true);
        } catch (err) {
          throw bad((err as Error).message);
        }
        return { id, running: true };
      },
    },
    "pipeline.mark-reviewed": {
      access: "write",
      summary: "Marks a pipeline reviewed: it stops showing Not reviewed and can be started. Pipelines added from a sample, copied or upgraded are not reviewed until then, so someone goes through every step before they start. A running pipeline that an upgrade paused is resumed ({resumed: true}); a pause of the owner's stays.",
      run: (a: { id: string }) => {
        const id = resolve("pipeline", a.id);
        const { unreviewed: _u, ...p } = s.getConfig("pipeline", id)!; // resolve throws for an unknown id
        s.putConfig("pipeline", p);
        const resumed = e.resumeAfterReview(id);
        return { id, reviewed: true, ...(resumed ? { resumed: true } : {}) };
      },
    },
    "pipeline.stop": {
      access: "write",
      summary: "Stops a pipeline: nothing new comes in, and its items wait where they are. It also lifts the pipeline's own pause, so Start alone runs it again.",
      run: (a: { id: string }) => {
        const id = resolve("pipeline", a.id);
        const resumed = e.setRunning(id, false);
        return { id, running: false, ...(resumed ? { resumed: true } : {}) };
      },
    },
    "pipeline.pause": {
      access: "write",
      summary: "Pauses one pipeline's intake: its triggers aren't checked and nothing new is taken in, while items already in it run through to the end (Start now and test items run too). Not saved in the pipeline.",
      run: (a: { id: string }) => {
        const id = resolve("pipeline", a.id);
        e.setPipelinePaused(id, true);
        return { id, paused: true };
      },
    },
    "pipeline.resume": {
      access: "write",
      summary: "Lifts a pipeline's own pause. Not while it is Not reviewed: Mark reviewed first.",
      run: (a: { id: string }) => {
        const id = resolve("pipeline", a.id);
        const p = s.getConfig("pipeline", id)!;
        if (p.unreviewed && e.pausedPipelines.includes(id)) throw bad(`${p.name} is Not reviewed: go through every step, then press Mark reviewed${e.reviewPaused.includes(id) ? ", which resumes it" : " before you resume it"}.`);
        e.setPipelinePaused(id, false);
        return { id, paused: false };
      },
    },
    "pipeline.focus": {
      access: "write",
      summary: "Limits this session to the named pipelines: every other pipeline is held (like a pause) until the focus is lifted or Night Shift quits. ids null or [] lifts it. Not saved. This is what `ns run --only` sets.",
      run: (a: { ids?: string[] | null }) => {
        const ids = a.ids && a.ids.length ? a.ids.map((x) => resolve("pipeline", x)) : null;
        e.setFocus(ids);
        return { focus: e.focusIds };
      },
    },
    "pipeline.live": {
      access: "read",
      summary: "For the canvas: whole-pipeline item counts (active, running, waiting, needs you, done and failed in the last day), live counts per step, the items behind them, items per line in the last day, per-step time and cost, and the pipeline's problems.",
      run: (a: { id: string; days?: number }) => {
        const p = s.getConfig("pipeline", resolve("pipeline", a.id))!;
        return {
          summary: e.runs.liveSummary(p.id, (id) => e.isRunning(id)),
          live: e.runs.liveCounts(p.id),
          items: e.runs.liveItems(p.id),
          lines: e.runs.edgeCounts(p.id, e.now() - 86_400_000),
          stats: e.runs.stepStats(p.id, a.days ?? 30),
          problems: problemsOf(p),
          attention: [...e.attention.entries()].filter(([k]) => k.startsWith(`trigger:${p.id}:`)).map(([key, v]) => ({ key, ...v })),
          triggers: e.triggerTimes(p),
          running: p.running,
          paused: e.isOnHold(p),
          pausedBy: e.holdOf(p),
          ...(e.reviewPaused.includes(p.id) ? { pausedForReview: true } : {}),
          version: versionInfo(p.id),
        };
      },
    },
    "pipeline.analysis-data": {
      access: "read",
      summary: "Figures for every run of the pipeline as it is saved now (its current version: every run of a graph identical to it, positions aside): items, and per step time, cost, retries, errors, outputs taken, AI models and tokens, tools. Test items are counted apart. Reads only.",
      run: (a: { id: string }) => {
        const p = s.getConfig("pipeline", resolve("pipeline", a.id))!;
        const data = e.runs.versionAnalysis(p.id, p);
        const steps = Object.fromEntries(
          Object.entries(data.steps).map(([id, st]) => {
            const def = p.steps.find((x) => x.id === id);
            const { waitMsAvg, ...rest } = st;
            return [id, { kind: def?.kind ?? null, model: def && (def.kind === "decision" || def.kind === "build") ? def.model : null, ...rest, ...(def?.kind === "ask" ? { waitMsAvg } : {}) }];
          }),
        );
        return { pipeline: { id: p.id, name: p.name, project: p.project ?? null, running: p.running, maxItems: p.maxItems ?? null, retries: p.retries ?? null }, ...data, steps };
      },
    },
    "models.prices": {
      access: "read",
      summary: "A compact price list: per provider, each model's dollars per million tokens (input, output, cache read and write). At most 40 models a provider.",
      run: async () => {
        const out: Record<string, unknown> = {};
        for (const p of s.listConfig("provider")) {
          try {
            const models = (await e.ai.models(p.id, false)).slice(0, 40);
            out[p.id] = {
              name: p.name,
              models: models.map((m) => ({ id: m.id, ...(m.aliasOf ? { aliasOf: m.aliasOf } : {}), input: m.price?.input ?? null, output: m.price?.output ?? null, cacheRead: m.price?.cacheRead ?? null, cacheWrite: m.price?.cacheWrite ?? null, priceFrom: m.priceFrom ?? null })),
            };
          } catch (err) {
            out[p.id] = { name: p.name, error: (err as Error).message };
          }
        }
        return out;
      },
    },
    "pipeline.overview": {
      access: "read",
      summary: "One row per pipeline, in name order: name, description, running or not, unreviewed (when not marked reviewed yet), update (when a newer version of the sample it was made from is available: {sample, title, from, to, upgrade, group?}), items in flight, needs you, today's runs, average cost and run time of a finished item, starts and ends in the last hour, and a trend (the current version's average cost and run time against the previous version with finished items, or null).",
      run: () =>
        s.listConfig("pipeline").map((p) => ({ id: p.id, name: p.name, description: p.description ?? "", project: p.project ?? null, running: p.running, ...(p.unreviewed ? { unreviewed: true } : {}), ...updateField(p), paused: e.pausedPipelines.includes(p.id), ...(e.reviewPaused.includes(p.id) ? { pausedForReview: true } : {}), held: e.isOnHold(p), heldBy: e.holdOf(p), steps: p.steps.length, errors: problemsOf(p).filter((x) => x.level === "error").length, version: versionInfo(p.id), ...e.runs.overview(p.id), trend: e.runs.versionTrend(p.id) })).sort(byPipelineName),
    },
    "pipeline.update-status": {
      access: "read",
      summary: "Whether a newer version of the sample a pipeline was made from is available: {id} gives {update: {sample, title, from, to, upgrade, group?} or null, setIds: the ids of the other pipelines in its project with an upgradable update of the same group, left: the names of those with one that can only be started over (made before sample versions were tracked)}.",
      run: (a: { id: string }) => {
        const p = s.getConfig("pipeline", resolve("pipeline", a.id))!;
        const update = updateOf(p);
        const mates = update?.upgrade && update.group ? s.listConfig("pipeline").filter((x) => x.id !== p.id && x.project === p.project).map((x) => ({ x, u: updateOf(x) })).filter((m) => m.u?.group === update.group) : [];
        return { update, setIds: mates.filter((m) => m.u!.upgrade).map((m) => m.x.id), left: mates.filter((m) => !m.u!.upgrade).map((m) => m.x.name) };
      },
    },
    "pipeline.dismiss-update": {
      access: "write",
      summary: "Hides the Update available notice of a pipeline until a newer version of its sample comes out: {id}. Returns {id, dismissed: version}.",
      run: (a: { id: string }) => {
        const p = s.getConfig("pipeline", resolve("pipeline", a.id))!;
        const update = updateOf(p);
        if (!update) throw bad("There's no update to dismiss.");
        s.setSetting(DISMISSED_KEY, { ...dismissedUpdates(), [p.id]: update.to });
        s.onConfig?.("pipeline", p.id);
        return { id: p.id, dismissed: update.to };
      },
    },
    "pipeline.upgrade": {
      access: "write",
      summary:
        "Upgrades pipelines to the latest version of the sample they were made from: {ids: [...], answers?: {pipelineId: {question: answer}}, choices?: {pipelineId: {choiceId or all: mine|sample}}, dryRun?}. Each thing the owner changed since it was made from the sample is a choice to answer: keep it (mine) or take the sample's (sample). Each keeps its id, name, project and running state, takes what changed in the sample, and is marked not reviewed; a running one is paused until pipeline.mark-reviewed resumes it (paused: true; one already paused by its owner stays paused and isn't resumed); a build 'Upgraded' is saved, so Versions… can roll it back. All are saved or none. A dry run returns, per pipeline, {id, name, sample, title, from, to, edited (there are choices), baseKnown (false: not known what the owner changed, so every difference is a choice), choices ({id, title, boxes, sampleChanged, was, mine, sample, pick?}; one without a pick is drawn as kept), notes (what can't be kept), customizations ({id, name, note, gone?}: the owner's customization notes, which stay unless their step is gone after the upgrade), before, after (YAML), answerErrors, inputs (the questions to answer), problems, newConnectors} and saves nothing. With answerErrors, or a choice not made, nothing is saved.",
      run: async (a: { ids?: string[]; id?: string; answers?: Record<string, Record<string, unknown>>; choices?: Record<string, Record<string, unknown>>; dryRun?: boolean }) => {
        const ids = [...new Set((a.ids ?? (a.id ? [a.id] : [])).map((x) => resolve("pipeline", x)))];
        if (!ids.length) throw bad("Which pipelines? Give their ids.");
        const plans: Awaited<ReturnType<typeof planUpgrade>>[] = [];
        for (const id of ids) plans.push(await planUpgrade(id, a.answers?.[id] ?? {}, a.choices?.[id] ?? {}));
        if (a.dryRun) return { dryRun: true, pipelines: plans.map(({ view }) => view) };
        const wrong = plans.filter((p) => Object.keys(p.view.answerErrors).length);
        if (wrong.length) throw bad(`Nothing was changed. Answer these first: ${wrong.map((p) => `${p.view.name}: ${Object.entries(p.view.answerErrors).map(([k, m]) => `${k} (${m})`).join(", ")}`).join("; ")}.`);
        const open = plans.filter((p) => p.view.choices.some((c) => !c.pick));
        if (open.length) throw bad(`Nothing was changed. You changed these since the sample; keep yours or take the sample's for each: ${open.map((p) => `${p.view.name}: ${p.view.choices.filter((c) => !c.pick).map((c) => `${c.title} [${c.id}]`).join(", ")}`).join("; ")}.`);
        const done = s.tx(() => {
          const made = new Set<string>();
          for (const p of plans) for (const c of p.newConnectors) if (!made.has(c.id as string) && !s.getConfig("connector", c.id as string)) (made.add(c.id as string), s.putConfig("connector", validate("connector", c)));
          return plans.map((p) =>
            savePipelineSync(p.config, { source: "upgrade", note: `Upgraded from ${p.view.title} version ${p.view.from} to ${p.view.to}`, unreviewed: true, origin: p.config.origin, sampleBase: p.sampleBase }),
          );
        });
        for (const r of done) await e.gateway.resetPipeline(r.pipeline.id);
        // A running pipeline takes in nothing new until it is reviewed; Mark reviewed resumes it. One the owner paused stays theirs.
        const paused = new Set<string>();
        for (const r of done) if (r.pipeline.running && !e.pausedPipelines.includes(r.pipeline.id)) (e.setPipelinePaused(r.pipeline.id, true, { forReview: true }), paused.add(r.pipeline.id));
        const left = { ...dismissedUpdates() };
        for (const r of done) delete left[r.pipeline.id];
        s.setSetting(DISMISSED_KEY, left);
        for (const r of done) s.onConfig?.("pipeline", r.pipeline.id);
        return { pipelines: done.map((r) => ({ id: r.pipeline.id, version: r.version, label: r.label, problems: r.problems, stopped: r.stopped, ...(paused.has(r.pipeline.id) ? { paused: true } : {}) })) };
      },
    },
    "pipeline.versions": {
      access: "read",
      summary: "Every saved version of a pipeline (major.minor.build), newest first: when, how, note, and how many items ran on it.",
      run: (a: { id: string }) => e.runs.listVersions(resolve("pipeline", a.id)),
    },
    "pipeline.version": {
      access: "read",
      summary: "One saved version of a pipeline: {id, version} (a label like 1.2.17 or a build number). Returns its settings and YAML.",
      run: (a: { id: string; version: unknown }) => {
        const id = resolve("pipeline", a.id);
        const v = versionArg(id, a.version);
        return { version: v.version, label: versionLabel(v), config: e.runs.graphAt(id, v.version), yaml: stringifyYaml(e.runs.graphAt(id, v.version)) };
      },
    },
    "pipeline.diff": {
      access: "read",
      summary: "What settings differ between two saved versions of a pipeline: {id, from, to?} (labels like 1.2.17 or build numbers; without to, the pipeline as saved now). Returns old and new values, secrets removed. Cost and time are pipeline.compare's.",
      run: (a: { id: string; from: unknown; to?: unknown }) => {
        const id = resolve("pipeline", a.id);
        const all = e.runs.listVersions(id);
        const saved = s.getConfig("pipeline", id)!;
        const side = (version: number) => {
          const v = all.find((x) => x.version === version)!;
          return { version: v.version, label: v.label, at: v.at, source: v.source, note: v.note ? String(scrub(v.note)).slice(0, 500) : v.note, current: v.current };
        };
        const from = versionArg(id, a.from).version;
        const to = a.to === undefined || a.to === null || a.to === "" ? undefined : versionArg(id, a.to).version;
        const diff = diffSettings(e.runs.graphAt(id, from), to === undefined ? saved : e.runs.graphAt(id, to));
        return { pipeline: { id, name: saved.name }, from: side(from), to: side(to ?? all[0]!.version), ...diff };
      },
    },
    "pipeline.version-raise": {
      access: "write",
      summary: "Raises the major or minor number: {id, part: 'major'|'minor', note?}. Makes a new build right away with the current settings.",
      run: (a: { id: string; part: string; note?: string }) => {
        const id = resolve("pipeline", a.id);
        if (a.part !== "major" && a.part !== "minor") throw bad("part is major or minor.");
        const p = s.getConfig("pipeline", id)!;
        const r = e.runs.raiseVersion(p, a.part, typeof a.note === "string" ? a.note : undefined);
        s.onConfig?.("pipeline", id);
        return { version: r.version, label: r.label };
      },
    },
    "pipeline.restore": {
      access: "write",
      summary: "Rolls back: saves an earlier version's settings as a new build. {id, version}. Items already running keep the version they started with.",
      run: async (a: { id: string; version: unknown }) => {
        const id = resolve("pipeline", a.id);
        const v = versionArg(id, a.version);
        const old = e.runs.graphAt(id, v.version)!;
        const cur = s.getConfig("pipeline", id)!;
        const r = await putPipeline({ ...old, id: cur.id, project: cur.project, running: cur.running }, { source: "restore", note: `Restored from ${versionLabel(v)}`, origin: old.origin });
        return { version: r.version, label: r.label, problems: r.problems, stopped: r.stopped };
      },
    },
    "pipeline.compare": {
      access: "read",
      summary: "Compares cost and time across versions: {id, versions?: [label|build], by?: 'build'|'minor'|'major'}. Default: the five newest builds with finished items, or every group.",
      run: (a: { id: string; versions?: unknown[]; by?: string }) => {
        const id = resolve("pipeline", a.id);
        const by = a.by ?? "build";
        if (by !== "build" && by !== "minor" && by !== "major") throw bad("by is build, minor or major.");
        const all = e.runs.listVersions(id);
        let groups: { key: string; label: string; versions: number[] }[] = [];
        const chosen = Array.isArray(a.versions) && a.versions.length ? a.versions.map((x) => versionArg(id, x).version) : undefined;
        const rows = chosen ? all.filter((r) => chosen.includes(r.version)) : all;
        if (by === "build") groups = rows.map((r) => ({ key: String(r.version), label: r.label, versions: [r.version] }));
        else
          for (const r of [...rows].reverse()) {
            const key = by === "major" ? `${r.major}` : `${r.major}.${r.minor}`;
            const g = groups.find((x) => x.key === key);
            if (g) g.versions.push(r.version);
            else groups.push({ key, label: by === "major" ? `${r.major}.x` : `${key}.x`, versions: [r.version] });
          }
        const out = e.runs.compare(id, groups);
        if (!chosen && by === "build") {
          const keep = out.columns.filter((c) => c.items.finished > 0).slice(0, 5);
          return { columns: keep.reverse() };
        }
        return out;
      },
    },
    "pipeline.export": {
      access: "read",
      summary: "Exports a pipeline with the connections it uses as YAML. Secret names are listed; values never are.",
      run: async (a: { id: string }) => {
        const p = s.getConfig("pipeline", resolve("pipeline", a.id))!;
        const cur = e.runs.listVersions(p.id)[0];
        const saved = await e.secrets.list();
        try {
          const { yaml, secrets } = exportDoc(s, e.registry, saved, p, cur?.label);
          return { yaml, secrets };
        } catch (err) {
          throw err instanceof ExportRefused ? bad(err.message) : err;
        }
      },
    },
    "pipeline.create": {
      access: "write",
      summary: "Makes an empty, stopped pipeline in a project: {name, project}. It gets an id nothing uses.",
      run: (a: { name: string; project: string }) => {
        const name = typeof a.name === "string" ? a.name.trim() : "";
        if (!name) throw bad("The pipeline needs a name.");
        const project = resolve("project", a.project);
        // The id is picked and taken in one go, so two at once can't get the same one.
        return s.tx(() => savePipelineSync({ id: freePipelineId(name), name, project, running: false, triggers: [], steps: [], edges: [] }));
      },
    },
    "pipeline.docs": {
      access: "read",
      summary: "The documentation of the sample a pipeline was made from, or of the sample's group: {id, title, docs (Markdown), yamls (the sample files it covers)}, or null. The sample is told by the pipeline's steps, so copies and edited pipelines count until most of its steps are gone.",
      run: (a: { id: string }) => docsFor(s.getConfig("pipeline", resolve("pipeline", a.id))!),
    },
    "pipeline.copy": {
      access: "write",
      summary:
        "Copies a pipeline into a project (its own or another): {id, project, name?, dryRun?}. The copy gets a new id and arrives stopped and marked not reviewed, with the same steps, triggers, lines and connections; its problems in the new project are returned. dryRun returns the copy and its problems and saves nothing.",
      run: async (a: { id: string; project: string; name?: string; dryRun?: boolean }) => {
        const from = s.getConfig("pipeline", resolve("pipeline", a.id))!;
        if (!a.project) throw bad("Which project does the copy go in?");
        const project = resolve("project", a.project);
        // A pipeline's name is at most 80 characters.
        const name = ((typeof a.name === "string" && a.name.trim()) || (project === from.project ? `Copy of ${from.name}` : from.name)).slice(0, 80).trim();
        const id = freePipelineId(name);
        // In another project, a step whose repo isn't there moves to that project's repo when it has
        // just one. With several, it's kept: the check reports it until you pick one.
        const repos = project === from.project ? undefined : s.getConfig("project", project)?.workspace?.repos;
        const move = (st: Step): Step => {
          const ws = st.workspace;
          if (!repos || (ws?.type !== "git" && ws?.type !== "repo") || !ws.repo) return st;
          const there = repos.filter((x) => x.connector === ws.connector);
          if (there.length !== 1 || there[0]!.repo.toLowerCase() === ws.repo.toLowerCase()) return st;
          return { ...st, workspace: { ...ws, repo: there[0]!.repo } };
        };
        const steps = from.steps.map(move);
        const copy = { ...from, steps, id, name, project, running: false, unreviewed: true as const };
        if (a.dryRun) {
          const v = validate("pipeline", copy) as PipelineConfig;
          return { dryRun: true, id, name, project, from: from.id, problems: e.check(v), pipeline: v };
        }
        // The copy's edits are measured against the same untouched sample as the original's.
        const base = from.origin && e.runs.buildFromSample(from.id, from.origin.version);
        const r = await putPipeline(copy, from.origin ? { sampleBase: base ? { ...base, steps: base.steps.map(move) } : null } : {});
        return { id, name, project, from: from.id, problems: r.problems };
      },
    },
    "pipeline.import": {
      access: "write",
      summary:
        "Imports a pipeline file (nightShift: 3; a nightShift: 2 file's {field} templates are read as {{field}}): {yaml, project?, dryRun?}. Pipelines arrive stopped, in `project` (or the project the file names, when it's here; every pipeline needs one, a dry run doesn't). Connections already here are kept as they are. dryRun checks it and saves nothing.",
      run: (a: { yaml: string; dryRun?: boolean; project?: string }) => {
        if (typeof a.yaml !== "string" || !a.yaml.trim()) throw bad("The file's YAML is needed.");
        let doc: any;
        try {
          doc = parseYaml(a.yaml);
        } catch (err) {
          throw bad(`Not valid YAML: ${(err as Error).message}`);
        }
        const raw = doc;
        doc = upgradeFile(raw);
        if (!doc) throw bad(raw?.nightShift === 1 ? `${fileFormatProblem(raw)} Make the pipeline again on the canvas.` : fileFormatProblem(raw, "Night Shift pipeline"));
        if (doc.kind === "project") throw bad("This is a project file: use Settings → Projects → Import project (ns project import).");
        return importDoc(doc, { project: a.project ? resolve("project", a.project) : undefined, dryRun: a.dryRun });
      },
    },
    ...projectFileCommands(),
    "pipeline.check-now": {
      access: "write",
      summary: "Checks a pipeline's triggers now, whatever their intervals.",
      run: async (a: { id: string }) => {
        const id = resolve("pipeline", a.id);
        const before = s.listWork({ pipeline: id, limit: 1 })[0]?.id ?? 0;
        try {
          await e.checkNow(id);
        } catch (err) {
          throw bad((err as Error).message);
        }
        // Items skipped for who wrote them (`:untrusted`) are a note, not a failed check.
        const problem = [...e.attention.entries()].find(([k]) => k.startsWith(`trigger:${id}:`) && !k.endsWith(":untrusted"))?.[1]?.text;
        if (problem) throw new CommandFailure("failed", problem);
        return { new: s.listWork({ pipeline: id }).filter((w) => w.id > before).length };
      },
    },
    "trigger.check-now": {
      access: "write",
      summary: "Checks one trigger now and starts its countdown again: {pipeline, trigger} gives {started, new}. Only while the pipeline runs and isn't paused; started is false when it was already checking.",
      run: async (a: { pipeline: string; trigger: string }) => {
        const id = resolve("pipeline", a.pipeline);
        if (typeof a.trigger !== "string" || !a.trigger) throw bad("A trigger id is needed.");
        const before = s.listWork({ pipeline: id, limit: 1 })[0]?.id ?? 0;
        let r: { started: boolean; error: string | null };
        try {
          r = await e.checkTrigger(id, a.trigger);
        } catch (err) {
          throw bad((err as Error).message);
        }
        if (r.error) throw new CommandFailure("failed", r.error);
        return { started: r.started, new: s.listWork({ pipeline: id }).filter((w) => w.id > before && w.trigger === a.trigger).length };
      },
    },
    "pipeline.test-item": {
      access: "write",
      summary: "Runs a test item through a pipeline from one of its triggers, even while it's stopped. It stops before every action until you release it.",
      run: (a: { id: string; trigger?: string; title: string; body?: string; url?: string; data?: unknown; fields?: Record<string, unknown> }) => {
        try {
          const id = e.testItem(resolve("pipeline", a.id), a.trigger, { title: a.title, body: a.body, url: a.url, data: a.data, fields: a.fields });
          e.tick();
          return { id };
        } catch (err) {
          throw bad((err as Error).message);
        }
      },
    },

    // ── presets and functions ──
    "preset.from-step": {
      access: "write",
      summary: "Saves a step of a pipeline to the library as a preset (id, name).",
      run: async (a: { pipeline: string; step: string; id: string; name?: string; description?: string }) => {
        const p = s.getConfig("pipeline", resolve("pipeline", a.pipeline))!;
        const st = p.steps.find((x) => x.id === a.step);
        if (!st) throw bad(`${p.name} has no step "${a.step}".`);
        const { id: _i, x: _x, y: _y, preset: _p, disabled: _d, customizationNote: _n, ...step } = st;
        const v = validate("preset", { id: a.id, name: a.name ?? st.name, description: a.description ?? st.description, step }) as PresetConfig;
        s.putConfig("preset", v);
        // The step now follows the preset it was saved as.
        await putPipeline({ ...p, steps: p.steps.map((x) => (x.id === st.id ? { ...x, preset: { id: v.id, hash: stepHash(v.step as Step) } } : x)) });
        return v;
      },
    },
    "preset.place": {
      access: "write",
      summary: "Copies a preset into a pipeline as a new step (id, x, y).",
      run: async (a: { pipeline: string; preset: string; id: string; x?: number; y?: number }) => {
        const p = s.getConfig("pipeline", resolve("pipeline", a.pipeline))!;
        const pr = s.getConfig("preset", resolve("preset", a.preset))!;
        if (p.steps.some((x) => x.id === a.id)) throw bad(`${p.name} already has a step "${a.id}".`);
        const step = { ...pr.step, id: a.id, x: a.x, y: a.y, preset: { id: pr.id, hash: stepHash(pr.step as Step) } };
        return putPipeline({ ...p, steps: [...p.steps, step] });
      },
    },
    "preset.status": {
      access: "read",
      summary: "For each step placed from a preset: whether the preset changed since, and whether the step was changed.",
      run: (a: { pipeline: string }) => {
        const p = s.getConfig("pipeline", resolve("pipeline", a.pipeline))!;
        return p.steps
          .filter((st) => st.preset)
          .map((st) => {
            const pr = s.getConfig("preset", st.preset!.id);
            const { id: _i, x: _x, y: _y, preset: _p, ...own } = st;
            return { step: st.id, preset: st.preset!.id, gone: !pr, presetChanged: !!pr && stepHash(pr.step as Step) !== st.preset!.hash, stepChanged: stepHash(own as Step) !== st.preset!.hash };
          });
      },
    },
    "preset.update-step": {
      access: "write",
      summary: "Updates a step from its preset (the step's own changes are replaced; its id, place and customization note stay).",
      run: async (a: { pipeline: string; step: string }) => {
        const p = s.getConfig("pipeline", resolve("pipeline", a.pipeline))!;
        const st = p.steps.find((x) => x.id === a.step);
        if (!st?.preset) throw bad(`"${a.step}" wasn't placed from a preset.`);
        const pr = s.getConfig("preset", st.preset.id);
        if (!pr) throw bad(`The preset "${st.preset.id}" is gone.`);
        return putPipeline({ ...p, steps: p.steps.map((x) => (x.id === st.id ? { ...pr.step, id: st.id, x: st.x, y: st.y, disabled: st.disabled, customizationNote: st.customizationNote, preset: { id: pr.id, hash: stepHash(pr.step as Step) } } : x)) });
      },
    },
    "function.list": {
      access: "read",
      summary: "Functions steps can use: the built-in actions and installed module functions, with their outputs and settings.",
      run: () => [
        ...Object.entries(BUILT_IN_FUNCTIONS).map(([name, f]) => ({ name, title: f.title, step: f.kind, outputs: [...f.outputs], builtIn: true, schema: null, writes: {} })),
        ...[...e.registry.functions.values()].map((f) => ({ name: f.name, title: f.title, description: f.description, step: f.step, outputs: f.outputs, builtIn: false, schema: schemaOf(f.configSchema), writes: f.writes ?? {} })),
      ],
    },
    "example.list": {
      access: "read",
      summary: "Sample pipelines to start from: {id, title, summary, description, team, order, advanced, needs, inputs (the questions each asks), yaml, codeHost (the labels and issue types it needs on the repo, each with what it is for), group?, docs? (Markdown)}. Add one with example.add; example.groups describes the groups.",
      run: (): SampleInfo[] =>
        samplesNow().map((s) => {
          const { id, title, summary, description, team, order, version, advanced, needs, inputs, yaml, group, docs } = s;
          let codeHost = sampleCodeHost.get(id);
          if (!codeHost) sampleCodeHost.set(id, (codeHost = sampleRequirements(s)));
          return { id, title, summary, description, team, order, version, advanced, needs, inputs, yaml, codeHost, ...(group ? { group } : {}), ...(docs ? { docs } : {}) };
        }),
    },
    "example.groups": {
      access: "read",
      summary: "Groups of samples that work together: {id, title, summary, description, team, guide (Markdown: how they work together), members (sample ids), docs? (Markdown: the full documentation)}. A group is a guide; its samples are added one by one with example.add.",
      run: (): SampleGroup[] => SAMPLE_GROUPS,
    },
    "example.add": {
      access: "write",
      summary:
        "Adds a sample pipeline, with its questions answered: {id, answers: {question: answer}, project: a project id or {name}, from?: a pipeline whose setup answers prefill the ones not given (New from latest), dryRun?}. It arrives stopped and marked not reviewed, remembering the sample, its version and the answers (Pipelines shows Update available when a newer version ships), with ids that aren't taken (a deleted pipeline's id isn't used again), and a project with a boundary gets the repo and connections it needs. Returns {pipeline: {id, name, yaml}, problems, answerErrors, connectors, projectChange}. A dry run writes nothing.",
      run: async (a: { id: string; answers?: Record<string, unknown>; project?: string | { name: string }; from?: string; dryRun?: boolean }): Promise<SampleAdded> => {
        const list = samplesNow();
        const sample = list.find((x) => x.id === a.id) ?? list.find((x) => x.id.startsWith(String(a.id ?? "\0")));
        if (!sample) throw bad(`No sample "${a.id}". Samples: ${list.map((x) => x.id).join(", ")}.`);
        const answers: Record<string, unknown> = {};
        // New from latest: what isn't answered here is prefilled from the pipeline it replaces.
        if (a.from) {
          const old = s.getConfig("pipeline", resolve("pipeline", a.from))!;
          if (old.origin) for (const [k, v] of Object.entries(old.origin.answers)) if (sample.inputs.some((i) => i.id === k)) answers[k] = v;
        }
        for (const [k, v] of Object.entries(a.answers ?? {})) if (!(typeof v === "string" && !v.trim() && k in answers)) answers[k] = typeof v === "string" ? v.trim() : v;
        if (!a.project) throw bad("Which project does it go in?");
        const all = s.listConfig("project");
        let projectId: string | undefined;
        let newName: string | undefined;
        if (typeof a.project === "object") {
          const name = String(a.project.name ?? "").trim();
          if (!name) throw bad("Name the new project.");
          const same = all.find((p) => p.name.trim().toLowerCase() === name.toLowerCase());
          if (same) projectId = same.id;
          else {
            newName = name;
            projectId = freeId(name === "" ? "project" : name, all.map((p) => p.id));
          }
        } else projectId = resolve("project", a.project);
        const existing = newName ? undefined : all.find((p) => p.id === projectId)!;

        const filled = fillSample(sample, answers, { pipelineTaken, connectorTaken: (id) => !!s.getConfig("connector", id) });
        const answerErrors = await checkSampleAnswers(sample, answers, filled.errors);
        const given = (id: string) => (typeof answers[id] === "string" ? (answers[id] as string) : "");

        // The project change: a boundary gets the repo and connections; a project without one gets one
        // only when the sample needs a repo with its checkout (worktrees can't be made without).
        const pipeline = filled.doc.pipelines[0];
        const repoInputs = sample.inputs.filter((i) => i.kind === "repo" && given(i.id));
        const hasCheckout = sample.inputs.some((i) => i.kind === "checkout");
        const chosen = sample.inputs.filter((i) => i.kind === "connection" && given(i.id)).map((i) => given(i.id));
        const wantRepos = repoInputs.map((i) => ({
          connector: given(i.connection!),
          repo: given(i.id),
          access: i.access!,
          path: given(sample.inputs.find((c) => c.kind === "checkout" && c.repo === i.id)?.id ?? "") || undefined,
        }));
        const wantConnectors = [...new Set([...chosen, ...filled.connectorIds])];
        let workspace: ProjectConfig["workspace"];
        let projectChange: SampleAdded["projectChange"] = null;
        if (existing?.workspace || (hasCheckout && repoInputs.length)) {
          const base: Workspace = existing?.workspace
            ? (JSON.parse(JSON.stringify(existing.workspace)) as Workspace)
            : seedWorkspace(
                [...(existing ? s.listConfig("pipeline").filter((p) => p.project === existing.id) : []), pipeline] as SeedPipeline[],
                s.setting<Record<string, { path?: string; defaultBranch?: string }>>("github.checkouts", {}),
              );
          const joined: string[] = [];
          for (const c of wantConnectors) if (!base.connectors.includes(c) && !base.repos.some((r) => r.connector === c)) (base.connectors.push(c), joined.push(c));
          for (const r of wantRepos) {
            const have = base.repos.find((x) => x.connector === r.connector && x.repo.toLowerCase() === r.repo.toLowerCase());
            if (!have) base.repos.push({ connector: r.connector, repo: r.repo, access: r.access, ...(r.path ? { path: r.path } : {}) });
            else {
              if (!atLeast(have.access, r.access)) have.access = r.access;
              if (r.path && !have.path) have.path = r.path;
            }
          }
          workspace = base;
          projectChange = { boundary: existing?.workspace ? "kept" : "added", repos: wantRepos.map(({ connector, repo, path: p }) => ({ connector, repo, ...(p ? { path: p } : {}) })), connectors: existing?.workspace ? joined : base.connectors };
        }
        const planned: ProjectConfig = { ...(existing ?? { id: projectId!, name: newName! }), ...(workspace ? { workspace } : {}) };

        // With wrong answers nothing is checked or made: the answers come first.
        if (Object.keys(answerErrors).length) return { pipeline: { id: filled.pipelineId, name: pipeline.name, yaml: stringifyYaml(filled.doc) }, problems: [], answerErrors, connectors: [], projectChange };
        const dry = !!a.dryRun;
        const into = dry && newName ? undefined : projectId;
        const checkAs = workspace || newName ? planned : undefined;
        const result = dry
          ? importDoc(filled.doc, { project: into, dryRun: true, checkAs })
          : s.tx(() => {
              // The new project first, then the pipeline and its connections, then the project's boundary (which names them).
              if (newName) s.putConfig("project", validate("project", { id: projectId, name: newName }) as ProjectConfig);
              // A sample is a starting point: it says Not reviewed until someone has been through its steps.
              const kept = Object.fromEntries(sample.inputs.map((i) => [i.id, given(i.id)] as const).filter(([, v]) => v));
              const origin = { sample: sample.id, version: sample.version, answers: kept, ...(Object.keys(filled.connectorMap).length ? { connectors: filled.connectorMap } : {}) };
              const r = importDoc({ ...filled.doc, pipelines: [{ ...pipeline, unreviewed: true, origin }] }, { project: into, checkAs, untouched: true });
              if (workspace) s.putConfig("project", validate("project", { ...planned, workspace }) as ProjectConfig);
              return r;
            });
        if (!dry) await e.gateway.resetPipeline(filled.pipelineId);
        return {
          pipeline: { id: filled.pipelineId, name: pipeline.name, yaml: stringifyYaml(filled.doc) },
          problems: result.pipelines.flatMap((p) => p.problems) as SampleAdded["problems"],
          answerErrors,
          connectors: result.connectors,
          projectChange,
        };
      },
    },
    "connector.test": {
      access: "read",
      summary: "Checks a connector can be reached.",
      run: async (a: { id: string }) => {
        const impl = await e.gateway.instance(resolve("connector", a.id));
        return impl.status ? await impl.status() : { ok: true, detail: "This connector has no status check; it started." };
      },
    },
    "connector.read": {
      access: "read",
      summary: "Calls one of a connection's read tools, as a pipeline would (with its project's limits when one is named): {id, tool, input?, pipeline?}. Write tools are refused.",
      run: async (a: { id: string; tool: string; input?: unknown; pipeline?: string }) => {
        const id = resolve("connector", a.id);
        const pipeline = a.pipeline && s.getConfig("pipeline", a.pipeline) ? a.pipeline : undefined;
        const t = await e.gateway.tool(id, a.tool, pipeline);
        if (t.access !== "read") throw bad(`${a.tool} writes; only read tools can be called here.`);
        return e.gateway.callAsOwner(id, a.tool, a.input ?? {}, undefined, pipeline);
      },
    },
    "trigger.preview": {
      access: "read",
      summary: "What a connection trigger would take in now, without taking anything: {connector, query, pipeline?, untrusted?} gives {count, items} (the first few). Uses the pipeline's project limits when it's saved. Each item says what the trigger would do with it (take, skip or ask), and why, when its author can't write to the repo.",
      run: async (a: { connector: string; query?: unknown; pipeline?: string; limit?: number; untrusted?: "skip" | "ask" | "take" }) => {
        const id = resolve("connector", a.connector);
        const pipeline = a.pipeline && s.getConfig("pipeline", a.pipeline) ? a.pipeline : undefined;
        const impl = await e.gateway.instance(id, pipeline);
        if (!impl.intake) throw bad("This connection can't be watched.");
        const r = await impl.intake.poll(a.query ?? {}, null);
        const t = { untrusted: a.untrusted } as Trigger;
        const gates = r.items.map((i) => e.gate({} as PipelineConfig, t, i));
        const items = r.items.slice(0, Math.min(a.limit ?? 8, 50)).map((i, n) => ({
          ref: i.ref,
          title: i.title,
          url: i.url ?? null,
          data: i.data ?? null,
          ...(i.trust ? { wouldDo: gates[n]!.mode, ...(gates[n]!.reason && gates[n]!.mode !== "take" ? { because: gates[n]!.reason } : {}) } : {}),
        }));
        return { count: r.items.length, skipped: gates.filter((g) => g.mode === "skip").length, items };
      },
    },
    "connector.test-message": {
      access: "write",
      summary: "Sends a short test message through a connector's send tool (optionally to a channel, for connectors like Slack), so you can see it arrive.",
      run: async (a: { connector: string; tool?: string; channel?: string }) => {
        const input = { text: "This is a test message from Night Shift. If you can read it, messages will arrive here.", title: "Test message" };
        await e.gateway.callAsOwner(resolve("connector", a.connector), a.tool ?? "send", a.channel ? { ...input, channel: a.channel } : input);
        return { sent: true };
      },
    },
    "connector.program": {
      access: "read",
      summary: "The program a connection starts on this PC (its command, folder and settings) and whether you have approved it: {id}. Returns null for one that starts none.",
      run: (a: { id: string }) => s.programs.state(s.getConfig("connector", resolve("connector", a.id))!),
    },
    "connector.approve-program": {
      access: "write",
      summary: "Lets a connection start its program, exactly as it is now: {id, hash (from connector.program, so what you approve is what you saw)}. Changing the program needs a new OK.",
      run: async (a: { id: string; hash: string }) => {
        const c = s.getConfig("connector", resolve("connector", a.id))!;
        const p = s.programs.state(c);
        if (!p) throw bad(`${c.name} starts no program.`);
        if (typeof a.hash !== "string" || a.hash !== p.hash) throw bad(`Give the hash of the program you looked at. ${c.name} now starts: ${p.line}`);
        s.programs.approve(c);
        await e.gateway.reset(c.id);
        s.onConfig("connector", c.id);
        return s.programs.state(c);
      },
    },
    "connector.tools": {
      access: "read",
      summary: "Lists a connector's tools and whether each reads or writes.",
      run: async (a: { id: string }) =>
        (await (await e.gateway.instance(resolve("connector", a.id))).tools()).map(toolInfo),
    },

    // ── secrets: names only ever leave the engine ──
    "secret.set": {
      access: "write",
      summary: "Saves a secret for a connector or provider. The value is never shown again.",
      run: async (a: { scope: string; id: string; name: string; value: string }) => {
        const scope = secretScope(a.scope);
        const id = resolve(scope, a.id);
        if (!a.name || typeof a.value !== "string" || !a.value) throw bad("A secret name and value are needed.");
        await e.secrets.set(secretName(scope, id, a.name), a.value);
        if (scope === "connector") await e.gateway.reset(id);
        if (scope === "provider") e.ai.reset(id);
        // Pages showing its problems (e.g. "needs its apiKey secret") read them again.
        s.onConfig(scope, id);
        return { saved: `${scope}:${id}:${a.name}` };
      },
    },
    "secret.list": {
      access: "read",
      summary: "Lists secret names (never values).",
      run: async (a: { scope?: string; id?: string }) => {
        const prefix = a.scope ? `${secretScope(a.scope)}:${a.id ? resolve(a.scope as ConfigKind, a.id) + ":" : ""}` : "";
        return (await e.secrets.list()).filter((n) => n.startsWith(prefix));
      },
    },
    "secret.delete": {
      access: "write",
      summary: "Deletes a secret.",
      run: async (a: { scope: string; id: string; name: string }) => {
        const scope = secretScope(a.scope);
        const id = resolve(scope, a.id);
        await e.secrets.delete(secretName(scope, id, a.name));
        if (scope === "connector") await e.gateway.reset(id);
        if (scope === "provider") e.ai.reset(id);
        s.onConfig(scope, id);
        return { deleted: `${scope}:${id}:${a.name}` };
      },
    },

    // ── modules ──
    "module.list": {
      access: "read",
      summary: "Installed modules, and folder modules with their trust state.",
      run: async () => {
        await d.reloadModules(); // pick up folders added since the app started
        return { modules: e.registry.list(), types: moduleTypes(), folder: e.registry.folder.map((m) => ({ ...m, dir: undefined })), dir: d.modulesDir };
      },
    },
    "module.trust": {
      access: "write",
      summary: "Trusts a folder module's current contents (by hash) and loads it: {name, hash?, full?: true}. One that provides a connector or provider runs inside the app with full access to this PC: it comes back with needsFull, and loads once trusted again with full.",
      run: async (a: { name: string; hash?: string; full?: boolean }) => {
        await d.reloadModules();
        const m = e.registry.folder.find((x) => x.name === a.name);
        if (!m) throw bad(`No folder module "${a.name}" in ${d.modulesDir}.`);
        if (a.hash && a.hash !== m.hash) throw bad(`"${a.name}" has changed since you looked (hash ${m.hash.slice(0, 12)}…); check it again.`);
        if (!m.hash) throw bad(`"${a.name}" can't be trusted: ${m.error}.`);
        s.trust(m.name, m.hash);
        if (a.full === true) s.trust(m.name, `full:${m.hash}`);
        await d.reloadModules();
        return e.registry.folder.find((x) => x.name === a.name);
      },
    },
    "module.untrust": {
      access: "write",
      summary: "Ends the approval of a folder module and stops it: {name}. Returns the module, with restart: true when it ran inside the app and only a restart stops it completely.",
      run: async (a: { name: string }) => {
        await d.reloadModules();
        const m = e.registry.folder.find((x) => x.name === a.name);
        if (!m) throw bad(`No folder module "${a.name}" in ${d.modulesDir}.`);
        const restart = m.loaded && m.access === "full";
        s.untrust(m.name);
        await d.reloadModules();
        return { ...e.registry.folder.find((x) => x.name === a.name), restart };
      },
    },

    // ── plugins (Night Shift's own plugin cache; see core/plugins.ts) ──
    "plugin.list": {
      access: "read",
      summary: "Plugin marketplaces with the plugins each lists, what's installed, and the installed plugins' skills.",
      run: () => {
        const { skills, errors } = e.plugins.skills();
        return {
          dir: e.plugins.dir,
          marketplaces: e.plugins.catalog().map((c) => ({ ...c.marketplace, plugins: c.plugins, ...(c.error ? { error: c.error } : {}) })),
          installed: e.plugins.installed(),
          skills: skills.map((x) => ({ ...x, dir: undefined })),
          errors,
        };
      },
    },
    "plugin.marketplace-add": {
      access: "write",
      summary: "Adds a plugin marketplace: a GitHub repo (owner/name), a git address (add #ref for a branch or tag) or a folder on this computer.",
      run: async (a: { source: string }) => {
        if (!a?.source) throw bad("Give the marketplace's GitHub repo, git address or folder.");
        try {
          return await e.plugins.addMarketplace(a.source);
        } catch (err) {
          throw bad((err as Error).message);
        }
      },
    },
    "plugin.marketplace-update": {
      access: "write",
      summary: "Fetches a marketplace again (every one when no name is given) and reinstalls its installed plugins at the versions it now lists.",
      run: async (a: { name?: string } = {}) => {
        try {
          return await e.plugins.update(a.name || undefined);
        } catch (err) {
          throw bad((err as Error).message);
        }
      },
    },
    "plugin.marketplace-remove": {
      access: "write",
      summary: "Removes a marketplace and uninstalls the plugins installed from it.",
      run: (a: { name: string }) => e.plugins.removeMarketplace(a.name),
    },
    "plugin.install": {
      access: "write",
      summary: "Installs a plugin (plugin@marketplace) so agent steps can use its skills.",
      run: async (a: { id: string }) => {
        try {
          return await e.plugins.install(a.id);
        } catch (err) {
          throw bad((err as Error).message);
        }
      },
    },
    "plugin.uninstall": {
      access: "write",
      summary: "Uninstalls a plugin (plugin@marketplace). Steps that use its skills fail their check until it's back.",
      run: (a: { id: string }) => e.plugins.uninstall(a.id),
    },

    // ── templates and presets ──
    "slack.manifest": {
      access: "read",
      summary: "The Slack app manifest a Slack connector needs (Create an app → From a manifest).",
      run: (a: { name?: string; search?: boolean; mode?: string } = {}) => slackManifest(a.name || "Night Shift", !!a.search, a.mode === "notices" ? "notices" : "full"),
    },
    "slack.channels": {
      access: "read",
      summary: "The channels a Slack connector's bot can see, for picking one by name: id, name, private, and whether the bot is in it.",
      run: async (a: { id: string }) => {
        const id = resolve("connector", a.id);
        if (s.getConfig("connector", id)?.type !== "slack") throw bad(`${a.id} isn't a Slack connector.`);
        return (await e.gateway.instance(id)).call("list_channels", {});
      },
    },
    "discord.channels": {
      access: "read",
      summary: "The text channels a Discord connector's bot can see, for picking one by name: id, name, server, and whether the bot can read its messages and post in it.",
      run: async (a: { id: string }) => {
        const id = resolve("connector", a.id);
        if (s.getConfig("connector", id)?.type !== "discord") throw bad(`${a.id} isn't a Discord connector.`);
        return (await e.gateway.instance(id)).call("list_channels", {});
      },
    },
    "azure-devops.work-item-types": {
      access: "read",
      summary: "The work item types of an Azure DevOps connector's organization (the projects of its repos), for the New work item type dropdown: name, description, projects, inAll.",
      run: async (a: { id: string }) => {
        const id = resolve("connector", a.id);
        if (s.getConfig("connector", id)?.type !== "azure-devops") throw bad(`${a.id} isn't an Azure DevOps connector.`);
        return workItemTypes(await e.gateway.instance(id));
      },
    },
    // ── reports for the UI (read-only, from SQLite) ──
    "work.grid": {
      access: "read",
      summary: "Overview: totals, a pipelines × stages grid (count, oldest, colour) and Needs attention rows.",
      run: () => workGrid(e),
    },
    "runs.list": {
      access: "read",
      summary: "AI calls, newest first, with what's running now (filters: pipeline, worker, model, provider, outcome, workId).",
      run: (a: RunsFilter) => runsList(e, { ...a, pipeline: a.pipeline ? resolve("pipeline", a.pipeline) : undefined }),
    },
    "usage.summary": {
      access: "read",
      summary: "Cost and tokens over a range {from,to} (ms): totals, a comparison, cost over time and a breakdown by pipeline, worker, model, task or provider. providers: true adds each AI provider with its models.",
      run: (a: UsageArgs) => {
        try {
          return usageSummary(e, a);
        } catch (err) {
          throw bad((err as Error).message);
        }
      },
    },

    "api.usage": {
      access: "read",
      summary: "Connection API calls over a range {from,to} (ms): totals, a comparison, calls over time and a breakdown by connection, type, tool, pipeline, step, project, kind, access or outcome.",
      run: (a: ApiUsageArgs) => {
        try {
          return apiUsage(e, a);
        } catch (err) {
          throw bad((err as Error).message);
        }
      },
    },

    "engine.attention": {
      access: "read",
      summary: "Problems not tied to one item (an intake that can't be read, a provider that's signed out, paused or not answering).",
      run: async () => [
        ...[...e.attention.entries()].map(([key, v]) => ({ key, ...v })),
        ...(await Promise.all([...e.ai.problems.entries()].map(async ([id, v]) => ({ key: `provider:${id}`, ...v, signIn: await e.ai.canSignIn(id) })))),
        ...s
          .listConfig("provider")
          .flatMap((p) => {
            const until = e.ai.pausedUntil(p.id);
            return until ? [{ key: `limit:${p.id}`, at: until, text: `${p.name} hit its usage limit; its work waits until ${new Date(until).toLocaleString()}.` }] : [];
          }),
        ...s.listConfig("provider").flatMap((p) => {
          const o = e.ai.outage(p.id);
          return o ? [{ key: `outage:${p.id}`, at: o.until, text: `${p.name} isn't answering (${o.text}). It's tried again at ${new Date(o.until).toLocaleTimeString()}; until then its work goes to the next model of each job, or waits.` }] : [];
        }),
        ...e.ai.missingModels().map((m) => ({ key: `model:${m.task}:${m.provider}/${m.model}`, at: Date.now(), text: `The "${m.task}" model ${m.model} (${m.provider}) is no longer listed by its vendor; the next choice is used.` })),
        ...e.ai.budgets
          .states()
          .filter((st) => st.state !== "ok")
          .map((st) => ({
            key: `budget:${st.budget.id}`,
            at: Date.now(),
            text:
              st.state === "over"
                ? `${e.ai.budgets.describe(st)} is used up; new AI work there waits until ${new Date(st.resetsAt).toLocaleString()} or until you raise it.`
                : `${e.ai.budgets.describe(st)} is past ${Math.round(st.budget.warnAt * 100)}%.`,
          })),
      ],
    },
    "engine.summary": {
      access: "read",
      summary: "Active work counts by pipeline and stage, and open needs.",
      run: () => {
        const rows = s.db.prepare("SELECT pipeline, stage, COUNT(*) AS n FROM work WHERE stage NOT IN ('done','failed','cancelled') GROUP BY pipeline, stage").all();
        return { active: rows, needsYou: s.listNeeds({ open: true }).length, paused: e.paused };
      },
    },
  };
}
