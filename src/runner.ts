import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Runner interface and Claude Code CLI adapter (SPEC §5). Each run is one `claude -p` child process
 * in the run's worktree, streaming JSON events into a transcript file.
 */

export type RunnerJob = "triage" | "implement" | "resolve" | "release-note";

export interface RunSpec {
  runId: string;
  job: RunnerJob;
  cwd: string;
  prompt: string;
  sessionId: string;
  /** Resume this session instead of starting one. */
  resume?: boolean;
  model?: string;
  maxTurns?: number;
  timeoutMin: number;
  transcriptPath: string;
  /** Extra plugins named in the project config, loaded from the user's installed plugins. */
  plugins: string[];
  name?: string;
  /** Extra environment for the run (session folder, project path variables). */
  env?: Record<string, string>;
  /** Folders outside cwd the run may use: its session folder and the shared checkouts. */
  addDirs?: string[];
}

export interface RunResult {
  exitCode: number;
  /** Final `result` event text, which carries the run report. */
  finalText: string | null;
  isError: boolean;
  turns: number;
  subtype: string | null;
  usageLimited: { resetsAt: Date | null } | null;
  pluginError: string | null;
  timedOut: boolean;
  stopped: boolean;
}

export interface RunHandle {
  runId: string;
  sessionId: string;
  pid: number | undefined;
  done: Promise<RunResult>;
  events: EventEmitter;
}

export interface Runner {
  start(spec: RunSpec): RunHandle;
  stop(runId: string): Promise<void>;
  isRunning(runId: string): boolean;
}

/** Commands no worker may run, whatever auto mode decides (SPEC §5.2). */
export const DENY = [
  "Bash(gh pr merge:*)",
  "Bash(git push --force:*)",
  "Bash(git push -f:*)",
  "Bash(git push --force-with-lease:*)",
  "Bash(git push origin --force:*)",
  "Bash(git push origin -f:*)",
  "Bash(git push origin +:*)",
  "Bash(git rebase:*)",
  "Bash(gh issue edit * --body:*)",
  "Bash(gh issue edit * -b:*)",
  "Bash(gh issue edit * --body-file:*)",
  "Bash(gh api * -X PATCH repos/*/issues/*)",
  "Bash(gh api * --method PATCH repos/*/issues/*)",
  "Bash(gh workflow run:*)",
  "Bash(gh secret:*)",
  "Bash(gh repo delete:*)",
  "Bash(git reset --hard:*)",
  "Bash(git branch -D:*)",
];

const READ_ONLY = ["Read", "Glob", "Grep", "LS", "Bash(git status:*)", "Bash(git log:*)", "Bash(git diff:*)", "Bash(git show:*)", "Bash(gh issue view:*)", "Bash(gh pr view:*)", "Bash(gh pr list:*)", "Bash(gh issue list:*)", "Bash(gh pr checks:*)", "Bash(gh pr diff:*)"];

export const ALLOW: Record<RunnerJob, string[]> = {
  triage: [
    ...READ_ONLY,
    "Bash(gh issue comment:*)",
    "Bash(gh issue edit:*)",
    "Bash(gh issue close:*)",
    "Bash(gh api:*)",
    "Bash(git fetch:*)",
    "Bash(git switch --detach:*)",
    "Write(ai-work/**)",
    "Edit(ai-work/**)",
    "Skill",
  ],
  implement: [
    ...READ_ONLY,
    "Edit",
    "Write",
    "Bash(git add:*)",
    "Bash(git commit:*)",
    "Bash(git push:*)",
    "Bash(git fetch:*)",
    "Bash(git merge:*)",
    "Bash(git switch:*)",
    "Bash(git checkout -b:*)",
    "Bash(gh pr create:*)",
    "Bash(gh pr edit:*)",
    "Bash(gh pr ready:*)",
    "Bash(gh issue comment:*)",
    "Bash(gh issue edit:*)",
    "Bash(gh api:*)",
    "Bash(npm test:*)",
    "Bash(npm run:*)",
    "Bash(dotnet test:*)",
    "Bash(dotnet build:*)",
    "Skill",
  ],
  resolve: [
    ...READ_ONLY,
    "Edit",
    "Write",
    "Bash(git add:*)",
    "Bash(git commit:*)",
    "Bash(git push:*)",
    "Bash(git fetch:*)",
    "Bash(git merge:*)",
    "Bash(gh pr comment:*)",
    "Bash(npm test:*)",
    "Bash(npm run:*)",
    "Bash(dotnet test:*)",
    "Bash(dotnet build:*)",
    "Skill",
  ],
  "release-note": ["Read", "Glob", "Grep", "Bash(gh pr view:*)", "Bash(gh pr list:*)", "Bash(git log:*)", "Skill"],
};

/** Bundled plugin folders shipped with the app (the repo's skills/ folder in development). */
export function bundledPluginDirs(): string[] {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const out: string[] = [];
  for (const up of ["../../..", "../../../.."]) {
    const root = path.resolve(here, up, "skills");
    for (const name of ["github-automation", "sdlc"]) {
      const dir = path.join(root, name);
      if (fs.existsSync(path.join(dir, ".claude-plugin", "plugin.json")) && !out.includes(dir)) out.push(dir);
    }
    if (out.length) break;
  }
  return out;
}

/**
 * Installed, enabled plugins with the same name as a bundled one (for example `sdlc@<marketplace>`
 * next to the bundled `sdlc`). Left on, a run would load both copies of the same skills, so the
 * run turns these off for itself only; the user's own sessions keep them.
 */
export function shadowedPlugins(installed: { id: string; enabled: boolean; scope?: string }[], pluginDirs: string[]): string[] {
  const bundled = new Set(pluginDirs.map((d) => path.basename(d).toLowerCase()));
  return installed
    .filter((p) => p.enabled && p.scope !== "session" && bundled.has(p.id.split("@")[0]!.toLowerCase()))
    .map((p) => p.id);
}

let installedCache: { at: number; list: { id: string; enabled: boolean; scope?: string }[] } | null = null;

/** `claude plugin list --json`, cached for 5 minutes. Empty when it can't be read. */
function installedPlugins(file: string): { id: string; enabled: boolean; scope?: string }[] {
  if (installedCache && Date.now() - installedCache.at < 5 * 60_000) return installedCache.list;
  let list: { id: string; enabled: boolean; scope?: string }[] = [];
  try {
    const out = execFileSync(file, ["plugin", "list", "--json"], { encoding: "utf8", timeout: 30_000, windowsHide: true });
    const parsed = JSON.parse(out) as unknown;
    if (Array.isArray(parsed)) list = parsed.filter((p): p is { id: string; enabled: boolean; scope?: string } => typeof p?.id === "string");
  } catch {}
  installedCache = { at: Date.now(), list };
  return list;
}

export function claudeArgs(spec: RunSpec, pluginDirs: string[], shadowed: string[] = []): string[] {
  const args = ["-p", "--output-format", "stream-json", "--verbose"];
  if (spec.resume) args.push("--resume", spec.sessionId);
  else args.push("--session-id", spec.sessionId);
  for (const d of pluginDirs) args.push("--plugin-dir", d);
  if (shadowed.length) args.push("--settings", JSON.stringify({ enabledPlugins: Object.fromEntries(shadowed.map((id) => [id, false])) }));
  args.push("--permission-mode", "auto", "--permission-prompts", "none");
  args.push("--allowedTools", ALLOW[spec.job].join(","));
  args.push("--disallowedTools", DENY.join(","));
  if (spec.maxTurns) args.push("--max-turns", String(spec.maxTurns));
  if (spec.model) args.push("--model", spec.model);
  if (spec.name) args.push("-n", spec.name);
  for (const d of spec.addDirs ?? []) args.push("--add-dir", d);
  return args;
}

interface StreamEvent {
  type: string;
  subtype?: string;
  plugins?: { name: string }[];
  plugin_errors?: unknown[];
  rate_limit_info?: { status?: string; resetsAt?: number };
  result?: string;
  is_error?: boolean;
  num_turns?: number;
  api_error_status?: number | null;
}

const USAGE_LIMIT_TEXT = /usage limit|rate limit|limit reached|out of extra usage/i;

/** Parses one stream-json line into the bits the runner tracks. Exported for tests. */
export function applyEvent(state: RunResult & { expectPlugins: string[] }, line: string): StreamEvent | null {
  let ev: StreamEvent;
  try {
    ev = JSON.parse(line) as StreamEvent;
  } catch {
    return null;
  }
  if (ev.type === "system" && ev.subtype === "init") {
    const loaded = new Set((ev.plugins ?? []).map((p) => p.name));
    const missing = state.expectPlugins.filter((p) => !loaded.has(p));
    if (missing.length) state.pluginError = `plugins did not load: ${missing.join(", ")}`;
  }
  if (ev.type === "rate_limit_event") {
    const info = ev.rate_limit_info;
    if (info?.status && info.status !== "allowed" && info.status !== "allowed_warning") {
      state.usageLimited = { resetsAt: info.resetsAt ? new Date(info.resetsAt * 1000) : null };
    }
  }
  if (ev.type === "result") {
    state.finalText = ev.result ?? null;
    state.isError = !!ev.is_error;
    state.turns = ev.num_turns ?? state.turns;
    state.subtype = ev.subtype ?? null;
    if (ev.is_error && (ev.api_error_status === 429 || USAGE_LIMIT_TEXT.test(ev.result ?? ""))) {
      state.usageLimited ??= { resetsAt: null };
    } else if (!ev.is_error) {
      state.usageLimited = null;
    }
  }
  return ev;
}

export class ClaudeRunner implements Runner {
  private procs = new Map<string, { child: ChildProcess; stopped: boolean }>();

  constructor(
    private readonly opts: { claudePath?: string; pluginDirs?: string[]; auth?: "subscription" | "api_key" | (() => "subscription" | "api_key") } = {},
  ) {}

  isRunning(runId: string) {
    return this.procs.has(runId);
  }

  start(spec: RunSpec): RunHandle {
    const pluginDirs = this.opts.pluginDirs ?? bundledPluginDirs();
    const expectPlugins = pluginDirs.map((d) => path.basename(d));
    const file = this.opts.claudePath ?? (process.platform === "win32" ? "claude.exe" : "claude");
    const args = claudeArgs(spec, pluginDirs, pluginDirs.length ? shadowedPlugins(installedPlugins(file), pluginDirs) : []);
    fs.mkdirSync(path.dirname(spec.transcriptPath), { recursive: true });
    const out = fs.createWriteStream(spec.transcriptPath, { flags: "a" });
    const events = new EventEmitter();
    const env = { ...process.env, ...(spec.env ?? {}) };
    // On subscription auth, never let an API key in the daemon's environment switch billing.
    const auth = typeof this.opts.auth === "function" ? this.opts.auth() : (this.opts.auth ?? "subscription");
    if (auth === "subscription") delete env.ANTHROPIC_API_KEY;
    const child = spawn(file, args, { cwd: spec.cwd, env, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    const entry = { child, stopped: false };
    this.procs.set(spec.runId, entry);
    const state: RunResult & { expectPlugins: string[] } = {
      exitCode: -1,
      finalText: null,
      isError: false,
      turns: 0,
      subtype: null,
      usageLimited: null,
      pluginError: null,
      timedOut: false,
      stopped: false,
      expectPlugins,
    };
    let buf = "";
    child.stdout!.setEncoding("utf8");
    child.stdout!.on("data", (chunk: string) => {
      out.write(chunk);
      buf += chunk;
      let i: number;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (!line) continue;
        const ev = applyEvent(state, line);
        if (ev) events.emit("event", ev);
        if (state.pluginError && !entry.stopped) {
          entry.stopped = true;
          child.kill();
        }
      }
    });
    let stderr = "";
    child.stderr!.setEncoding("utf8");
    child.stderr!.on("data", (c: string) => {
      if (stderr.length < 8000) stderr += c;
    });
    child.stdin!.end(spec.prompt);
    const timer = setTimeout(() => {
      state.timedOut = true;
      child.kill();
    }, spec.timeoutMin * 60_000);
    const done = new Promise<RunResult>((resolve) => {
      const finish = (code: number) => {
        clearTimeout(timer);
        if (buf.trim()) applyEvent(state, buf.trim());
        out.write(JSON.stringify({ type: "nightshift_exit", code, stderr: stderr.slice(0, 2000) }) + "\n");
        out.end();
        this.procs.delete(spec.runId);
        state.exitCode = code;
        state.stopped = entry.stopped && !state.pluginError;
        const { expectPlugins: _, ...result } = state;
        resolve(result);
      };
      child.on("error", () => finish(127));
      child.on("close", (code) => finish(code ?? 1));
    });
    return { runId: spec.runId, sessionId: spec.sessionId, pid: child.pid, done, events };
  }

  async stop(runId: string): Promise<void> {
    const p = this.procs.get(runId);
    if (!p) return;
    p.stopped = true;
    p.child.kill("SIGINT");
    setTimeout(() => {
      if (this.procs.has(runId)) p.child.kill("SIGTERM");
    }, 10_000).unref();
  }
}
