import { fork, spawn } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { outbound, plainHost } from "./outbound.js";
import { cant, markCallError, marksOf } from "./step-errors.js";
import RUNNER from "../sandbox/fn-runner.mjs?raw";

/**
 * Folder-module functions and code Decide scripts run here, in a process of their own, never inside
 * the app.
 *
 * - **Files:** Node's permission model. The function can read its module's folder and write its
 *   step's workspace folder; anything more it must declare (`read`/`write` in its package.json's
 *   `nightShift.permissions`), and you approve that when you trust the module. Night Shift's own
 *   data folder can never be granted.
 * - **No child processes, workers or native addons** (the permission model refuses them).
 * - **Everything else a program can reach** (the network, SQLite files, signals to other programs)
 *   isn't covered by that model, so the runner disables every built-in module outside a short list
 *   before the code loads, and gives it a `fetch` that the app performs, only to the hosts the module
 *   declared (`network`). This is a strong guard for ordinary code, not a proof against code written
 *   to escape it: a module you trust is still code you trust.
 * - **Memory and sizes** are capped, so it can't take the PC's memory or the app's.
 * - Everything else (AI, connectors, state, logging) goes through the app, under the step's grants.
 */

export interface Permissions {
  /** Hosts `fetch` may reach: "api.example.com", "*.example.com", or "*" for any. */
  network: string[];
  /** Folders (or files) it may read, besides its own folder. Absolute paths. */
  read: string[];
  /** Folders it may write (and read), besides its step's workspace. Absolute paths. */
  write: string[];
}

export const NO_PERMISSIONS: Permissions = { network: [], read: [], write: [] };

/** A module's declared permissions, from its package.json (`nightShift.permissions`). Never runs its code. */
export function readPermissions(dir: string): Permissions {
  const pkg = path.join(dir, "package.json");
  if (!fs.existsSync(pkg)) return NO_PERMISSIONS;
  let raw: unknown;
  try {
    raw = (JSON.parse(fs.readFileSync(pkg, "utf8")) as { nightShift?: { permissions?: unknown } }).nightShift?.permissions;
  } catch (e) {
    throw new Error(`package.json isn't valid JSON: ${(e as Error).message}`);
  }
  if (raw == null) return NO_PERMISSIONS;
  const p = raw as Record<string, unknown>;
  const list = (k: string) => {
    const v = p[k];
    if (v == null) return [];
    if (!Array.isArray(v) || !v.every((x) => typeof x === "string" && x.trim())) throw new Error(`nightShift.permissions.${k} must be a list of strings`);
    return v.map((x: string) => x.trim());
  };
  const network = list("network").map((h) => h.toLowerCase());
  for (const h of network) if (h !== "*" && !/^(\*\.)?[a-z0-9-]+(\.[a-z0-9-]+)*(:\d+)?$/.test(h)) throw new Error(`"${h}" isn't a host name (e.g. api.example.com or *.example.com)`);
  const paths = (k: string) =>
    list(k).map((x) => {
      const full = x.startsWith("~") ? path.join(os.homedir(), x.slice(1)) : x;
      if (!path.isAbsolute(full)) throw new Error(`"${x}" in nightShift.permissions.${k} must be an absolute path`);
      // Node reads * in these as "anything", so the folder shown for approval wouldn't be the one granted.
      if (full.includes("*")) throw new Error(`"${x}" in nightShift.permissions.${k} can't have a * in it: name the folder`);
      return path.resolve(full);
    });
  return { network, read: paths("read"), write: paths("write") };
}

const inside = (child: string, parent: string) => {
  const rel = path.relative(parent, child);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
};

/** A path with its links followed, as far as it exists. */
function real(p: string): string {
  const full = path.resolve(p);
  for (let at = full; ; at = path.dirname(at)) {
    try {
      return path.join(fs.realpathSync.native(at), path.relative(at, full));
    } catch {
      if (path.dirname(at) === at) return full;
    }
  }
}

/** Refuses grants that would reach Night Shift's own data (database, secrets, transcripts). */
export function checkGrants(p: Permissions, home: string) {
  // Both as written and as they really are: a junction or a short (8.3) name can lead to the same folder.
  const homes = [path.resolve(home), real(home)];
  const h = homes[0]!;
  for (const x of [...p.read, ...p.write]) if (x.includes("*") || homes.some((y) => [x, real(x)].some((z) => inside(z, y) || inside(y, z)))) throw new Error(`The module asks for ${x}, which holds Night Shift's own data (${h}); that can't be granted`);
}

export function hostAllowed(p: Permissions, url: string): boolean {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") return false;
  const host = u.hostname.toLowerCase();
  const withPort = `${host}:${u.port || (u.protocol === "https:" ? "443" : "80")}`;
  return p.network.some((h) => h === "*" || h === host || h === withPort || (h.startsWith("*.") && (host.endsWith(h.slice(1)) || host === h.slice(2))));
}

/**
 * Whether the module's package.json names this host in full. An address on this PC or its network is
 * only reached that way: `*` is approved for the internet, not for the router or a database next to
 * it, while a host named in full is the owner's choice, wherever it is.
 */
function named(p: Permissions, u: URL): boolean {
  const host = plainHost(u.hostname);
  return p.network.some((h) => h !== "*" && !h.startsWith("*.") && plainHost(h.replace(/:\d+$/, "")) === host);
}

let runnerFile: string | null = null;
/** The runner, copied to a temp folder (it can't run from inside the app's archive). */
function runner(): string {
  if (runnerFile && fs.existsSync(runnerFile)) return runnerFile;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ns-sandbox-"));
  runnerFile = path.join(dir, "fn-runner.mjs");
  fs.writeFileSync(runnerFile, RUNNER);
  return runnerFile;
}

/** Zod's ESM entry, which the runner imports, and the folder that must be readable for it. */
function zod(): { url: string; dir: string } {
  const req = createRequire(import.meta.url);
  const pkg = req.resolve("zod/package.json");
  const dir = path.dirname(pkg);
  const main = (JSON.parse(fs.readFileSync(pkg, "utf8")) as { exports?: Record<string, { import?: string | { default?: string } }> }).exports?.["."]?.import;
  const rel = typeof main === "string" ? main : (main?.default ?? "./index.js");
  return { url: pathToFileURL(path.join(dir, rel)).href, dir };
}

/** The most memory a sandboxed process may use for its data, in MB. */
const MEMORY_MB = 512;
/** The biggest web answer handed to a module, and the longest log line kept from it. */
const MAX_BODY = 25 * 1024 * 1024;
const MAX_LOG = 4_000;

const permissionArgs = (reads: string[], writes: string[]) => [`--max-old-space-size=${MEMORY_MB}`, "--permission", ...reads.map((r) => `--allow-fs-read=${r}`), ...writes.map((w) => `--allow-fs-write=${w}`)];
const sandboxEnv = () => ({ ELECTRON_RUN_AS_NODE: "1", SystemRoot: process.env.SystemRoot ?? "" });

/** The file a code Decide step's script setting names: on this PC, in Night Shift's folder unless it is a full path. */
export function scriptFile(home: string, script: string): string {
  // A share is someone else's computer: its file can change at any time, and even looking for it offers them the Windows sign-in.
  if (/^[\\/]{2}/.test(script.trim())) throw cant(`The script ${script} is on a network share. Copy it to ${path.join(home, "scripts")} and name it there`);
  const file = path.resolve(home, script);
  if (/^[\\/]{2}/.test(file)) throw cant(`The script ${file} is on a network share. Copy it to a folder on this computer`);
  if (!fs.existsSync(file)) throw cant(`The script ${file} doesn't exist`);
  return file;
}

/** Runs a script with nothing but its input and its own file, and returns what it printed. */
export function runSandboxedScript(o: { file: string; input: string; timeoutMs: number; signal?: AbortSignal; execPath?: string }): Promise<string> {
  const run = runner();
  return new Promise((resolve, reject) => {
    const child = spawn(o.execPath ?? process.execPath, [...permissionArgs([run, o.file], []), run, o.file], { env: sandboxEnv(), stdio: ["pipe", "pipe", "pipe"], windowsHide: true, ...(o.signal ? { signal: o.signal } : {}) });
    let out = "";
    let err = "";
    const fail = (e: Error) => (clearTimeout(t), child.kill(), reject(e));
    const t = setTimeout(() => fail(new Error(`The script took longer than ${o.timeoutMs / 1000}s`)), o.timeoutMs);
    child.stdout.on("data", (d) => {
      out += d;
      if (out.length > MAX_BODY) fail(new Error("The script printed more than 25 MB"));
    });
    child.stderr.on("data", (d) => (err = (err + d).slice(-4000)));
    child.on("error", fail);
    child.on("close", (code) => (clearTimeout(t), code === 0 ? resolve(out) : reject(new Error(`The script failed (exit ${code}): ${err.trim().slice(0, 500)}`))));
    // A script that ends without reading its input: its exit code says what went wrong.
    child.stdin.on("error", () => {});
    child.stdin.end(o.input);
  });
}

export interface SandboxJob {
  mode: "probe" | "run" | "undo";
  /** The module's folder and entry file. */
  dir: string;
  entry: string;
  permissions: Permissions;
  /** Night Shift's data folder, which is never readable. */
  home: string;
  name?: string;
  /** What the function's ctx starts with (run and undo). */
  ctx?: {
    item: unknown;
    config: unknown;
    answers: unknown;
    state: Record<string, unknown>;
    connectors: { id: string; name: string; type: string; access: string }[];
    workspace: string;
  };
  timeoutMs?: number;
  signal?: AbortSignal;
  /** The program to run it with (default: this one; Electron runs as Node). For tests. */
  execPath?: string;
  /** Answers the runner's requests (AI, connectors, fetch...). */
  handle?: (op: string, args: any) => Promise<unknown>;
  /** Notes it sends without waiting (log, state.set, created). */
  note?: (op: string, args: any) => void;
}

/** Runs one job in a fresh sandboxed process and returns what the runner answered. */
export function runSandboxed(job: SandboxJob): Promise<unknown> {
  checkGrants(job.permissions, job.home);
  const file = runner();
  const z = zod();
  const reads = [file, z.dir, job.dir, ...job.permissions.read, ...job.permissions.write, ...(job.ctx ? [job.ctx.workspace] : [])];
  const writes = [...job.permissions.write, ...(job.ctx ? [job.ctx.workspace] : [])];
  const execArgv = permissionArgs(reads, writes);
  return new Promise((resolve, reject) => {
    const child = fork(file, [], {
      execArgv,
      ...(job.execPath ? { execPath: job.execPath } : {}),
      env: sandboxEnv(),
      stdio: ["ignore", "pipe", "pipe", "ipc"],
      windowsHide: true,
    });
    let err = "";
    let failed: Error | undefined;
    let settled = false;
    const finish = (f: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      job.signal?.removeEventListener("abort", onAbort);
      if (child.exitCode === null) child.kill();
      f();
    };
    const timeoutMs = job.timeoutMs ?? 10 * 60_000;
    const timer = setTimeout(() => finish(() => reject(new Error(`The function took longer than ${Math.round(timeoutMs / 1000)}s`))), timeoutMs);
    const onAbort = () => finish(() => reject(new Error("Stopped")));
    job.signal?.addEventListener("abort", onAbort);
    child.stdout?.on("data", (d) => job.note?.("log", { message: String(d).trim().slice(0, MAX_LOG) }));
    child.stderr?.on("data", (d) => (err = (err + d).slice(-2000)));
    child.on("error", (e) => finish(() => reject(e)));
    const ended = (code: number | null) => finish(() => reject(new Error(`The function's process ended (exit ${code})${err.trim() ? `: ${err.trim().slice(-500)}` : ""}`)));
    // The runner sends its answer and then exits, and "exit" can come before that last message has
    // been read (more often on a busy machine). Messages are all delivered before "disconnect", so
    // wait for it: only an exit with no answer is a failure.
    child.on("exit", (code) => (child.connected ? child.once("disconnect", () => ended(code)) : ended(code)));
    child.on("message", (m: any) => {
      if (m?.type === "done") return finish(() => resolve(m.result));
      // A call's error comes back as text: what it says about trying again is put back on it.
      if (m?.type === "fail") return finish(() => reject(Object.assign(new Error(m.message), failed && String(m.message).includes(failed.message) ? marksOf(failed) : {})));
      if (m?.type === "tell") return job.note?.(m.op, m.op === "log" ? { message: String(m.args?.message ?? "").slice(0, MAX_LOG) } : m.args);
      if (m?.type === "call") {
        const answer = (value?: unknown, error?: string) => {
          if (!settled && child.connected) child.send({ type: "reply", id: m.id, ...(error !== undefined ? { error } : { value }) });
        };
        const work = m.op === "fetch" ? proxyFetch(job.permissions, m.args, job.signal) : job.handle ? job.handle(m.op, m.args) : Promise.reject(new Error(`"${m.op}" isn't available here`));
        work.then(
          (v) => answer(v),
          (e) => {
            failed = e as Error;
            answer(undefined, (e as Error).message);
          },
        );
      }
    });
    child.send({ type: "start", mode: job.mode, entry: job.entry, name: job.name, zod: z.url, ctx: job.ctx });
  });
}

/** The longest one web request of a module may take. */
const CALL_LIMIT_MS = 5 * 60_000;

/**
 * The runner's fetch, done by the app: only to declared hosts, and nothing but the response comes
 * back. `outbound` connects to the address it checked, so a name that answers differently the second
 * time gains nothing, and checks every redirect the same way.
 */
async function proxyFetch(p: Permissions, a: { url: string; method: string; headers: Record<string, string>; body: string | null }, signal?: AbortSignal) {
  const reads = ["GET", "HEAD"].includes(a.method.toUpperCase());
  let closed: string | null = null;
  try {
    const r = await outbound(a.url, {
      method: a.method,
      headers: a.headers,
      body: a.body == null ? null : Buffer.from(a.body, "base64"),
      maxBytes: MAX_BODY,
      // A read ends when the step is stopped; a write is let finish, so it's known whether it happened. Neither waits for ever.
      signal: AbortSignal.any([AbortSignal.timeout(CALL_LIMIT_MS), ...(signal && reads ? [signal] : [])]),
      check: (u) => {
        if (!hostAllowed(p, u.href)) throw cant(`This module may not reach ${u.host}; its package.json can ask for it in nightShift.permissions.network`);
      },
      allowPrivate: (u) => {
        closed = named(p, u) ? null : u.host;
        return !closed;
      },
    });
    const buf = Buffer.from(await r.arrayBuffer());
    return { status: r.status, statusText: r.statusText, headers: Object.fromEntries(r.headers.entries()), body: buf.length ? buf.toString("base64") : null };
  } catch (e) {
    if (closed && /private network/.test((e as Error)?.message ?? "")) throw cant(`${closed} is on this computer or its network, which "*" doesn't cover; the module's package.json can name it in nightShift.permissions.network`);
    throw markCallError(e, { write: !reads });
  }
}
