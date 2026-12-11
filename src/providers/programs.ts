import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

/**
 * The AI programs Night Shift can use but never installs: Claude Code and Codex. This file finds
 * them (the one resolver the providers, the first-run check and `ns programs` share) and says how
 * to install them. It imports only Node built-ins, so the CLI bundle stays light.
 */

export interface ProgramInfo {
  id: "claude-code" | "codex";
  title: string;
  installUrl: string;
  installSteps: string[];
}

export const PROGRAMS: ProgramInfo[] = [
  {
    id: "claude-code",
    title: "Claude Code",
    installUrl: "https://code.claude.com/docs/en/setup",
    installSteps: ["In PowerShell, run: irm https://claude.ai/install.ps1 | iex", "Then open a new terminal and run `claude` once to sign in."],
  },
  {
    id: "codex",
    title: "Codex",
    installUrl: "https://developers.openai.com/codex",
    installSteps: ["Install the Codex app, or run `npm install -g @openai/codex`.", "Then run `codex login`."],
  },
];

export const programInfo = (id: ProgramInfo["id"]): ProgramInfo => PROGRAMS.find((p) => p.id === id)!;

/** The install steps and link as one sentence, for error messages. */
export function installText(id: ProgramInfo["id"]): string {
  const p = programInfo(id);
  return `${p.installSteps.join(" ")} (${p.installUrl})`;
}

const pathOf = (env: NodeJS.ProcessEnv) => env.PATH ?? env.Path ?? "";
const dirsOf = (env: NodeJS.ProcessEnv) => pathOf(env).split(path.delimiter).filter(Boolean);

/**
 * The claude program: `claude.exe` on the PATH, then where Claude Code's own installer puts it
 * (%USERPROFILE%\.local\bin), then the real executable behind an npm `claude.cmd` shim (a shim
 * can't be spawned without a shell). Elsewhere `claude`. Falls back to the bare name.
 */
export function findClaude(env: NodeJS.ProcessEnv = process.env): string[] {
  if (process.platform !== "win32") return ["claude"];
  const dirs = dirsOf(env);
  for (const d of dirs) if (fs.existsSync(path.join(d, "claude.exe"))) return [path.join(d, "claude.exe")];
  const home = env.USERPROFILE ?? env.HOME;
  if (home) {
    const native = path.join(home, ".local", "bin", "claude.exe");
    if (fs.existsSync(native)) return [native];
  }
  const pkg = process.arch === "arm64" ? "claude-code-win32-arm64" : "claude-code-win32-x64";
  for (const d of dirs) {
    if (!fs.existsSync(path.join(d, "claude.cmd"))) continue;
    const root = path.join(d, "node_modules", "@anthropic-ai");
    for (const exe of [path.join(root, "claude-code", "bin", "claude.exe"), path.join(root, "claude-code", "node_modules", "@anthropic-ai", pkg, "claude.exe"), path.join(root, pkg, "claude.exe")])
      if (fs.existsSync(exe)) return [exe];
  }
  return ["claude.exe"];
}

/**
 * The codex program: `codex` on the PATH. On Windows npm installs a `codex.cmd` shim, which can't
 * be spawned without a shell, so the real `codex.exe` is found next to it (in @openai/codex's
 * platform package); failing that, the copy the Codex desktop app keeps in
 * %LOCALAPPDATA%\OpenAI\Codex\bin\<build>\ (the newest, as the app keeps more than one).
 */
export function findCodex(env: NodeJS.ProcessEnv = process.env): string[] {
  if (process.platform !== "win32") return ["codex"];
  const dirs = dirsOf(env);
  for (const d of dirs) if (fs.existsSync(path.join(d, "codex.exe"))) return [path.join(d, "codex.exe")];
  const triple = process.arch === "arm64" ? "aarch64-pc-windows-msvc" : "x86_64-pc-windows-msvc";
  const pkg = process.arch === "arm64" ? "codex-win32-arm64" : "codex-win32-x64";
  for (const d of dirs) {
    if (!fs.existsSync(path.join(d, "codex.cmd"))) continue;
    const root = path.join(d, "node_modules", "@openai");
    for (const exe of [
      path.join(root, pkg, "vendor", triple, "bin", "codex.exe"),
      path.join(root, "codex", "node_modules", "@openai", pkg, "vendor", triple, "bin", "codex.exe"),
      path.join(root, "codex", "vendor", triple, "bin", "codex.exe"),
    ])
      if (fs.existsSync(exe)) return [exe];
  }
  const app = env.LOCALAPPDATA ? path.join(env.LOCALAPPDATA, "OpenAI", "Codex", "bin") : null;
  if (app) {
    let builds: string[] = [];
    try {
      builds = fs.readdirSync(app);
    } catch {}
    const found = builds
      .map((b) => path.join(app, b, "codex.exe"))
      .filter((exe) => fs.existsSync(exe))
      .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
    if (found[0]) return [found[0]];
  }
  return ["codex.exe"];
}

function regQuery(key: string): Promise<string> {
  return new Promise((resolve) => {
    execFile("reg.exe", ["query", key, "/v", "Path"], { timeout: 5000, windowsHide: true, encoding: "utf8" }, (err, stdout) => resolve(err ? "" : String(stdout)));
  });
}

/** The Path value from `reg query` output (REG_SZ or REG_EXPAND_SZ), with %VAR% expanded. */
export function parseRegPath(out: string, env: NodeJS.ProcessEnv = process.env): string {
  const m = /^\s*Path\s+REG_(?:EXPAND_)?SZ\s+(.*)$/im.exec(out);
  if (!m) return "";
  return m[1]!.trim().replace(/%([^%]+)%/g, (all, name: string) => {
    const k = Object.keys(env).find((x) => x.toLowerCase() === name.toLowerCase());
    return k && env[k] !== undefined ? env[k]! : all;
  });
}

let cachedPath: string | undefined;

/**
 * The user's current PATH on Windows: the process's own plus the machine and user values from the
 * registry, so a program installed after the app started is found. Elsewhere (or if the registry
 * can't be read) the process PATH.
 */
export async function userPath(): Promise<string> {
  const own = pathOf(process.env);
  if (process.platform !== "win32") return own;
  const [user, machine] = await Promise.all([regQuery("HKCU\\Environment"), regQuery("HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment")]);
  const seen = new Set<string>();
  const parts: string[] = [];
  for (const d of [...own.split(path.delimiter), ...parseRegPath(user).split(path.delimiter), ...parseRegPath(machine).split(path.delimiter)]) {
    const k = d.toLowerCase();
    if (d && !seen.has(k)) {
      seen.add(k);
      parts.push(d);
    }
  }
  cachedPath = parts.join(path.delimiter);
  return cachedPath;
}

/** The environment the resolvers use: the process's, with the PATH last refreshed by a check. */
export function resolveEnv(): NodeJS.ProcessEnv {
  return cachedPath ? { ...process.env, PATH: cachedPath } : process.env;
}

export interface ProgramStatus {
  id: ProgramInfo["id"];
  title: string;
  found: boolean;
  path?: string;
  version?: string;
  installUrl: string;
  installSteps: string[];
}

function version(file: string, pre: string[], env: NodeJS.ProcessEnv): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(file, [...pre, "--version"], { timeout: 10_000, windowsHide: true, encoding: "utf8", env }, (err, stdout) => resolve(err ? null : String(stdout).trim().split(/\r?\n/)[0] ?? ""));
  });
}

/** Whether each program runs (`--version` exits 0), with its path and version; never throws. */
export async function checkPrograms(o: { freshPath?: boolean; only?: ProgramInfo["id"][] } = {}): Promise<ProgramStatus[]> {
  if (o.freshPath) await userPath();
  const env = resolveEnv();
  const rows: ProgramStatus[] = [];
  for (const p of PROGRAMS) {
    if (o.only && !o.only.includes(p.id)) continue;
    const [file, ...pre] = p.id === "claude-code" ? findClaude(env) : findCodex(env);
    const v = await version(file!, pre, env);
    const base = { id: p.id, title: p.title, installUrl: p.installUrl, installSteps: p.installSteps };
    rows.push(v === null ? { ...base, found: false } : { ...base, found: true, path: file, version: v.replace(/\s*\(Claude Code\)\s*$/i, "") });
  }
  return rows;
}
