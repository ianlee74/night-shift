import { fork } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { markCallError, marksOf } from "./step-errors.js";
import RUNNER from "../sandbox/fn-runner.mjs?raw";

/**
 * Folder-module functions run here, in a process of their own, never inside the app.
 *
 * - **Files:** Node's permission model. The function can read its module's folder and write its
 *   step's workspace folder; anything more it must declare (`read`/`write` in its package.json's
 *   `nightShift.permissions`), and you approve that when you trust the module. Night Shift's own
 *   data folder can never be granted.
 * - **No child processes, workers or native addons** (the permission model refuses them).
 * - **Network:** the Node inside Electron can't block it, so the runner takes away every network
 *   API before the module loads and gives it a `fetch` that the app performs, only to the hosts
 *   the module declared (`network`). This is a strong guard for ordinary code, not a proof against
 *   code written to escape it: a module you trust is still code you trust.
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
      return path.resolve(full);
    });
  return { network, read: paths("read"), write: paths("write") };
}

const inside = (child: string, parent: string) => {
  const rel = path.relative(parent, child);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
};

/** Refuses grants that would reach Night Shift's own data (database, secrets, transcripts). */
export function checkGrants(p: Permissions, home: string) {
  const h = path.resolve(home);
  for (const x of [...p.read, ...p.write]) if (inside(x, h) || inside(h, x)) throw new Error(`The module asks for ${x}, which holds Night Shift's own data (${h}); that can't be granted`);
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
  const withPort = u.port ? `${host}:${u.port}` : host;
  return p.network.some((h) => h === "*" || h === host || h === withPort || (h.startsWith("*.") && (host.endsWith(h.slice(1)) || host === h.slice(2))));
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
  const execArgv = ["--permission", ...reads.map((r) => `--allow-fs-read=${r}`), ...writes.map((w) => `--allow-fs-write=${w}`)];
  return new Promise((resolve, reject) => {
    const child = fork(file, [], {
      execArgv,
      ...(job.execPath ? { execPath: job.execPath } : {}),
      env: { ELECTRON_RUN_AS_NODE: "1", SystemRoot: process.env.SystemRoot ?? "" },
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
    child.stdout?.on("data", (d) => job.note?.("log", { message: String(d).trim() }));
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
      if (m?.type === "tell") return job.note?.(m.op, m.args);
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

/** The runner's fetch, done by the app: only to declared hosts, and nothing but the response comes back. */
async function proxyFetch(p: Permissions, a: { url: string; method: string; headers: Record<string, string>; body: string | null }, signal?: AbortSignal) {
  let url = a.url;
  let method = a.method;
  let body: Blob | undefined = a.body == null ? undefined : new Blob([Buffer.from(a.body, "base64")]);
  let r: Response;
  for (let hops = 0; ; hops++) {
    if (!hostAllowed(p, url)) throw new Error(`This module may not reach ${safeHost(url)}; its package.json can ask for it in nightShift.permissions.network`);
    const reads = method === "GET" || method === "HEAD";
    // A read ends when the step is stopped; a write is let finish, so it's known whether it happened.
    r = await fetch(url, { method, headers: a.headers, body, redirect: "manual", ...(signal && reads ? { signal } : {}) }).catch((e) => {
      throw markCallError(e, { write: !reads });
    });
    const loc = r.headers.get("location");
    if (!(r.status >= 300 && r.status < 400 && loc)) break;
    if (hops >= 5) throw new Error(`${safeHost(a.url)} redirects too many times`);
    url = new URL(loc, url).href;
    if (r.status === 303 || ((r.status === 301 || r.status === 302) && method === "POST")) {
      method = "GET";
      body = undefined;
    }
  }
  const buf = Buffer.from(await r.arrayBuffer());
  return { status: r.status, statusText: r.statusText, headers: Object.fromEntries(r.headers.entries()), body: buf.length ? buf.toString("base64") : null };
}

function safeHost(url: string) {
  try {
    return new URL(url).host;
  } catch {
    return "that address";
  }
}
