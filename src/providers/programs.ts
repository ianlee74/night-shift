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
 * The Claude desktop app's own copies of Claude Code, newest version first:
 * `%LOCALAPPDATA%\Claude-Data\<app>\claude-code\<version>\<build>\claude.exe`. The app replaces the
 * version folder when it updates, so the path is looked up every time and never stored. A version
 * folder without the program (an unfinished update) is passed over.
 */
function desktopClaudes(env: NodeJS.ProcessEnv): string[] {
  if (!env.LOCALAPPDATA) return [];
  const list = (dir: string) => {
    try {
      return fs.readdirSync(dir);
    } catch {
      return [];
    }
  };
  const root = path.join(env.LOCALAPPDATA, "Claude-Data");
  const found: { file: string; version: string; modified: number }[] = [];
  for (const app of list(root))
    for (const v of list(path.join(root, app, "claude-code"))) {
      if (!/^\d+\.\d+\.\d+/.test(v)) continue;
      for (const build of list(path.join(root, app, "claude-code", v))) {
        const file = path.join(root, app, "claude-code", v, build, "claude.exe");
        try {
          found.push({ file, version: v, modified: fs.statSync(file).mtimeMs });
        } catch {}
      }
    }
  return found.sort((a, b) => b.version.localeCompare(a.version, "en", { numeric: true }) || b.modified - a.modified).map((x) => x.file);
}

/**
 * Every Claude Code on this computer: each `claude.exe` on the PATH, then where Claude Code's own
 * installer puts it (%USERPROFILE%\.local\bin), then the real executable behind an npm `claude.cmd`
 * shim (a shim can't be spawned without a shell), then the Claude desktop app's copies.
 */
function claudeCandidates(env: NodeJS.ProcessEnv): string[] {
  if (process.platform !== "win32") return ["claude"];
  const dirs = dirsOf(env);
  const files = dirs.map((d) => path.join(d, "claude.exe"));
  const home = env.USERPROFILE ?? env.HOME;
  if (home) files.push(path.join(home, ".local", "bin", "claude.exe"));
  const pkg = process.arch === "arm64" ? "claude-code-win32-arm64" : "claude-code-win32-x64";
  for (const d of dirs) {
    if (!fs.existsSync(path.join(d, "claude.cmd"))) continue;
    const root = path.join(d, "node_modules", "@anthropic-ai");
    files.push(path.join(root, "claude-code", "bin", "claude.exe"), path.join(root, "claude-code", "node_modules", "@anthropic-ai", pkg, "claude.exe"), path.join(root, pkg, "claude.exe"));
  }
  const unique = new Map<string, string>();
  for (const f of [...files.filter((f) => fs.existsSync(f)), ...desktopClaudes(env)]) if (!unique.has(f.toLowerCase())) unique.set(f.toLowerCase(), f);
  return [...unique.values()];
}

/**
 * The Claude Code to use and its version: the given command, else the newest copy that runs, with
 * discovery order breaking ties. When none runs, the first one found, else the bare name.
 */
export async function detectClaude(command?: string[], env: NodeJS.ProcessEnv = resolveEnv()): Promise<ProgramFile> {
  if (command?.length) return { file: command[0]!, version: await version(command[0]!, command.slice(1), env) };
  const files = claudeCandidates(env);
  const rows = await Promise.all(files.map(async (file) => ({ file, version: await probe(file, (f) => version(f, [], env)).catch(() => null) })));
  if (files.length === 1) return rows[0]!;
  return newestProgram(rows) ?? { file: files[0] ?? (process.platform === "win32" ? "claude.exe" : "claude"), version: null };
}

export async function findClaude(env: NodeJS.ProcessEnv = resolveEnv()): Promise<string[]> {
  return [(await detectClaude(undefined, env)).file];
}

/** Preserve PATH order for equal versions and as a last resort for unrecognized builds. */
function codexCandidates(env: NodeJS.ProcessEnv): string[] {
  const dirs = dirsOf(env).filter(d => path.isAbsolute(d));
  const files = dirs.map(d => path.join(d, process.platform === "win32" ? "codex.exe" : "codex")).filter(f => fs.existsSync(f));
  if (process.platform !== "win32") return files;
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
      if (fs.existsSync(exe)) files.push(exe);
  }
  const app = env.LOCALAPPDATA ? path.join(env.LOCALAPPDATA, "OpenAI", "Codex", "bin") : null;
  if (app) {
    let builds: string[] = [];
    try {
      builds = fs.readdirSync(app);
    } catch {}
    const found = builds
      .map((b) => path.join(app, b, "codex.exe"))
      .flatMap(file => {
        try {
          return [{ file, modified: fs.statSync(file).mtimeMs }];
        } catch {
          return [];
        }
      })
      .sort((a, b) => b.modified - a.modified)
      .map(build => build.file);
    files.push(...found);
  }
  if (env.CODEX_ELECTRON_RESOURCES_PATH) files.push(path.join(env.CODEX_ELECTRON_RESOURCES_PATH, "codex.exe"));
  return files;
}

// The Store app bundles its own CLI, independent of the older LocalAppData copies.
async function packagedCodex(): Promise<string[]> {
  const key = String.raw`HKCU\Software\Classes\Local Settings\Software\Microsoft\Windows\CurrentVersion\AppModel\Repository\Packages`;
  const names = (await regQuery(key, [])).split(/\r?\n/).map(line => line.split("\\").pop()!)
    .filter(name => /^OpenAI\.Codex_[\d.]+_\w+__2p2nqsd0c76g0$/i.test(name));
  const roots = await Promise.all(names.map(name => regQuery(key + "\\" + name, ["/v", "PackageRootFolder"])));
  return roots.flatMap(out => {
    const root = /^\s*PackageRootFolder\s+REG_SZ\s+(.+)$/im.exec(out)?.[1]?.trim();
    return root ? [path.join(root, "app", "resources", "codex.exe")] : [];
  });
}

/** A program found on this computer; `version` is null when it doesn't run. */
export interface ProgramFile {
  file: string;
  version: string | null;
}

const probes = new Map<string, { stamp: string; result: Promise<string | null> }>();

/** What `check` says of a file, remembered until the file changes; a failed check is tried again. */
async function probe(file: string, check: (file: string) => Promise<string | null>): Promise<string | null> {
  // A bare name (not on Windows) is looked up on the PATH by the check itself, so it can't be remembered.
  if (!path.isAbsolute(file)) return check(file);
  const stat = fs.statSync(file, { throwIfNoEntry: false });
  if (!stat?.isFile()) return null;
  const stamp = stat.mtimeMs + ":" + stat.size;
  const cached = probes.get(file);
  if (cached?.stamp === stamp) return cached.result;
  const result = check(file);
  probes.set(file, { stamp, result });
  if (!(await result) && probes.get(file)?.result === result) probes.delete(file);
  return result;
}

async function codexVersion(file: string, env: NodeJS.ProcessEnv): Promise<string | null> {
  const v = await version(file, [], env);
  if (!v) return null;
  return new Promise<string | null>(resolve => {
    execFile(file, ["debug", "models", "--help"], { timeout: 5000, windowsHide: true, env }, err => resolve(err ? null : v));
  });
}

/** The row with the highest version; the first of equals. Rows that don't run are left out. */
export function newestProgram(rows: { file: string; version: string | null }[]) {
  const parts = (v: string) => /\b(\d+\.\d+\.\d+)(?:-([\w.-]+))?/.exec(v);
  const compare = (a: string, b: string) => a.localeCompare(b, "en", { numeric: true });
  return rows.filter(r => r.version).sort((a, b) => {
    const x = parts(a.version!), y = parts(b.version!);
    if (!x || !y) return Number(!!y) - Number(!!x);
    return compare(y[1]!, x[1]!) || Number(!!x[2]) - Number(!!y[2]) || compare(y[2] ?? "", x[2] ?? "");
  })[0];
}

export async function detectCodex(command?: string[], env = resolveEnv()): Promise<ProgramFile> {
  if (command?.length) return { file: command[0]!, version: await version(command[0]!, command.slice(1), env) };
  const files = codexCandidates(env);
  if (process.platform === "win32" && env.SystemRoot) files.push(...(await packagedCodex()));
  const unique = new Map(files.map(f => [process.platform === "win32" ? f.toLowerCase() : f, f]));
  const rows = await Promise.all([...unique.values()].map(async file => ({ file, version: await probe(file, f => codexVersion(f, env)).catch(() => null) })));
  return newestProgram(rows) ?? { file: files[0] ?? (process.platform === "win32" ? "codex.exe" : "codex"), version: null };
}

export async function findCodex(env = resolveEnv()): Promise<string[]> {
  return [(await detectCodex(undefined, env)).file];
}

function regQuery(key: string, args = ["/v", "Path"]): Promise<string> {
  return new Promise((resolve) => {
    execFile("reg.exe", ["query", key, ...args], { timeout: 5000, windowsHide: true, encoding: "utf8" }, (err, stdout) => resolve(err ? "" : String(stdout)));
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
    const { file, version: v } = await (p.id === "codex" ? detectCodex : detectClaude)(undefined, env);
    const base = { id: p.id, title: p.title, installUrl: p.installUrl, installSteps: p.installSteps };
    rows.push(v === null ? { ...base, found: false } : { ...base, found: true, path: file, version: v.replace(/\s*\(Claude Code\)\s*$/i, "") });
  }
  return rows;
}
