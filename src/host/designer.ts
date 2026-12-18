import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { parse as parseYaml } from "yaml";
import SKILL from "../../skills/night-shift-pipeline/SKILL.md?raw";
import { BRIDGE_SERVER } from "../core/bridge.js";
import type { Engine } from "../core/engine.js";
import type { BridgeTool } from "../bridge/mcp.js";
import type { McpServer } from "../sdk/index.js";
import { catalog } from "../skills/catalog.js";
import { CommandFailure, dispatch, type CommandTable } from "./commands.js";

/**
 * Designing a pipeline: the night-shift-pipeline skill's interview, run inside an Assistant
 * conversation (the Assistant's /design-pipeline, Pipelines → New pipeline → Describe it to the Assistant, or the Assistant
 * handing over when the owner asks it for a new pipeline). The
 * conversation is the Assistant's and is saved in its History; this is the AI side of it.
 *
 * A chat can be started with the conversation so far (the owner's words and the Assistant's
 * answers before designing began, or a whole design conversation reopened after a restart) and with
 * the draft written earlier in it, so the AI picks up where it was.
 *
 * The AI gets no shell or file tools, only Night Shift's own: read the modules, templates, catalog
 * and what's already set up, and write one draft `<id>.night-shift.yml` into the home's `pipelines`
 * folder, which is checked at once with a dry-run import. It can't import or change settings; the
 * owner reviews the checked draft and clicks Import, and everything arrives with automation off.
 * Routing is the owner's (task kind `default`); nothing here picks a provider or model.
 */

export const DESIGN_TASK = "default";

const ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const MAX_MESSAGE = 20_000;
const MAX_YAML = 200_000;
/** The conversation so far that a new chat is given: at most this many turns, each cut to this length. */
const MAX_SEED_TURNS = 40;
const MAX_SEED_CHARS = 4_000;
/** Existing pipelines whose files a new chat is given. */
const MAX_SEED_PIPELINES = 3;
/** Chats kept in memory; past this, the oldest that isn't replying goes (its conversation can start a new one). */
const MAX_CHATS = 20;

/** Values that look like a key or token, in a message or a file. */
const SECRET_VALUE = /\b(gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-(ant-)?[A-Za-z0-9_-]{16,}|xox[abprs]-[A-Za-z0-9-]{10,}|xapp-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{30,}|-----BEGIN [A-Z ]*PRIVATE KEY-----)/;
/** Setting names that hold a secret's value; those belong in the secret store, never the file. */
const SECRET_KEY = /^(password|passwd|pass|secret|token|apikey|api_key|accesstoken|access_token|clienttoken|clientsecret|client_secret|privatekey|private_key|bottoken|bot_token|apptoken|app_token|webhooksecret|signingsecret|signing_secret|authorization)$/i;

/** Setting names whose values name a secret rather than hold one. */
const SECRET_NAMES = /^(secretEnv|secretRefs?|secretNames?)$/;

export function looksSecret(text: string): boolean {
  return SECRET_VALUE.test(text);
}

/** Why this file must not be saved: a secret's value in it. Empty when it's fine. */
export function secretProblems(yaml: string): string[] {
  const out: string[] = [];
  if (looksSecret(yaml)) out.push("it contains something that looks like a key or token");
  let doc: unknown;
  try {
    doc = parseYaml(yaml);
  } catch {
    return out; // the dry run reports the YAML error
  }
  const walk = (v: unknown, at: string) => {
    if (Array.isArray(v)) return v.forEach((x, i) => walk(x, `${at}[${i}]`));
    if (!v || typeof v !== "object") return;
    for (const [k, x] of Object.entries(v)) {
      // Settings that map names to *which secret* holds the value (e.g. the script connector's
      // secretEnv) carry secret names, not values; the shape check above still covers them.
      if (SECRET_NAMES.test(k)) continue;
      if (SECRET_KEY.test(k) && typeof x === "string" && x.trim()) out.push(`${at}.${k} holds a value`);
      else walk(x, `${at}.${k}`);
    }
  };
  const d = doc as { connectors?: unknown; presets?: unknown; pipelines?: unknown; secrets?: unknown } | null;
  if (d && typeof d === "object") {
    walk(d.connectors, "connectors");
    walk(d.presets, "presets");
    walk(d.pipelines, "pipelines");
    if (Array.isArray(d.secrets))
      d.secrets.forEach((x, i) => {
        if (!x || typeof x !== "object") return;
        const extra = Object.keys(x).filter((k) => !["scope", "id", "name"].includes(k));
        if (extra.length) out.push(`secrets[${i}] has ${extra.join(", ")}; list only scope, id and name`);
      });
  }
  return out;
}

const IN_APP = `
## Running inside the Night Shift app

You are in the app's Assistant, designing a pipeline with the owner in their conversation, not in a terminal. The steps above still hold, with these differences:

- You have no shell, files, \`ns\`, \`git\` or \`gh\`. Use your tools instead:
  - \`list_modules\` for \`ns call module.list\`: with no names it lists every connector type and function (name, step kind, what it's for); with \`names\` it gives those modules' exact settings (JSON Schema), "what to watch" settings and, for types whose tools are the same for every connection (GitHub, Azure DevOps), their tools. Ask only for the modules you're using, a few at a time;
  - \`list_tools\` for \`ns connector tools <id>\`: an existing connection's tools (name, reads or writes, what it does, its input), for \`action\`, \`monitor\` and schedule-trigger steps;
  - \`list_templates\` for \`ns call example.list\`: sample pipeline files to start from, with the questions each asks (\`inputs\`). A \`\${x}\` in a sample is one of those questions: replace it with a real value when you adapt a sample;
  - \`read_catalog\` for reference/catalog.md, in parts: with no parts it gives the pipeline file's shape and the list of parts; with \`parts\` (module or example names) it gives those sections;
  - \`list_existing\` for the projects (with their repos and the connection each comes from), connectors, presets and pipelines already set up;
  - \`read_pipeline\` for \`ns pipeline export <id>\`: an existing pipeline's whole file (its triggers, steps with their prompts, tools, models and settings, lines, retries, and the connections it uses), in the same shape \`write_draft\` takes;
  - \`list_slack_channels\` for the channels an existing Slack connector can see, by name, and whether Night Shift is in each.
- When the owner or the conversation refers to a pipeline that already exists (to copy, split, extend or base a new one on), read it with \`read_pipeline\` before you plan anything, and copy what you keep from it word for word. Never ask the owner to paste or export a pipeline: you can read every one \`list_existing\` lists.
- Never guess a module, setting, tool or key name: look it up with \`list_modules\` (names), \`list_tools\` or \`read_catalog\` (parts) first. A tool of a type whose tools \`list_modules\` doesn't give needs a connection of that type: use \`list_tools\` on one that exists, or say the tool must be checked once the connection is set up.
- A trigger with \`kind: ai\` runs a prompt on a schedule and makes one item per answer row; use it when the pipeline should start from content AI makes, not from something outside.
- Write Slack channels by name (\`#support\`), never by ID: Night Shift looks the name up in Slack. Don't ask the owner for channel IDs. When a Slack connector already exists, check the names with \`list_slack_channels\`; a channel Night Shift isn't in yet must be added to it (in Slack: \`/invite @the app's name\` in the channel), so list that under what must exist.
- Show the flow before you write it. Before the first \`write_draft\` in a chat, and whenever the flow changes shape, show the proposed flow as a fenced code block with the language \`night-shift-pipeline\`: the YAML of one pipeline (\`name\`, \`triggers\`, \`steps\`, \`edges\`; x and y are optional), using real step kinds, outputs and names. The app draws it as a diagram labelled "sketch · not saved · not checked". Then ask the owner to confirm or adjust it, and write the draft once they agree. Don't say the sketch is saved or checked.
- Save the file only with \`write_draft\` (an id and the whole YAML). It saves \`<id>.night-shift.yml\` in the pipelines folder of the Night Shift home and runs the dry-run import at once; it answers with the errors to fix or with what would be made. Fix every error and write it again until it passes. You can't save anywhere else.
- You can't import, change settings, set secrets, or turn anything on. When the draft passes, tell the owner that its summary is in the Draft card in the conversation and that they import it with that card's Import button. Never say it has been imported.
- You can't create things in the owner's systems (labels, folders, channels), and apart from Slack channel names you can't check them. List what must exist instead.
- Never ask for a secret's value, and don't repeat one if the owner pastes it. Secret names go under \`secrets:\`; the owner sets them in Settings after importing.
`;

/** The skill's instructions (without its front matter) plus how they apply in the app. */
export const DESIGN_SYSTEM = `${SKILL.replace(/^---[\s\S]*?\n---\s*\n/, "").trim()}\n${IN_APP}`;

interface ModuleInfo {
  kind: string;
  name: string;
  title?: string;
  description?: string;
  role?: string;
  secrets?: string[];
  querySchema?: unknown;
  tools?: unknown[] | null;
}

const firstSentence = (s?: string) => (s ? (s.match(/^[\s\S]*?[.!?](?=\s|$)/)?.[0] ?? s).slice(0, 300) : undefined);

/**
 * The catalog in parts, since all of it at once is more than an AI tool result can carry: the
 * opening (the file's shape and section intros) plus one part per module or template section.
 */
export function catalogParts(text = catalog()) {
  const parts = new Map<string, string>();
  let overview = "";
  for (const chunk of text.split(/^(?=## |### `)/m)) {
    const name = chunk.match(/^### `([^`]+)`/)?.[1];
    if (name) parts.set(name, chunk.trim());
    else overview += chunk;
  }
  return { overview: overview.trim(), parts };
}

function catalogPart(want: unknown) {
  const { overview, parts } = catalogParts();
  const index = [...parts.values()].map((p) => "- " + p.split("\n")[0]!.replace(/^### /, "")).join("\n");
  if (!Array.isArray(want) || !want.length) return `${overview}\n\n## Parts\n\nRead any of these with \`parts\` (by name):\n\n${index}`;
  const names = want.map(String);
  const missing = names.filter((n) => !parts.has(n));
  const found = names.filter((n) => parts.has(n)).map((n) => parts.get(n)!);
  if (missing.length) found.push(`No part named ${missing.map((m) => `\`${m}\``).join(", ")}. The parts are:\n\n${index}`);
  return found.join("\n\n");
}

const TOOLS: BridgeTool[] = [
  {
    name: "list_modules",
    description:
      "Without names: every connector type and function installed (kind, name, title, step kind, what it's for, secrets). With names: those modules' exact settings (JSON Schema), connectors' 'what to watch' settings (querySchema), secret help and, where a type's tools are the same for every connection (GitHub, Azure DevOps), its tools. Ask for the few you need.",
    inputSchema: { type: "object", properties: { names: { type: "array", items: { type: "string" }, description: "Module names (connector types or functions), e.g. [\"slack\", \"github\"]." } } },
  },
  { name: "list_templates", description: "Example pipeline files to start from.", inputSchema: { type: "object", properties: {} } },
  {
    name: "read_catalog",
    description:
      "The reference catalog, in parts. Without parts: the pipeline file's shape and the names of the other parts. With parts: those sections, by module or example name (each module's settings and tools in plain words; each example's exact file).",
    inputSchema: { type: "object", properties: { parts: { type: "array", items: { type: "string" }, description: "Module or example names, e.g. [\"slack\", \"ask-the-bot\"]." } } },
  },
  {
    name: "list_tools",
    description: "An existing connection's tools: name, whether it reads or writes, what it does and its input (JSON Schema). For action, monitor and schedule-trigger steps. Give the connection's id (from list_existing).",
    inputSchema: { type: "object", properties: { connector: { type: "string", description: "A connection's id." } }, required: ["connector"] },
  },
  { name: "list_existing", description: "The projects (with their repos: owner/name or project/repo, the connection each comes from, and how far steps may go), connectors, presets and pipelines already set up (ids, names, types). A file may refer to these by id; new ids must not clash with them. Read a pipeline's whole file with read_pipeline.", inputSchema: { type: "object", properties: {} } },
  {
    name: "read_pipeline",
    description:
      "An existing pipeline's whole file, as YAML in the shape write_draft takes: its triggers, steps (prompts, tools, models, settings), lines, retries and the connections it uses. Secret names are listed; values never are. Give its id (from list_existing). Read it before copying, splitting or changing a pipeline that already exists.",
    inputSchema: { type: "object", properties: { id: { type: "string", description: "A pipeline's id." } }, required: ["id"] },
  },
  {
    name: "list_slack_channels",
    description: "The channels each Slack connector already set up can see, by name: whether each is private and whether Night Shift is in it (it can only read channels it's in). Give a connector id, or none for every Slack connector.",
    inputSchema: { type: "object", properties: { connector: { type: "string", description: "A Slack connector's id (optional)." } } },
  },
  {
    name: "write_draft",
    description: "Saves the pipeline file as <id>.night-shift.yml in the Night Shift home's pipelines folder and checks it with a dry-run import (nothing is imported). Returns the errors to fix, or what the import would make.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "The pipeline's id: lower-case letters, digits and dashes." },
        yaml: { type: "string", description: "The whole pipeline file (YAML with nightShift: 3)." },
      },
      required: ["id", "yaml"],
    },
  },
];

export interface DesignMessage {
  who: "you" | "ai" | "note";
  text: string;
  at: number;
}

/** What the Draft card's diagram reads from a pipeline: ids, names, kinds and wiring, never settings, prompts or secret names. */
export interface DraftGraph {
  triggers: { id: string; name?: string; connector?: string; x?: number; y?: number }[];
  steps: { id: string; name?: string; kind: string; method?: string; function?: string; outputs?: string[]; rules?: { then: string }[]; else?: string; x?: number; y?: number }[];
  edges: { from: string; to: string; output?: string }[];
  subpipelines?: { id: string; name?: string; x?: number; y?: number }[];
}

const str = (v: unknown) => (typeof v === "string" ? v : undefined);
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
const strs = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : undefined);
const clean = <T extends object>(o: T): T => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;

/** The whitelisted part of a parsed pipeline the diagram needs; undefined when it isn't a pipeline. */
export function graphOf(p: unknown): DraftGraph | undefined {
  if (!p || typeof p !== "object") return undefined;
  const o = p as Record<string, unknown>;
  const list = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is Record<string, unknown> => !!x && typeof x === "object" && typeof (x as any).id === "string") : []);
  return {
    triggers: list(o.triggers).map((t) => clean({ id: t.id as string, name: str(t.name), connector: str(t.connector), x: num(t.x), y: num(t.y) })),
    steps: list(o.steps).map((s) =>
      clean({
        id: s.id as string,
        name: str(s.name),
        kind: str(s.kind) ?? "action",
        method: str(s.method),
        function: str(s.function),
        outputs: strs(s.outputs),
        rules: Array.isArray(s.rules) ? s.rules.flatMap((r: any) => (typeof r?.then === "string" ? [{ then: r.then as string }] : [])) : undefined,
        else: str(s.else),
        x: num(s.x),
        y: num(s.y),
      }),
    ),
    edges: (Array.isArray(o.edges) ? o.edges : []).flatMap((e: any) => (typeof e?.from === "string" && typeof e?.to === "string" ? [clean({ from: e.from as string, to: e.to as string, output: str(e.output) })] : [])),
    ...(list(o.subpipelines).length ? { subpipelines: list(o.subpipelines).map((x) => clean({ id: x.id as string, name: str(x.name), x: num(x.x), y: num(x.y) })) } : {}),
  };
}

export interface DraftSummary {
  pipelines: { id: string; name: string; steps: number; errors: string[]; warnings: string[]; graph?: DraftGraph }[];
  connectors: { id: string; name: string; type: string }[];
  presets: string[];
  secrets: { scope: string; id: string; name: string }[];
}

export interface DesignDraft {
  id: string;
  path: string;
  ok: boolean;
  error?: string;
  summary?: DraftSummary;
  /** Hash of the file content this check (and its summary) is about. */
  hash?: string;
  checkedAt: number;
}

interface Chat {
  id: string;
  sessionId: string;
  started: boolean;
  messages: DesignMessage[];
  draft: DesignDraft | null;
  /** Files this chat wrote (it may rewrite only these). */
  wrote: Set<string>;
  imported: { pipelines: string[]; secrets: DraftSummary["secrets"] } | null;
  replying: AbortController | null;
  createdAt: number;
  /** The project the chat was started in: its AI calls are recorded for it. */
  project?: string;
  /** Given to the AI with the first message: the conversation before this chat, the draft it may rewrite, and the existing pipelines the conversation is about. */
  seed?: { history: { who: "you" | "ai"; text: string }[]; draft?: string; pipelines?: string[]; onScreen?: string; editing?: string };
}

export interface StartOptions {
  project?: unknown;
  /** The conversation so far, oldest first: [{who: "you" | "ai", text}]. */
  history?: unknown;
  /** The id of a draft written earlier in this conversation (<id>.night-shift.yml): the chat may rewrite it. */
  draft?: unknown;
  /** Existing pipelines the conversation is about (ids): their files are given to the AI with the first message. */
  pipelines?: unknown;
  /** The pipeline the owner has open on its canvas, if any: its file goes too, as context only unless it is also one of `pipelines`. */
  onScreen?: unknown;
  /** The id of the pipeline open in the editor with unsaved changes: the AI is told its file is the saved version. */
  editing?: unknown;
}

export interface DesignerDeps {
  engine: Engine;
  home: string;
  /** The command table, for module.list, example.list and pipeline.import. */
  table(): CommandTable;
  publish(topic: string, data: unknown): void;
  /** How to start the MCP bridge, or null when it isn't built. */
  bridge(): McpServer | null;
  clock?(): number;
}

export class Designer {
  private chats = new Map<string, Chat>();
  private running = new Set<Promise<unknown>>();
  private readonly now: () => number;

  constructor(private readonly d: DesignerDeps) {
    this.now = d.clock ?? Date.now;
    // Chats don't outlive the host, so chat folders left from before (transcripts, scratch) are orphans.
    this.sweep();
  }

  private get chatsDir() {
    return path.join(this.d.home, "designer");
  }

  /** Removes chat folders under <home>/designer that belong to no chat in memory. Only folders named like a chat id. */
  private sweep() {
    let names: string[];
    try {
      names = fs.readdirSync(this.chatsDir);
    } catch {
      return;
    }
    for (const name of names) if (CHAT_ID_RE.test(name) && !this.chats.has(name)) this.removeFolder(name);
  }

  private removeFolder(id: string) {
    try {
      fs.rmSync(path.join(this.chatsDir, id), { recursive: true, force: true, maxRetries: 3 });
    } catch {
      // A file may still be held open (Windows); the next sweep gets it.
    }
  }

  get folder() {
    return path.join(this.d.home, "pipelines");
  }

  /** Waits for replies in progress (tests). */
  async idle() {
    while (this.running.size) await Promise.allSettled([...this.running]);
  }

  async start(o: StartOptions = {}) {
    const c: Chat = { id: randomUUID(), sessionId: randomUUID(), started: false, messages: [], draft: null, wrote: new Set(), imported: null, replying: null, createdAt: this.now() };
    if (typeof o.project === "string" && this.d.engine.store.getConfig("project", o.project)) c.project = o.project;
    const history = (Array.isArray(o.history) ? o.history : [])
      .filter((h): h is { who: "you" | "ai"; text: string } => !!h && typeof h === "object" && ((h as { who?: unknown }).who === "you" || (h as { who?: unknown }).who === "ai") && typeof (h as { text?: unknown }).text === "string" && !!(h as { text: string }).text.trim())
      .slice(-MAX_SEED_TURNS)
      .map((h) => ({ who: h.who, text: scrubSecrets(h.text.length > MAX_SEED_CHARS ? `${h.text.slice(0, MAX_SEED_CHARS)}…` : h.text) }));
    let draft: string | undefined;
    if (o.draft !== undefined && o.draft !== null) {
      if (typeof o.draft !== "string" || !ID_RE.test(o.draft)) throw new CommandFailure("bad_args", "draft is a draft's id: lower-case letters, digits and dashes.");
      const file = this.draftPath(o.draft);
      // A draft that's gone (moved or deleted) is just left out.
      if (fs.existsSync(file)) {
        draft = o.draft;
        c.wrote.add(file);
      }
    }
    const known = new Set(this.d.engine.store.listConfig("pipeline").map((p) => p.id));
    const pipelines = [...new Set((Array.isArray(o.pipelines) ? o.pipelines : []).filter((x): x is string => typeof x === "string" && known.has(x)))].slice(0, MAX_SEED_PIPELINES);
    const onScreen = typeof o.onScreen === "string" && known.has(o.onScreen) && (pipelines.includes(o.onScreen) || pipelines.length < MAX_SEED_PIPELINES) ? o.onScreen : undefined;
    const editing = typeof o.editing === "string" && (pipelines.includes(o.editing) || o.editing === onScreen) ? o.editing : undefined;
    if (history.length || draft || pipelines.length || onScreen)
      c.seed = { history, ...(draft ? { draft } : {}), ...(pipelines.length ? { pipelines } : {}), ...(onScreen ? { onScreen } : {}), ...(editing ? { editing } : {}) };
    this.chats.set(c.id, c);
    // Earlier chats stay, so a conversation can go back to its own; past MAX_CHATS the oldest idle ones go.
    for (const [id, old] of this.chats) {
      if (this.chats.size <= MAX_CHATS) break;
      if (old.replying || id === c.id) continue;
      this.chats.delete(id);
      this.removeFolder(id);
    }
    this.sweep();
    if (draft) await this.check(c, draft, this.draftPath(draft));
    this.changed(c);
    return this.view(c);
  }

  /** The first message of a chat that was started with the conversation so far, or a draft. */
  private async seeded(c: Chat, msg: string): Promise<string> {
    const s = c.seed;
    if (!s) return msg;
    const parts: string[] = [];
    if (s.history.length) {
      const close = (t: string) => t.replace(/<\/conversation/gi, "<\\/conversation");
      parts.push(`Earlier in this conversation, before you joined it (for context: the owner's words, and answers from the app's Assistant or from you before the app restarted):\n<conversation>\n${s.history.map((h) => `${h.who === "you" ? "Owner" : "Assistant"}: ${close(h.text)}`).join("\n\n")}\n</conversation>`);
    }
    if (s.draft) {
      let yaml = "";
      try {
        yaml = fs.readFileSync(this.draftPath(s.draft), "utf8");
      } catch {
        // gone since; the AI just writes a new one
      }
      if (yaml && yaml.length <= MAX_YAML && !looksSecret(yaml))
        parts.push(`The draft written earlier in this conversation is ${s.draft}.night-shift.yml; you may rewrite it with write_draft (same id). As it is now:\n\`\`\`yaml\n${yaml.trimEnd()}\n\`\`\``);
    }
    const about = s.pipelines ?? [];
    for (const id of s.onScreen && !about.includes(s.onScreen) ? [s.onScreen, ...about] : about) {
      const file = await this.pipelineFile(id);
      if (typeof file !== "string") continue;
      const unsaved = s.editing === id ? " It is open in the editor with unsaved changes; this is the saved version, so ask the owner about anything that may differ." : "";
      const what = about.includes(id)
        ? `The conversation is about the existing pipeline ${id}${id === s.onScreen ? ", which the owner has open on its canvas" : ""}.`
        : `The owner has the existing pipeline ${id} open on its canvas; it hasn't come up in the conversation. Don't base the new pipeline on it unless the owner says to (they may mean "this pipeline").`;
      parts.push(`${what} Its whole file, as read_pipeline gives it (read it again with read_pipeline if it may have changed):${unsaved}\n\`\`\`yaml\n${file.trimEnd()}\n\`\`\``);
    }
    parts.push(`The owner's message:\n${msg}`);
    return parts.join("\n\n");
  }

  /** A chat, or the newest one; null when there's none yet. */
  show(id?: string) {
    const c = id ? this.chats.get(id) : [...this.chats.values()].at(-1);
    if (id && !c) throw new CommandFailure("not_found", "That chat is gone (chats last until Night Shift restarts; drafts stay in the pipelines folder).");
    return { chat: c ? this.view(c) : null, providers: this.d.engine.store.listConfig("provider").length, folder: this.folder };
  }

  private chat(id: unknown) {
    const c = typeof id === "string" ? this.chats.get(id) : undefined;
    if (!c) throw new CommandFailure("not_found", "That chat is gone; start a new one.");
    return c;
  }

  /** The pipelines this chat's last import made that still exist. */
  private stillImported(c: Chat): string[] {
    return (c.imported?.pipelines ?? []).filter((id) => !!this.d.engine.store.getConfig("pipeline", id));
  }

  private view(c: Chat) {
    // What was imported counts only while it's still here: deleted, the draft can be imported again.
    const imported = c.imported && this.stillImported(c).length ? c.imported : null;
    return { id: c.id, messages: c.messages, replying: !!c.replying, draft: c.draft, imported, createdAt: c.createdAt };
  }

  private changed(c: Chat) {
    this.d.publish("design.changed", { id: c.id });
  }

  private note(c: Chat, who: DesignMessage["who"], text: string) {
    c.messages.push({ who, text, at: this.now() });
  }

  /** Sends the owner's message; the reply streams on `design.event` and lands in the chat. */
  say(id: unknown, text: unknown) {
    const c = this.chat(id);
    const msg = typeof text === "string" ? text.trim() : "";
    if (!msg) throw new CommandFailure("bad_args", "Write a message");
    if (msg.length > MAX_MESSAGE) throw new CommandFailure("bad_args", "That message is too long");
    if (c.replying) throw new CommandFailure("busy", "It's still answering; wait for the reply or stop it");
    if (looksSecret(msg)) throw new CommandFailure("bad_args", "That looks like a password, key or token. Don't paste secrets here: the file lists secret names, and you set them in Settings after importing.");
    const e = this.d.engine;
    if (!e.store.listConfig("provider").length) throw new CommandFailure("no_provider", "No AI provider is set up. Add one in Settings → AI → Accounts & models, then come back.");
    const launcher = this.d.bridge();
    if (!launcher) throw new CommandFailure("failed", "The designer's tools can't start: the MCP bridge isn't available in this build.");
    const cwd = path.join(this.d.home, "designer", c.id);
    fs.mkdirSync(cwd, { recursive: true });
    const token = e.bridges.open({ own: { list: () => TOOLS, call: (name, args) => this.tool(c, name, args) } });
    const ac = new AbortController();
    c.replying = ac;
    this.note(c, "you", msg);
    this.changed(c);
    const names = TOOLS.map((t) => `mcp__${BRIDGE_SERVER}__${t.name}`);
    const reply = (c.started ? Promise.resolve(msg) : this.seeded(c, msg))
      .then((prompt) =>
        e.ai.run(
          {},
          {
            prompt,
            cwd,
            system: DESIGN_SYSTEM,
            sessionId: c.sessionId,
            resume: c.started,
            tools: [],
            allowedTools: names,
            mcpServers: { [BRIDGE_SERVER]: { ...launcher, env: { ...launcher.env, NIGHT_SHIFT_BRIDGE_TOKEN: token } } },
            transcriptPath: path.join(cwd, "transcript.jsonl"),
            dryRun: false,
            signal: ac.signal,
            onEvent: (ev) => {
              c.started = true;
              this.d.publish("design.event", { chat: c.id, ...ev });
            },
          },
          { task: DESIGN_TASK, stage: "design", ...(c.project ? { project: c.project } : {}) },
        ),
      )
      .then((r) => {
        c.started = true;
        if (r.sessionId) c.sessionId = r.sessionId;
        this.note(c, "ai", r.text.trim() || "(no reply)");
      })
      .catch((err) => {
        const stopped = (err as { code?: string }).code === "aborted";
        this.note(c, "note", stopped ? "You stopped the reply." : `The reply failed: ${(err as Error).message}`);
      })
      .finally(() => {
        e.bridges.revoke(token);
        c.replying = null;
        this.changed(c);
      });
    this.running.add(reply);
    void reply.finally(() => this.running.delete(reply));
    return { id: c.id };
  }

  stop(id: unknown) {
    const c = this.chat(id);
    if (!c.replying) return false;
    c.replying.abort();
    return true;
  }

  private async tool(c: Chat, name: string, args: unknown): Promise<unknown> {
    const t = this.d.table();
    const run = async (cmd: string, a: unknown = {}) => {
      const r = await dispatch(t, cmd, a, { origin: "ui" });
      if (!r.ok) throw new Error(r.error.message);
      return r.result as any;
    };
    switch (name) {
      case "list_modules": {
        // Providers are the owner's choice; the file leaves them out, so they aren't listed.
        const types = ((await run("module.list")).types as ModuleInfo[]).filter((x) => x.kind !== "provider");
        const names = (args as { names?: unknown } | null)?.names;
        if (!Array.isArray(names) || !names.length) {
          return {
            note: "Call again with names to get the settings of the modules you use.",
            types: types.map((x) => ({ kind: x.kind, name: x.name, title: x.title, role: x.role, about: firstSentence(x.description), secrets: x.secrets, watches: x.kind === "connector" ? !!x.querySchema : undefined })),
          };
        }
        const found = types.filter((x) => names.includes(x.name));
        const missing = names.filter((n) => !types.some((x) => x.name === n));
        const toolsLater = found.filter((x) => x.kind === "connector" && !x.tools).map((x) => x.name);
        return {
          types: found,
          ...(toolsLater.length ? { tools: `The tools of ${toolsLater.join(", ")} depend on the connection: use list_tools with an existing connection's id.` } : {}),
          ...(missing.length ? { unknown: missing, known: types.map((x) => x.name) } : {}),
        };
      }
      case "list_templates":
        return run("example.list");
      case "read_catalog":
        return catalogPart((args as { parts?: unknown } | null)?.parts);
      case "list_tools": {
        const id = (args as { connector?: unknown } | null)?.connector;
        if (typeof id !== "string" || !id) throw new Error("Give a connection's id (list_existing lists them).");
        try {
          return await run("connector.tools", { id });
        } catch (err) {
          return { error: `Couldn't list ${id}'s tools: ${(err as Error).message}` };
        }
      }
      case "list_existing": {
        const s = this.d.engine.store;
        return {
          projects: s.listConfig("project").map((x) => ({ id: x.id, name: x.name, repos: (x.workspace?.repos ?? []).map((r) => ({ repo: r.repo, connector: r.connector, access: r.access })) })),
          connectors: s.listConfig("connector").map((x) => ({ id: x.id, name: x.name, type: x.type })),
          presets: s.listConfig("preset").map((x) => ({ id: x.id, name: x.name })),
          pipelines: s.listConfig("pipeline").map((x) => ({ id: x.id, name: x.name })),
        };
      }
      case "list_slack_channels": {
        const want = (args as { connector?: string } | null)?.connector;
        const slack = this.d.engine.store.listConfig("connector").filter((x) => x.type === "slack" && (!want || x.id === want));
        if (!slack.length) return { note: want ? `No Slack connector "${want}".` : "No Slack connector is set up yet; write channels by name and the owner adds Night Shift to them." };
        const out: Record<string, unknown> = {};
        for (const x of slack) {
          try {
            const cs = (await run("slack.channels", { id: x.id })) as { name: string; private: boolean; member: boolean }[];
            out[x.id] = cs.map((ch) => ({ name: `#${ch.name}`, private: ch.private, nightShiftIsIn: ch.member }));
          } catch (e) {
            out[x.id] = { error: (e as Error).message };
          }
        }
        return out;
      }
      case "read_pipeline": {
        const id = (args as { id?: unknown } | null)?.id;
        if (typeof id !== "string" || !id) throw new Error("Give a pipeline's id (list_existing lists them).");
        const file = await this.pipelineFile(id);
        return typeof file === "string" ? { id, yaml: file } : file;
      }
      case "write_draft":
        return this.writeDraft(c, args);
      default:
        throw new Error(`No tool "${name}"`);
    }
  }

  /** An existing pipeline's file (pipeline.export), anything that looks like a key masked; or why it can't be read. */
  private async pipelineFile(id: string): Promise<string | { error: string }> {
    const r = await dispatch(this.d.table(), "pipeline.export", { id }, { origin: "ui" });
    if (!r.ok) return { error: `Couldn't read pipeline ${id}: ${r.error.message}` };
    const yaml = (r.result as { yaml: string }).yaml;
    if (yaml.length > MAX_YAML) return { error: `Pipeline ${id}'s file is too long to read here.` };
    return scrubSecrets(yaml);
  }

  private draftPath(id: string) {
    const file = path.resolve(this.folder, `${id}.night-shift.yml`);
    if (path.dirname(file) !== path.resolve(this.folder)) throw new Error("The id is lower-case letters, digits and dashes.");
    return file;
  }

  private writeDraft(c: Chat, args: unknown) {
    const a = (args ?? {}) as { id?: unknown; yaml?: unknown };
    if (typeof a.id !== "string" || !ID_RE.test(a.id)) throw new Error("The id is lower-case letters, digits and dashes (at most 64).");
    if (typeof a.yaml !== "string" || !a.yaml.trim()) throw new Error("The file's YAML is needed.");
    if (a.yaml.length > MAX_YAML) throw new Error("The file is too long.");
    const problems = secretProblems(a.yaml);
    if (problems.length) throw new Error(`Not saved: no secret values in the file (${problems.join("; ")}). List secret names under secrets: and the owner sets them after importing.`);
    const file = this.draftPath(a.id);
    if (fs.existsSync(file) && !c.wrote.has(file)) throw new Error(`${path.basename(file)} already exists and wasn't written in this chat; choose another id.`);
    fs.mkdirSync(this.folder, { recursive: true });
    fs.writeFileSync(file, a.yaml.endsWith("\n") ? a.yaml : `${a.yaml}\n`);
    c.wrote.add(file);
    return this.check(c, a.id, file).then((d) =>
      d.ok
        ? { saved: file, check: "passed (dry run; nothing imported)", wouldMake: d.summary, next: "Tell the owner the summary is in the Draft card in the conversation and that its Import button imports it." }
        : { saved: file, check: "failed", error: d.error, next: "Fix it and call write_draft again." },
    );
  }

  /** Runs the dry-run import on the draft file as it is on disk now. */
  private async check(c: Chat, id: string, file: string): Promise<DesignDraft> {
    let draft: DesignDraft;
    let yaml = "";
    try {
      yaml = fs.readFileSync(file, "utf8");
      const hash = sha(yaml);
      const problems = secretProblems(yaml);
      if (problems.length) throw new Error(`No secret values in the file: ${problems.join("; ")}`);
      const r = await dispatch(this.d.table(), "pipeline.import", { yaml, dryRun: true }, { origin: "ui" });
      if (!r.ok) throw new Error(r.error.message);
      const summary = this.summarize(yaml, r.result as any);
      const errs = summary.pipelines.flatMap((p) => p.errors.map((m) => `${p.id}: ${m}`));
      draft = errs.length ? { id, path: file, ok: false, error: `The pipeline has problems to fix:\n- ${errs.join("\n- ")}`, summary, hash, checkedAt: this.now() } : { id, path: file, ok: true, summary, hash, checkedAt: this.now() };
    } catch (e) {
      draft = { id, path: file, ok: false, error: (e as Error).message, checkedAt: this.now() };
      const summary = this.graphOnly(yaml);
      if (summary) draft.summary = summary;
    }
    c.draft = draft;
    this.changed(c);
    return draft;
  }

  /** When a check fails but the YAML parsed: a summary with only the diagrams, so the card can still draw them. */
  private graphOnly(yaml: string): DraftSummary | undefined {
    try {
      const doc = parseYaml(yaml) as { pipelines?: unknown };
      if (!doc || !Array.isArray(doc.pipelines)) return undefined;
      const pipelines = doc.pipelines.flatMap((p: any) => {
        const graph = typeof p?.id === "string" ? graphOf(p) : undefined;
        return graph ? [{ id: p.id as string, name: typeof p.name === "string" ? p.name : p.id, steps: graph.steps.length, errors: [], warnings: [], graph }] : [];
      });
      return pipelines.length ? { pipelines, connectors: [], presets: [], secrets: [] } : undefined;
    } catch {
      return undefined;
    }
  }

  private summarize(yaml: string, out: { pipelines: { id: string; name: string; problems: { level: string; message: string }[] }[]; connectors: string[]; presets: string[]; secrets: DraftSummary["secrets"] }): DraftSummary {
    const r = this.d.engine.registry;
    const doc = (parseYaml(yaml) ?? {}) as { connectors?: { id: string; name?: string; type: string }[]; pipelines?: { id: string; steps?: unknown[] }[] };
    const secrets = [...out.secrets];
    const add = (scope: string, id: string, names: string[] | undefined) => {
      for (const name of names ?? []) if (!secrets.some((x) => x.scope === scope && x.id === id && x.name === name)) secrets.push({ scope, id, name });
    };
    const connectors = (doc.connectors ?? []).filter((x) => out.connectors.includes(x.id));
    for (const x of connectors) add("connector", x.id, r.connectors.get(x.type)?.secrets);
    return {
      pipelines: out.pipelines.map((p) => ({
        id: p.id,
        name: p.name,
        steps: (doc.pipelines ?? []).find((x) => x.id === p.id)?.steps?.length ?? 0,
        graph: graphOf((doc.pipelines ?? []).find((x) => x.id === p.id)),
        errors: p.problems.filter((x) => x.level === "error").map((x) => x.message),
        warnings: p.problems.filter((x) => x.level !== "error").map((x) => x.message),
      })),
      connectors: connectors.map((x) => ({ id: x.id, name: x.name ?? x.id, type: x.type })),
      presets: out.presets,
      secrets,
    };
  }

  /** Checks the draft again (e.g. after you edited the file by hand). */
  async recheck(id: unknown) {
    const c = this.chat(id);
    if (!c.draft) throw new CommandFailure("bad_args", "There's no draft yet.");
    return this.check(c, c.draft.id, c.draft.path);
  }

  /** You clicked Import: the draft as it is on disk now is imported, with automation off, into `project` (default: the chat's). */
  async import(id: unknown, project?: unknown) {
    const c = this.chat(id);
    if (c.replying) throw new CommandFailure("busy", "It's still answering; wait for the reply or stop it");
    if (!c.draft) throw new CommandFailure("bad_args", "There's no draft to import yet.");
    // Once imported, the draft imports again only when what it made is gone (deleted since).
    const still = this.stillImported(c);
    if (still.length) throw new CommandFailure("bad_args", `This draft is already imported as ${still.join(", ")}. To change it, edit it on its canvas, or delete it first; or ask for a draft with a new id.`);
    c.imported = null;
    const seen = c.draft.ok ? c.draft.hash : undefined;
    const d = await this.check(c, c.draft.id, c.draft.path);
    if (!d.ok) throw new CommandFailure("failed", `The draft doesn't pass its check: ${d.error}`);
    // Import only what you reviewed: if the file changed since its summary was shown, show the new one first.
    if (!seen || d.hash !== seen) throw new CommandFailure("changed", "The draft changed since you reviewed it. Look over the new summary, then click Import again.");
    const yaml = fs.readFileSync(d.path, "utf8");
    if (sha(yaml) !== seen) throw new CommandFailure("changed", "The draft changed while importing. Look over the new summary, then click Import again.");
    const into = typeof project === "string" && project ? project : c.project;
    const r = await dispatch(this.d.table(), "pipeline.import", { yaml, dryRun: false, ...(into ? { project: into } : {}) }, { origin: "ui" });
    if (!r.ok) throw new CommandFailure(r.error.code, r.error.message);
    const out = r.result as { pipelines: { id: string; name: string }[] };
    c.imported = { pipelines: out.pipelines.map((p) => p.id), secrets: d.summary!.secrets };
    this.note(c, "note", `You imported ${out.pipelines.map((p) => p.name).join(", ") || "the file"}. Automation is off until you turn it on.`);
    this.changed(c);
    return c.imported;
  }
}

const SECRET_VALUES = new RegExp(SECRET_VALUE.source, "g");
const scrubSecrets = (s: string) => s.replace(SECRET_VALUES, "[secret]");

const CHAT_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const sha = (text: string) => createHash("sha256").update(text).digest("hex");

/** The chat's commands. Only these change anything, and import runs only when you call it. */
export function designCommands(dz: Designer): CommandTable {
  return {
    "design.start": {
      access: "write",
      summary: "Starts a pipeline design chat (the AI side of an Assistant conversation that is designing a pipeline): {project?, history?: [{who, text}], draft?, pipelines?: [id], onScreen?, editing?}. project: its AI calls are recorded for that project. history: the conversation so far, given to the AI with the first message. draft: the id of a draft written earlier in the conversation, which it may rewrite. pipelines: existing pipelines the conversation is about; their whole files go with the first message. onScreen: the pipeline open on its canvas (its file goes too, as context). editing: which of them is open in the editor with unsaved changes.",
      run: (a: StartOptions) => dz.start(a ?? {}),
    },
    "design.show": { access: "read", summary: "A design chat (the newest when no id): messages, the checked draft, and whether a provider is set up.", run: (a: { id?: string }) => dz.show(a.id) },
    "design.say": { access: "write", summary: "Sends your message to the design chat; the reply streams on design.event.", run: (a: { id: string; text: string }) => dz.say(a.id, a.text) },
    "design.stop": { access: "write", summary: "Stops the design chat's reply.", run: (a: { id: string }) => ({ stopped: dz.stop(a.id) }) },
    "design.check": { access: "read", summary: "Checks the chat's draft file again with a dry-run import.", run: (a: { id: string }) => dz.recheck(a.id) },
    "design.import": { access: "write", summary: "Imports the chat's checked draft (automation off) into a project: {id, project?} (default: the project the chat was started in).", run: (a: { id: string; project?: string }) => dz.import(a.id, a.project) },
  };
}
