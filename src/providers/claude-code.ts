import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { bothForms, gitDataDenies, gitDenies, gitGuard, gitOnlyShell, noRepoPrograms, privateDenies, rootedPath } from "./agent-access.js";
import { childEnv, mergeEnv, notPassed, projectEnv, type ChildEnvOptions } from "./child-env.js";
import { execChild, fitsLine, runAgent, setSpawn, startChild, tempFile } from "./child.js";
import { billed, perr } from "./http.js";
import { findClaude, installText, resolveEnv } from "./programs.js";
import { defineProvider, type Capability, type LimitWindow, type ModelInfo, type ProviderError, type ProviderRunRequest, type RunEvent, type Usage, type Zod } from "../sdk/index.js";
import { ANTHROPIC_PRICES_COPY, byVersionDesc, claudeIdOf, readAnthropicPrices, withClaudePrices, type ClaudePrice } from "./price-pages.js";

/**
 * Claude Code as an AI provider: `ask` is `claude -p` with a JSON schema, and `run` is a Claude Code
 * session in the work's folder, streamed as JSON into a transcript.
 *
 * - Subscription mode uses the local sign-in. The child gets an allow-list of Night Shift's own
 *   environment (child-env.ts), so a key, token or address there can't switch billing.
 * - API-key mode sets `ANTHROPIC_API_KEY` from this instance's secret, for that child only.
 * - A separate `configDir` (CLAUDE_CONFIG_DIR) is another account's sign-in.
 * - Nothing prompts: `dontAsk` mode denies anything not on the run's allow list.
 * - Programs are spawned with argument arrays, never a shell.
 * - A run loads no settings files, the account's or the repo's (`--setting-sources ""`): allow rules
 *   in them would add to the run's own (an owner's `Bash(git -C:*)` let an agent push from any repo).
 *   The CLAUDE.md of the run's folder still loads, as that of an added folder.
 * - A run with plugin skills gets each staged plugin with `--plugin-dir` and the Skill tool.
 */

/** One row of Claude Code's own model list (the `models` of its initialize response). */
export interface ClaudeCodeModel {
  /** What `--model` takes: an alias (`opus`, `fable`), `default`, or a full model id. */
  value: string;
  /** The model id an alias points at now (`claude-fable-5-2`); the id itself for a full id. */
  resolvedModel?: string;
  /** e.g. "Fable 5.2". */
  displayName: string;
}

/**
 * Night Shift's list from Claude Code's: each alias (`fable` → claude-fable-5-2, titled "Claude
 * Fable (newest)"), then the versions, including those the aliases point at. `default` is left
 * out (an empty model setting already means Claude Code's default). Prices come from Anthropic's
 * price page; an alias has its version's.
 */
export function claudeCodeModels(listed: ClaudeCodeModel[], prices: ClaudePrice[], from: "vendor" | "built-in"): ModelInfo[] {
  const caps: Capability[] = ["agent", "ask", "vision"];
  const titleOf = (n: string) => (/^claude/i.test(n) ? n : `Claude ${n}`);
  const aliases: ModelInfo[] = [];
  const versions = new Map<string, ModelInfo>();
  for (const m of listed) {
    if (m.value === "default") continue;
    const name = titleOf(m.displayName);
    const family = claudeIdOf(name)?.family;
    const fam = family ? { family } : {};
    const target = m.resolvedModel && m.resolvedModel !== m.value ? m.resolvedModel : undefined;
    if (!target) {
      if (!versions.has(m.value)) versions.set(m.value, { id: m.value, title: name, capabilities: caps, ...fam });
      continue;
    }
    const label = family ? `${family[0]!.toUpperCase()}${family.slice(1)}` : m.value;
    aliases.push({ id: m.value, title: `Claude ${label} (newest)`, capabilities: caps, aliasOf: target, ...fam });
    if (!versions.has(target)) versions.set(target, { id: target, title: name, capabilities: caps, ...fam });
  }
  const priced = withClaudePrices([...versions.values()], prices, from);
  const byId = new Map(priced.map((v) => [v.id, v]));
  const sortKey = (v: ModelInfo) => claudeIdOf(v.title ?? "")?.version ?? [];
  priced.sort((a, b) => (a.family ?? "").localeCompare(b.family ?? "") || byVersionDesc({ version: sortKey(a) }, { version: sortKey(b) }));
  const pricedAliases = aliases.map((a) => {
    const v = byId.get(a.aliasOf!);
    return { ...a, ...(v?.family && !a.family ? { family: v.family } : {}), ...(v?.price ? { price: v.price, priceFrom: v.priceFrom } : {}) };
  });
  return [...pricedAliases, ...priced];
}

export { setSpawn };

export const LIST_TIMEOUT = { ms: 60_000 };

/** Writes a run's MCP servers to a private temp file next to its transcript (server env can hold secrets). */
function writeMcpFile(req: Pick<ProviderRunRequest, "mcpServers" | "sessionId" | "transcriptPath">): string | null {
  if (!Object.keys(req.mcpServers).length) return null;
  const servers = Object.fromEntries(Object.entries(req.mcpServers).map(([k, v]) => [k, { type: "stdio", ...v }]));
  return tempFile(path.dirname(req.transcriptPath), `mcp-${req.sessionId}-${process.pid}-${Date.now()}.json`, JSON.stringify({ mcpServers: servers }));
}

/**
 * Asks a Claude Code program for its model list over its stream-json control protocol: one
 * `control_request` line (subtype "initialize") on stdin, answered by a `control_response` line
 * with the same request id whose `response.models` is the list. No user message is sent, so no
 * turn runs and nothing is billed. Throws the child's error text (for `classify`) if it fails.
 */
export async function askModels(file: string, pre: string[], env: NodeJS.ProcessEnv, cwd: string, timeoutMs = LIST_TIMEOUT.ms): Promise<ClaudeCodeModel[]> {
  const id = randomUUID();
  let buf = "";
  let answer!: (r: ClaudeCodeModel[] | Error) => void;
  const answered = new Promise<ClaudeCodeModel[] | Error>((resolve) => (answer = resolve));
  const c = startChild({
    file,
    args: [...pre, "--output-format", "stream-json", "--verbose", "--input-format", "stream-json", "--setting-sources", ""],
    cwd,
    env,
    input: JSON.stringify({ type: "control_request", request_id: id, request: { subtype: "initialize" } }) + "\n",
    // It ends when its input does, so that stays open until it has answered.
    keepOpen: true,
    timeoutMs,
    onStdout: (chunk) => {
      buf += chunk;
      let i: number;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        let m: any;
        try {
          m = JSON.parse(line);
        } catch {
          continue;
        }
        if (m?.type !== "control_response" || m.response?.request_id !== id) continue;
        const models = m.response.response?.models;
        if (m.response.subtype !== "success") answer(new Error(String(m.response.error ?? "Claude Code couldn't list its models")));
        else answer(Array.isArray(models) ? (models as ClaudeCodeModel[]) : new Error("Claude Code's answer had no model list; update Claude Code"));
      }
    },
  });
  const ended = c.done.then((e) => {
    if (e.code === 127) return Object.assign(new Error("Claude Code wasn't found"), { code: "ENOENT" });
    if (e.timedOut) return new Error(`Claude Code didn't list its models within ${Math.round(timeoutMs / 1000)} seconds; update Claude Code if this keeps happening`);
    return new Error(e.error ?? `Claude Code exited (${e.code}) before it listed its models`);
  });
  const r = await Promise.race([answered, ended]);
  c.kill();
  if (r instanceof Error) throw r;
  return r;
}

export const DEFAULT_RUN_TOOLS = ["Read", "Glob", "Grep", "Edit", "Write"];
const READ_ONLY_TOOLS = new Set(["Read", "Glob", "Grep", "LS", "WebSearch", "WebFetch", "Skill"]);

/**
 * The start of a run's `claude -p` arguments: the session, folders, permissions, tools and, for a
 * run with plugin skills, the staged plugins. Dry runs keep only read-only tools.
 */
export function runArgs(req: Pick<ProviderRunRequest, "sessionId" | "addDirs" | "tools" | "allowedTools" | "deniedTools" | "dryRun" | "skills">, resume: boolean): string[] {
  const base = (t: string) => t.replace(/\(.*$/, "");
  const skills = req.skills ?? [];
  const asked = skills.length ? [...req.tools, "Skill"] : req.tools;
  const askedAllowed = skills.length ? [...req.allowedTools, "Skill"] : req.allowedTools;
  const tools = req.dryRun ? asked.filter((t) => READ_ONLY_TOOLS.has(base(t))) : asked;
  const allowed = req.dryRun ? askedAllowed.filter((t) => !/^[A-Z]/.test(t) || READ_ONLY_TOOLS.has(base(t))) : askedAllowed;
  const args = ["-p", "--output-format", "stream-json", "--verbose"];
  if (resume) args.push("--resume", req.sessionId);
  else args.push("--session-id", req.sessionId);
  if (req.addDirs?.length) args.push("--add-dir", ...req.addDirs);
  // No settings files (an empty value, as Claude Code's own SDK sends): their allow rules would widen the run's.
  args.push("--setting-sources", "");
  for (const d of new Set(skills.map((s) => s.pluginDir))) args.push("--plugin-dir", d);
  args.push("--permission-mode", "dontAsk", "--permission-prompts", "none");
  args.push("--tools", [...new Set(tools.map(base))].join(","));
  if (allowed.length) args.push("--allowedTools", [...new Set(allowed)].join(","));
  if (req.deniedTools?.length) args.push("--disallowedTools", req.deniedTools.join(","));
  return args;
}

/** Reads of a folder outside the run's own, as a rule. */
const readRule = (dir: string) => (/^[A-Za-z]:/.test(dir) ? `Read(${dir.replace(/\\/g, "/").replace(/\/+$/, "")}/**)` : `Read(${rootedPath(dir)}/**)`);

/** Makes Claude Code load the CLAUDE.md of `--add-dir` folders, which it does even with no settings files. */
export const ADDED_CLAUDE_MD = { CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD: "1" };

/** With no settings files, Claude Code doesn't load a subfolder's CLAUDE.md when the agent reads there, so the agent is told to. */
export const CLAUDE_MD_NOTE =
  "Only the CLAUDE.md at the top of your working folder and of each added folder is loaded for you. Before you work in a subfolder, or in another repo's folder, read any CLAUDE.md in it and in the folders above it, up to the repo's top, and follow it there.";

/** Variables that say which account Claude Code uses, or where its calls go: the account's to set, never a project's. */
const ACCOUNT_ENV = /^(ANTHROPIC_(API_KEY|AUTH_TOKEN|PROFILE|CONFIG_DIR|CUSTOM_HEADERS|(\w+_)?BASE_URL)|CLAUDE_CONFIG_DIR|CLAUDE_CODE_OAUTH_TOKEN|CLAUDE_CODE_USE_(?!POWERSHELL)\w+)$/i;

/** Claude Code's own settings a computer may have as variables; none of them is a key or picks an account. */
export const CLAUDE_ENV = [
  "CLAUDE_CODE_GIT_BASH_PATH",
  "CLAUDE_CODE_SHELL",
  "CLAUDE_CODE_SHELL_PREFIX",
  "CLAUDE_CODE_USE_POWERSHELL_TOOL",
  "CLAUDE_CODE_CERT_STORE",
  "CLAUDE_CODE_CLIENT_CERT",
  "CLAUDE_CODE_CLIENT_KEY",
  "CLAUDE_CODE_MAX_OUTPUT_TOKENS",
  "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC",
  "MAX_THINKING_TOKENS",
  "BASH_DEFAULT_TIMEOUT_MS",
  "BASH_MAX_TIMEOUT_MS",
  "BASH_MAX_OUTPUT_LENGTH",
  "API_TIMEOUT_MS",
  "MCP_TIMEOUT",
  "MCP_TOOL_TIMEOUT",
  "MAX_MCP_OUTPUT_TOKENS",
  "DISABLE_TELEMETRY",
  "DISABLE_ERROR_REPORTING",
  "DISABLE_AUTOUPDATER",
];

/**
 * A run's environment: the account's, then the project's variables, then what makes added folders'
 * CLAUDE.md load. A run whose shell is only git also gets git without the repo's hooks: it can edit
 * those, so `git commit` would run any code it likes, outside its shell rules. Its git also refuses
 * to read files outside the repo (`gitGuard`).
 */
export function agentEnv(account: NodeJS.ProcessEnv, req: Pick<ProviderRunRequest, "env" | "allowedTools">, log: (m: string) => void): Record<string, string> {
  const e = mergeEnv(account, projectEnv(req.env, ACCOUNT_ENV, log), ADDED_CLAUDE_MD);
  return gitOnlyShell(req.allowedTools) ? mergeEnv(e, noRepoPrograms(e), gitGuard(req.allowedTools)) : e;
}

/**
 * How a Claude Code agent run is started, whichever account it is on: the arguments, and the temp
 * files they name (for `runAgent` to remove). The run's own folder is also an added one, which is
 * what loads its CLAUDE.md without settings files.
 */
export function agentCall(req: ProviderRunRequest, resume: boolean, o: { model?: string; maxTurns?: number; home?: string; account?: string }): { args: string[]; files: string[] } {
  const dirs = [...new Set([req.cwd, ...(req.addDirs ?? [])])];
  const reads = req.tools.some((t) => /^Read\b/.test(t));
  const plugins = [...new Set((req.skills ?? []).map((s) => s.pluginDir))];
  // A skill's own files (its references, its plugin's scripts) are outside the run's folders.
  const allowedTools = bothForms([...req.allowedTools, ...(reads ? plugins.map(readRule) : [])]);
  const deniedTools = [
    ...(req.deniedTools ?? []),
    ...(req.tools.length ? privateDenies({ home: o.home, account: o.account, given: [...dirs, ...(req.scratchDir ? [req.scratchDir] : [])], userHome: os.homedir() }) : []),
    ...gitDenies(req.allowedTools),
    ...gitDataDenies(req.allowedTools, dirs),
  ];
  const args = runArgs({ ...req, addDirs: dirs, allowedTools, deniedTools }, resume);
  const files: string[] = [];
  // Only the run's MCP servers.
  args.push("--strict-mcp-config");
  const mcpFile = writeMcpFile(req);
  if (mcpFile) {
    files.push(mcpFile);
    args.push("--mcp-config", mcpFile);
  }
  if (o.model) args.push("--model", o.model);
  if (o.maxTurns) args.push("--max-turns", String(o.maxTurns));
  const system = [req.system, reads ? CLAUDE_MD_NOTE : ""].filter(Boolean).join("\n\n");
  if (!fitsLine(system, args)) {
    const f = tempFile(path.dirname(req.transcriptPath), `system-${req.sessionId}-${process.pid}-${Date.now()}.md`, system);
    files.push(f);
    args.push("--append-system-prompt-file", f);
  } else if (system) args.push("--append-system-prompt", system);
  return { args, files };
}

/** Night Shift's home, from an account's own folder in it (`<home>/providers/<id>`). */
export const homeOf = (dataDir: string | undefined) => (dataDir && path.basename(path.dirname(dataDir)) === "providers" ? path.dirname(path.dirname(dataDir)) : undefined);

/**
 * The model that did the work, from a result's `modelUsage`, which also lists the helper models
 * Claude Code used: the one asked for when it's there, else the one that cost the most.
 */
export function mainModel(modelUsage: Record<string, any> | undefined, asked?: string): string | undefined {
  const all = Object.entries(modelUsage ?? {});
  if (asked && all.some(([id]) => id === asked)) return asked;
  const weight = (u: any) => [Number(u?.costUSD) || 0, Number(u?.outputTokens) || 0] as const;
  return all.sort(([, a], [, b]) => weight(b)[0] - weight(a)[0] || weight(b)[1] - weight(a)[1])[0]?.[0];
}

/** Why a result isn't a finished answer, or null. Claude Code can end early (its step limit) without `is_error`. */
export function resultProblem(res: any): string | null {
  if (!res.is_error && (res.subtype === undefined || res.subtype === "success")) return null;
  if (res.subtype === "error_max_turns") return `it stopped at its limit${res.num_turns ? ` of ${res.num_turns} steps` : ""} before finishing. Raise the account's **Most steps per run**, or give the step less to do`;
  // Newer Claude Code puts why in `errors` (with no `result`), e.g. on error_during_execution.
  const why = [res.is_error ? res.result : "", ...(Array.isArray(res.errors) ? res.errors : [])].filter((x) => x != null && x !== "").map(String).join("; ");
  return why || String(res.subtype ?? "it ended with an error");
}

interface Cfg {
  passEnv?: string[];
  command?: string[];
  auth: "subscription" | "api_key";
  configDir?: string;
  model?: string;
  askModel?: string;
  timeoutMin: number;
  maxTurns?: number;
}

/**
 * Whether Claude Code's error says Anthropic's service is down or can't be reached: a server error, or no
 * connection. Read only from its own "API Error" line, never from what a tool or MCP server printed.
 */
export const apiDown = (text: string, status?: number | null): boolean =>
  (typeof status === "number" && status >= 500) || /\bAPI Error:?\s*\(?(?:repeated )?5\d\d\b|\bAPI Error:?\s*(?:the )?(?:socket )?connection (?:error|was closed)|\bunable to connect to (?:the )?API\b/i.test(text);

const USAGE_LIMIT_TEXT = /usage limit|limit reached|out of extra usage|rate limit/i;

/**
 * Maps Claude Code's `rate_limit_info` (from a `rate_limit_event`) to a limit window. Never throws;
 * returns null when there is nothing usable.
 */
export function limitOf(info: any): LimitWindow | null {
  try {
    if (!info || typeof info !== "object") return null;
    const type = String(info.rateLimitType ?? "");
    let kind: LimitWindow["kind"] = "other";
    let label: string | undefined;
    if (type === "five_hour") kind = "five_hour";
    else if (type === "seven_day") kind = "weekly";
    else if (type === "seven_day_opus" || type === "seven_day_sonnet") {
      kind = "weekly_model";
      label = type === "seven_day_opus" ? "Opus" : "Sonnet";
    } else if (type) label = type;
    const status = String(info.status ?? "");
    if (!status && info.utilization == null) return null;
    const state: LimitWindow["state"] = status === "allowed" ? "ok" : status === "allowed_warning" ? "warning" : status ? "limited" : "ok";
    const w: LimitWindow = { kind, state };
    if (label) w.label = label;
    const raw = Number(info.utilization ?? info.used_percentage ?? info.usedPercentage);
    if (info.utilization != null || info.used_percentage != null || info.usedPercentage != null) {
      if (Number.isFinite(raw)) {
        // Fractions (0-1) and percentages (0-100) both appear in the wild.
        const pct = raw <= 1 && info.utilization != null ? raw * 100 : raw;
        w.usedPct = Math.max(0, Math.min(100, Math.round(pct)));
      }
    }
    const at = Number(info.resetsAt);
    if (Number.isFinite(at) && at > 0) w.resetsAt = new Date(at * 1000).toISOString();
    return w;
  } catch {
    return null;
  }
}
const SIGNED_OUT_TEXT = /not logged in|please run \/login|invalid api key|authentication_error|oauth token/i;

/** The "Also pass these variables" setting, the same on every account that runs a program here. */
export const passEnvField = (z: Zod) =>
  z
    .array(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*\*?$/, { error: "Letters, digits and _; end with * for every name that starts so" }).describe("A variable's name, or the start of several followed by *."))
    .optional()
    .describe("Names of environment variables on this computer to pass on, one per line (a name ending in * covers all that start with it). The program and the commands its agents run already get what Windows, proxies, git and build tools need; anything else is left out. Values stay on this computer.")
    .meta({ title: "Also pass these variables" });

export default defineProvider({
  kind: "provider",
  type: "claude-code",
  title: "Claude Code",
  description: "Runs the Claude Code program on this computer, signed in with your Claude subscription or an API key.",
  secrets: ["apiKey"],
  secretHelp: {
    apiKey: "Only for auth \"api_key\": an Anthropic API key from the Claude Console (API keys). Subscription mode uses your Claude Code sign-in instead.",
  },
  configSchema: (z) =>
    z.object({
      /** The program and any leading arguments; defaults to the newest Claude Code on this computer. */
      command: z
        .array(z.string().describe("One part of the command: the program first, then each extra argument on its own line."))
        .min(1, { error: "Add the program to run, or leave this empty" })
        .optional()
        .describe("The Claude Code program to run, followed by any extra arguments, one per line. Leave empty to use the newest Claude Code on this computer, including the Claude desktop app's own copy.")
        .meta({ title: "Program to run" }),
      auth: z
        .enum(["subscription", "api_key"], { error: "Choose a Claude subscription or an Anthropic API key" })
        .default("subscription")
        .describe("How Claude Code signs in. A subscription uses your Claude sign-in; an API key uses the key saved in this provider's secrets and is billed by usage.")
        .meta({ title: "Sign-in method", options: { subscription: "Claude subscription", api_key: "Anthropic API key" } }),
      configDir: z
        .string()
        .optional()
        .describe("A folder where Claude Code keeps this account's sign-in and settings, so you can use more than one account side by side. Leave empty to use Claude Code's usual folder.")
        .meta({ title: "Account folder" }),
      model: z
        .string()
        .optional()
        .describe("Used only by a job step that names no model (Settings → AI picks a model for each job). Leave empty to use Claude Code's own default then.")
        .meta({ title: "Default model", suggest: "model" }),
      askModel: z
        .string()
        .optional()
        .describe("Used only for questions (not agent runs) by a job step that names no model. Leave empty to use the default model above.")
        .meta({ title: "Model for questions", suggest: "model" }),
      timeoutMin: z
        .number({ error: "Enter a number" })
        .positive({ error: "Enter a number of minutes above 0" })
        .default(60)
        .describe("How long a question or agent run may take before it is stopped, in minutes.")
        .meta({ title: "Time limit (minutes)" }),
      maxTurns: z
        .number({ error: "Enter a number" })
        .int({ error: "Enter a whole number" })
        .positive({ error: "Enter a number above 0" })
        .optional()
        .describe("The most back-and-forth steps an agent run may take before it stops. Leave empty to use Claude Code's own limit.")
        .meta({ title: "Most steps per run" }),
      passEnv: passEnvField(z),
    }),
  create: (ctx) => {
    const cfg = ctx.config as Cfg;
    /** The program and its leading arguments, looked up on each call so a program installed or updated while the app runs is found. */
    const command = async () => cfg.command ?? findClaude(resolveEnv());

    // This computer's own sign-in folder and token count only for the account with no folder of its own.
    const envOptions: ChildEnvOptions = {
      also: [...CLAUDE_ENV, ...(cfg.configDir ? [] : ["CLAUDE_CONFIG_DIR", ...(cfg.auth === "subscription" ? ["CLAUDE_CODE_OAUTH_TOKEN"] : [])])],
      pass: cfg.passEnv,
      never: /^ANTHROPIC_API_KEY$/i,
    };
    let told = false;

    /** The environment of everything Night Shift runs itself: an allow-list, plus this account's sign-in. */
    const env = () => {
      const left = told ? [] : notPassed(/^(ANTHROPIC_|CLAUDE_CODE_USE_)/i, envOptions);
      told = true;
      if (left.length) ctx.log(`set on this computer but not passed to Claude Code: ${left.join(", ")}. If this account needs them, add them to its "Also pass these variables".`);
      return signedIn(childEnv(envOptions));
    };

    /** For a console window you use yourself (sign in, continue a session): your own environment, less any key that would switch the account. */
    const ownEnv = () => {
      const e: NodeJS.ProcessEnv = { ...process.env };
      delete e.ANTHROPIC_API_KEY;
      delete e.ELECTRON_RUN_AS_NODE;
      delete e.CLAUDECODE;
      return signedIn(e);
    };

    async function signedIn(e: NodeJS.ProcessEnv): Promise<NodeJS.ProcessEnv> {
      if (cfg.configDir) e.CLAUDE_CONFIG_DIR = cfg.configDir;
      if (cfg.auth === "api_key") {
        const key = await ctx.secret("apiKey");
        if (!key) throw perr("signed_out", `${ctx.name} uses an API key, but none is saved. Set it with: ns secret set provider ${ctx.id} apiKey`);
        e.ANTHROPIC_API_KEY = key;
      }
      return e;
    }

    const costSource: Usage["costSource"] = cfg.auth === "subscription" ? "api-equivalent" : "vendor";
    const usageOf = (r: any): Usage => ({
      inputTokens: r?.usage?.input_tokens,
      outputTokens: r?.usage?.output_tokens,
      cacheReadTokens: r?.usage?.cache_read_input_tokens,
      cacheWriteTokens: r?.usage?.cache_creation_input_tokens,
      costUsd: r?.total_cost_usd,
      costSource,
    });

    async function exec(args: string[], input: string, timeoutMs: number, signal?: AbortSignal) {
      const [file, ...pre] = await command();
      return execChild({ file: file!, args: [...pre, ...args], cwd: neutralDir(), env: await env(), input, timeoutMs, signal });
    }

    const neutralDir = () => {
      const d = path.join(os.tmpdir(), "night-shift-ask");
      fs.mkdirSync(d, { recursive: true });
      return d;
    };

    function notFound(): ProviderError {
      return perr("signed_out", `Claude Code isn't installed on this computer. Install it: ${installText("claude-code")}, or set **Program to run**.`);
    }

    function classify(text: string, apiStatus?: number | null, resetsAt?: string): ProviderError | null {
      const down = () => Object.assign(perr("unavailable", `Claude Code: ${text.slice(0, 300)}`), apiStatus ? { status: apiStatus } : {});
      if (apiStatus && apiStatus >= 500) return down();
      if (apiStatus === 429 || USAGE_LIMIT_TEXT.test(text)) return perr("usage_limit", `Claude Code usage limit: ${text.slice(0, 200)}`, resetsAt);
      if (apiStatus === 401 || SIGNED_OUT_TEXT.test(text)) return perr("signed_out", `Claude Code isn't signed in: ${text.slice(0, 200)}`);
      if (apiDown(text)) return down();
      return null;
    }

    return {
      sessionScope: () => `claude-code:${cfg.configDir ? path.resolve(cfg.configDir).toLowerCase() : "default"}`,
      eventsOf,
      loadsSkills: true,
      costSource,
      /**
       * Continues a session by hand: `claude --resume <id>` in a console window of its own, in the
       * work's folder, with this instance's account. The same session, not a fork.
       */
      async openSession(req) {
        if (!/^[A-Za-z0-9_-]{1,128}$/.test(req.sessionId)) throw new Error("That isn't a session id");
        const e = await ownEnv();
        const [file, ...pre] = await command();
        await new Promise<void>((resolve, reject) => {
          const child = spawn(file!, [...pre, "--resume", req.sessionId], { cwd: req.cwd, env: e, stdio: "ignore", detached: true, windowsHide: false });
          child.once("error", reject);
          child.once("exit", () => resolve());
        });
      },
      /** Subscription sign-in: `claude auth login` in a console window of its own, with this instance's account folder. */
      ...(cfg.auth === "subscription"
        ? {
            async signIn() {
              const e = await ownEnv();
              const [file, ...pre] = await command();
              await new Promise<void>((resolve, reject) => {
                const child = spawn(file!, [...pre, "auth", "login"], { cwd: neutralDir(), env: e, stdio: "ignore", detached: true, windowsHide: false });
                child.once("error", (err) => reject((err as NodeJS.ErrnoException).code === "ENOENT" ? notFound() : err));
                child.once("exit", () => resolve());
              });
            },
          }
        : {}),
      async ask(req) {
        // Claude Code's validator doesn't know zod's draft 2020-12 "$schema" URI and rejects the
        // whole schema, so drop that key (the schema itself is plain enough for any draft).
        const { $schema: _draft, ...schema } = req.jsonSchema as Record<string, unknown>;
        const args = ["-p", "--output-format", "json", "--json-schema", JSON.stringify(schema), "--tools", "", "--setting-sources", "", "--strict-mcp-config", "--no-session-persistence", "--permission-mode", "dontAsk", "--permission-prompts", "none"];
        const model = req.model ?? cfg.askModel ?? cfg.model;
        if (model) args.push("--model", model);
        const long = req.system && !fitsLine(req.system, args) ? tempFile(neutralDir(), `system-${randomUUID()}.md`, req.system) : null;
        if (long) args.push("--system-prompt-file", long);
        else if (req.system) args.push("--system-prompt", req.system);
        const r = await exec(args, req.prompt, cfg.timeoutMin * 60_000, req.signal).finally(() => long && fs.rmSync(long, { force: true }));
        if (r.code === 127) throw notFound();
        if (r.aborted) throw perr("aborted", "The question was stopped.");
        if (r.timedOut) throw new Error(`The question took longer than ${cfg.timeoutMin} minutes and was stopped`);
        let out: any;
        try {
          out = JSON.parse(r.stdout);
        } catch {
          throw classify(r.stderr) ?? new Error(`Claude Code failed (exit ${r.code}): ${r.stderr.slice(0, 300) || r.stdout.slice(0, 300)}`);
        }
        // Whatever comes of it from here, the call was made: a failure says what it used.
        const failed = (e: Error) => billed(e, usageOf(out), mainModel(out.modelUsage, model));
        const problem = resultProblem(out);
        if (problem) throw failed(classify(problem, out.api_error_status) ?? new Error(`Claude Code: ${problem.slice(0, 300)}`));
        let value = out.structured_output;
        if (value === undefined) {
          try {
            value = JSON.parse(out.result);
          } catch {
            throw failed(new Error("Claude Code returned no structured answer"));
          }
        }
        return { value, model: mainModel(out.modelUsage, model), usage: usageOf(out), sessionId: out.session_id };
      },

      async run(req) {
        const e = agentEnv(await env(), req, ctx.log);
        const first = await runOnce(req, e, req.resume);
        // A resume of a session that was never written (stopped before its first turn) starts fresh.
        if (req.resume && first.missingSession) {
          ctx.log(`session ${req.sessionId} wasn't found; starting it fresh`);
          return finish(await runOnce({ ...req, prompt: req.freshPrompt ?? req.prompt }, e, false), req.model ?? cfg.model);
        }
        return finish(first, req.model ?? cfg.model);
      },

      // Claude Code also takes full model ids it doesn't list, so the list isn't every id it accepts.
      modelsComplete: false,
      /**
       * The models Claude Code itself offers this sign-in (as its /model picker does), asked of the
       * configured program with this instance's account; no prompt is sent. Priced from Anthropic's
       * price page.
       */
      async listModels() {
        const e = await env();
        const [file, ...pre] = await command();
        let listed: ClaudeCodeModel[];
        try {
          listed = await askModels(file!, pre, e, neutralDir());
        } catch (err) {
          if ((err as NodeJS.ErrnoException).code === "ENOENT") throw notFound();
          throw classify((err as Error).message) ?? err;
        }
        const read = await readAnthropicPrices(ctx.log);
        return claudeCodeModels(listed, read ?? ANTHROPIC_PRICES_COPY, read ? "vendor" : "built-in");
      },

      async status() {
        if (cfg.auth === "api_key") {
          const key = await ctx.secret("apiKey");
          return key ? { ok: true, detail: "API key saved" } : { ok: false, detail: "No API key saved" };
        }
        const r = await exec(["auth", "status", "--json"], "", 30_000);
        if (r.code === 127) return { ok: false, detail: notFound().message };
        try {
          const s = JSON.parse(r.stdout) as { loggedIn?: boolean; authMethod?: string; email?: string };
          return s.loggedIn ? { ok: true, detail: `signed in (${s.authMethod ?? "subscription"})` } : { ok: false, detail: "Claude Code isn't signed in. Run `claude` and sign in." };
        } catch {
          return { ok: false, detail: `Couldn't read Claude Code's sign-in: ${r.stderr.slice(0, 200)}` };
        }
      },
    };

    function finish(r: RunOutcome, asked?: string) {
      const res = r.result;
      const model = mainModel(res?.modelUsage, asked) ?? r.model;
      const failed = (e: Error) => (res?.usage || res?.total_cost_usd !== undefined ? billed(e, usageOf(res), model) : e);
      if (r.aborted) throw failed(perr("aborted", "The run was stopped."));
      if (r.limited) throw failed(perr("usage_limit", `Claude Code usage limit reached${r.limited.resetsAt ? ` until ${r.limited.resetsAt}` : ""}.`, r.limited.resetsAt));
      if (r.timedOut) throw failed(new Error(`The run took longer than ${cfg.timeoutMin} minutes and was stopped`));
      if (!res) throw classify(r.stderr) ?? new Error(`Claude Code exited (${r.code}) without a result: ${r.stderr.slice(0, 300)}`);
      const problem = resultProblem(res);
      if (problem) throw failed(classify(problem, res.api_error_status) ?? new Error(`Claude Code: ${problem.slice(0, 300)}`));
      return { text: String(res.result ?? ""), sessionId: res.session_id ?? r.sessionId, model, usage: usageOf(res) };
    }

    async function runOnce(req: ProviderRunRequest, e: NodeJS.ProcessEnv, resume: boolean): Promise<RunOutcome> {
      const [file, ...pre] = await command();
      const { args, files } = agentCall(req, resume, { model: req.model ?? cfg.model, maxTurns: cfg.maxTurns, home: homeOf(ctx.dataDir), account: cfg.configDir });

      const st: RunOutcome = { code: -1, stderr: "", result: null, limited: null, aborted: false, timedOut: false, missingSession: false };
      let mcpText = "";

      // Usage so far, by API message (Claude Code repeats a message's usage on each of its parts).
      const turns = new Map<string, any>();
      function onLine(ev: any, kill: () => void) {
        for (const x of eventsOf(ev)) req.onEvent(x);
        if (ev.type === "assistant" && ev.message?.usage) {
          turns.set(String(ev.message.id ?? turns.size), ev.message.usage);
          const sum = (k: string) => [...turns.values()].reduce((n, u) => n + (Number(u?.[k]) || 0), 0);
          req.onEvent({ type: "usage", usage: { inputTokens: sum("input_tokens"), outputTokens: sum("output_tokens"), cacheReadTokens: sum("cache_read_input_tokens"), cacheWriteTokens: sum("cache_creation_input_tokens"), costSource } });
        }
        if (ev.type === "system" && ev.subtype === "init") {
          st.sessionId = ev.session_id;
          st.model = ev.model;
          const bad = (ev.mcp_servers ?? []).filter((s: { name: string; status: string }) => req.mcpServers[s.name] && s.status !== "connected");
          if (bad.length) {
            mcpText += `MCP servers didn't connect: ${bad.map((s: any) => `${s.name} (${s.status})`).join(", ")}\n`;
            st.mcpFailed = true;
            kill();
          }
        }
        if (ev.type === "rate_limit_event") {
          const info = ev.rate_limit_info;
          try {
            const w = limitOf(info);
            if (w) req.onEvent({ type: "limits", limits: [w] });
          } catch {
            // a bad field must never break a run
          }
          if (info?.status && info.status !== "allowed" && info.status !== "allowed_warning")
            st.limited = { resetsAt: info.resetsAt ? new Date(info.resetsAt * 1000).toISOString() : undefined };
        }
        if (ev.type === "result") {
          st.result = ev;
          if (ev.is_error && (ev.api_error_status === 429 || USAGE_LIMIT_TEXT.test(String(ev.result ?? "")))) st.limited ??= {};
          else if (!ev.is_error) st.limited = null;
        }
      }

      const o = await runAgent({ file: file!, args: [...pre, ...args], req, env: e, timeoutMs: cfg.timeoutMin * 60_000, files, onLine, log: ctx.log });
      st.code = o.code;
      st.stderr = o.stderr + mcpText;
      st.aborted = o.aborted;
      st.timedOut = o.timedOut;
      if (o.code === 127 && !st.result) st.stderr = notFound().message;
      // Older Claude Code only says so on stderr; newer also ends with an error result naming it.
      const said = [st.stderr, ...(Array.isArray(st.result?.errors) ? st.result.errors : [])].join("\n");
      if (resume && (!st.result || st.result.is_error) && /no conversation found|session .* not found/i.test(said)) st.missingSession = true;
      if (st.mcpFailed) st.result = { is_error: true, result: st.stderr.trim() };
      return st;
    }
  },
});

interface RunOutcome {
  code: number;
  stderr: string;
  result: any;
  limited: { resetsAt?: string } | null;
  aborted: boolean;
  timedOut: boolean;
  missingSession: boolean;
  mcpFailed?: boolean;
  sessionId?: string;
  model?: string;
}

/** Steps for live views: the agent's words and one line per tool call. */
export function eventsOf(ev: any): RunEvent[] {
  const out: RunEvent[] = [];
  if (ev.type === "assistant") {
    for (const c of ev.message?.content ?? []) {
      if (c.type === "text" && c.text?.trim()) out.push({ type: "text", text: c.text });
      if (c.type === "tool_use") out.push({ type: "tool", text: `${c.name} ${oneLine(c.input)}` });
    }
  } else if (ev.type === "user") {
    for (const c of ev.message?.content ?? []) if (c.type === "tool_result" && c.is_error) out.push({ type: "tool_result", text: `error: ${oneLine(c.content)}` });
  } else if (ev.type === "result") out.push({ type: "result", text: String(ev.result ?? "").slice(0, 2000) });
  return out;
}

function oneLine(v: unknown) {
  const s = typeof v === "string" ? v : JSON.stringify(v ?? "");
  const t = s.replace(/\s+/g, " ").trim();
  return t.length > 160 ? t.slice(0, 157) + "..." : t;
}
