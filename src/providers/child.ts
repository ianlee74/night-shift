import { execFile, spawn, type ChildProcess, type SpawnOptions } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { cant } from "../core/step-errors.js";
import { maskOf } from "../shared/mask.js";
import type { ProviderRunRequest } from "../sdk/index.js";

/**
 * The one way an AI program (Claude Code, Codex) is started and followed. Every stream has an error
 * listener and an end is reported once, because an unhandled stream error would end the engine
 * process and interrupt all work in flight. Programs are started with argument arrays, never a shell.
 */

/** How programs are started; tests swap it for a fake program. */
export type SpawnFn = (file: string, args: string[], opts: SpawnOptions) => ChildProcess;
let spawnFn: SpawnFn = spawn as SpawnFn;
export function setSpawn(f: SpawnFn | null): void {
  spawnFn = f ?? (spawn as SpawnFn);
}

/** Windows' limit on a whole command line, and Linux's on one argument, less some room. */
const MAX_LINE = 32_000;
const MAX_ARG = 130_000;
/** How much of a command line instructions may fill, with the arguments before them, before they go in a file or on stdin instead. */
const LONG_LINE = 20_000;

/** An argument's length once Node has quoted it for Windows (quotes and the backslashes before them are escaped). */
function quotedLength(a: string): number {
  if (a && !/[\s"]/.test(a)) return a.length;
  return a.length + 2 + (a.match(/"/g)?.length ?? 0) + (a.match(/\\+(?="|$)/g)?.join("").length ?? 0);
}

/** Whether a long text can go on the command line after `args`; if not, it's given another way. */
export const fitsLine = (text: string, args: string[] = []): boolean => [...args, text].reduce((n, a) => n + quotedLength(a) + 1, 0) <= LONG_LINE;

/** Refuses a command line the system can't start, saying which part is long (the system's own error, ENAMETOOLONG, doesn't). */
export function checkLength(file: string, args: string[], platform: NodeJS.Platform = process.platform) {
  const sizes = args.map(quotedLength);
  const total = quotedLength(file) + sizes.reduce((n, l) => n + l + 1, 0);
  const longest = Math.max(0, ...sizes);
  if (platform === "win32" ? total <= MAX_LINE : longest <= MAX_ARG) return;
  const at = sizes.indexOf(longest);
  const what = args[at - 1]?.startsWith("-") ? ` The longest part is ${args[at - 1]} (${longest.toLocaleString("en-US")} characters).` : "";
  throw cant(`This call is too long to start ${path.basename(file)}: ${total.toLocaleString("en-US")} characters of settings and rules, and ${platform === "win32" ? `Windows allows ${MAX_LINE.toLocaleString("en-US")}` : `one setting may have ${MAX_ARG.toLocaleString("en-US")}`}.${what} Shorten the step's instructions, answer fields or tool rules.`);
}

/** Stops a process and its children (on Windows, the MCP servers and commands it started). */
export function killTree(child: ChildProcess) {
  const fallback = () => {
    try {
      child.kill();
    } catch {
      // already gone
    }
  };
  if (!child.pid || process.platform !== "win32") return fallback();
  execFile("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true, timeout: 5000 }, (err) => {
    if (err) fallback();
  });
}

export interface ChildEnd {
  /** The exit code; 127 when the program wasn't found, 1 when it couldn't start or was stopped. */
  code: number;
  aborted: boolean;
  timedOut: boolean;
  /** Why it couldn't start. */
  error?: string;
}

export interface ChildSpec {
  file: string;
  args: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  /** Written to stdin, which is then closed unless `keepOpen`. */
  input: string;
  keepOpen?: boolean;
  timeoutMs: number;
  signal?: AbortSignal;
  onStdout(chunk: string): void;
  onStderr?(chunk: string): void;
}

/** After the program was stopped, or ended while something it started holds its output open: how long to wait for the streams to close. */
const CLOSE_GRACE_MS = 5000;

/**
 * Starts a program and follows it to its end. `done` always resolves, once; `kill` stops it early.
 * Throws only when the command line is too long to start at all.
 */
export function startChild(s: ChildSpec): { done: Promise<ChildEnd>; kill(): void } {
  checkLength(s.file, s.args);
  const end: ChildEnd = { code: 1, aborted: false, timedOut: false };
  if (s.signal?.aborted) return { done: Promise.resolve({ ...end, aborted: true }), kill: () => {} };
  let child: ChildProcess;
  try {
    child = spawnFn(s.file, s.args, { cwd: s.cwd, env: s.env, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
  } catch (e) {
    return { done: Promise.resolve({ ...end, error: (e as Error).message }), kill: () => {} };
  }

  let stopped = false;
  let last = Date.now();
  let finish!: (code: number) => void;
  let grace: NodeJS.Timeout | undefined;
  const kill = () => {
    if (stopped) return;
    stopped = true;
    killTree(child);
    grace ??= setTimeout(() => {
      try {
        child.kill("SIGKILL");
      } catch {
        // already gone
      }
      finish(1);
    }, CLOSE_GRACE_MS * 2);
  };
  const done = new Promise<ChildEnd>((resolve) => {
    let over = false;
    const onAbort = () => {
      end.aborted = true;
      kill();
    };
    const timer = setTimeout(() => {
      end.timedOut = true;
      kill();
    }, s.timeoutMs);
    finish = (code) => {
      if (over) return;
      over = true;
      clearTimeout(timer);
      clearTimeout(grace);
      s.signal?.removeEventListener("abort", onAbort);
      for (const x of [child.stdin, child.stdout, child.stderr]) x?.destroy();
      resolve({ ...end, code });
    };
    s.signal?.addEventListener("abort", onAbort, { once: true });

    // A program that ends without reading its input breaks this pipe; its exit says what happened.
    child.stdin?.on("error", () => {});
    for (const [stream, on] of [[child.stdout, s.onStdout], [child.stderr, s.onStderr]] as const) {
      stream?.on("error", () => {});
      stream?.setEncoding("utf8");
      stream?.on("data", (c: string) => {
        last = Date.now();
        if (!over) on?.(c);
      });
    }
    child.on("error", (er: NodeJS.ErrnoException) => {
      // Failing to stop it also lands here; only a program that never started ends the run.
      if (child.pid) return;
      // A missing folder gives the same error as a missing program.
      const folder = er.code === "ENOENT" && !fs.existsSync(s.cwd);
      end.error = folder ? `The folder ${s.cwd} doesn't exist` : er.message;
      finish(er.code === "ENOENT" && !folder ? 127 : 1);
    });
    child.on("close", (code) => finish(code ?? 1));
    child.on("exit", (code) => {
      // Something it started may hold its output open: read on while there is any, then stop waiting.
      const wait = () => {
        clearTimeout(grace);
        grace = setTimeout(() => (Date.now() - last < CLOSE_GRACE_MS && !stopped ? wait() : finish(code ?? 1)), CLOSE_GRACE_MS);
      };
      last = Date.now();
      wait();
    });
  });
  if (s.input) child.stdin?.write(s.input);
  if (!s.keepOpen) child.stdin?.end();
  return { done, kill };
}

const MAX_OUTPUT = 32 * 1024 * 1024;

/** Runs a program to its end and gives what it printed. */
export async function execChild(s: Omit<ChildSpec, "onStdout" | "onStderr" | "keepOpen">): Promise<ChildEnd & { stdout: string; stderr: string }> {
  const out: string[] = [];
  let size = 0;
  let stderr = "";
  const c = startChild({
    ...s,
    onStdout: (x) => {
      size += x.length;
      if (size > MAX_OUTPUT) c.kill();
      else out.push(x);
    },
    onStderr: (x) => {
      if (stderr.length < 100_000) stderr += x;
    },
  });
  const end = await c.done;
  return { ...end, stdout: out.join(""), stderr: stderr || end.error || "" };
}

/** How an agent run's program ended, once its transcript is on disk. */
export interface SpawnOutcome {
  code: number;
  stderr: string;
  aborted: boolean;
  timedOut: boolean;
}

/** The run's transcript file. One that can't be written is reported once and the run goes on. */
function transcript(file: string, log: (m: string) => void) {
  let broken = false;
  const fail = (e: Error) => {
    if (!broken) log(`couldn't write the transcript ${file}: ${e.message}`);
    broken = true;
  };
  let out: fs.WriteStream | null = null;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    out = fs.createWriteStream(file, { flags: "a" });
    out.on("error", fail);
  } catch (e) {
    fail(e as Error);
  }
  return {
    write(s: string) {
      if (out && !broken) out.write(s);
    },
    /** Resolves when everything is on disk, or can't be. */
    end: () =>
      new Promise<void>((resolve) => {
        if (!out || broken || out.destroyed) return resolve();
        out.once("close", () => resolve());
        out.once("error", () => resolve());
        out.end();
      }),
  };
}

const STDERR_KEPT = 8000;

/**
 * An agent run: the prompt on stdin, each stdout line (secrets hidden) into the transcript and to
 * `onLine` as parsed JSON, then a closing `nightshift_exit` line. `files` (temp files that may hold
 * secrets or long texts) are removed whatever happens. `onLine` gets a `kill` to stop the run early.
 */
export async function runAgent(o: {
  file: string;
  args: string[];
  req: ProviderRunRequest;
  cwd?: string;
  env: NodeJS.ProcessEnv;
  /** Written to stdin; the request's prompt when not given. */
  input?: string;
  timeoutMs: number;
  files?: string[];
  onLine(ev: any, kill: () => void): void;
  log(m: string): void;
}): Promise<SpawnOutcome> {
  const { req } = o;
  const clean = () => {
    for (const f of o.files ?? []) {
      try {
        fs.rmSync(f, { force: true });
      } catch (e) {
        o.log(`couldn't remove ${f}: ${(e as Error).message}`);
      }
    }
  };
  try {
    const mask = maskOf(req.hide);
    checkLength(o.file, o.args);
    const out = transcript(req.transcriptPath, o.log);
    let failed = false;
    const line = (raw: string, kill: () => void) => {
      // Whole lines, so a secret value is never split between two writes.
      const s = mask.line(raw.trim());
      if (!s) return;
      out.write(s + "\n");
      let ev: any;
      try {
        ev = JSON.parse(s);
      } catch {
        return;
      }
      if (!ev || typeof ev !== "object") return;
      try {
        o.onLine(ev, kill);
      } catch (e) {
        // A listener's fault (or an odd line) must not end the engine, nor this run.
        if (!failed) o.log(`couldn't handle a line of the run: ${(e as Error).message}`);
        failed = true;
      }
    };
    let buf = "";
    let err = "";
    const c = startChild({
      file: o.file,
      args: o.args,
      cwd: o.cwd ?? req.cwd,
      env: o.env,
      input: o.input ?? req.prompt,
      timeoutMs: o.timeoutMs,
      signal: req.signal,
      onStdout: (chunk) => {
        buf += chunk;
        let i: number;
        while ((i = buf.indexOf("\n")) >= 0) {
          const raw = buf.slice(0, i);
          buf = buf.slice(i + 1);
          line(raw, () => c.kill());
        }
      },
      // Some more than is kept, so a secret on the cut is still found whole.
      onStderr: (chunk) => {
        if (err.length < STDERR_KEPT + mask.longest) err += chunk;
      },
    });
    const end = await c.done;
    if (buf.trim()) line(buf, () => {});
    const stderr = mask.text(err || end.error || "").slice(0, STDERR_KEPT);
    out.write(JSON.stringify({ type: "nightshift_exit", code: end.code, stderr: stderr.slice(0, 2000) }) + "\n");
    // The run is over once its transcript is on disk, so whoever reads it next sees all of it.
    await out.end();
    return { code: end.code, stderr, aborted: end.aborted, timedOut: end.timedOut };
  } finally {
    clean();
  }
}

/** Writes a private temp file for one run (removed with `files`). */
export function tempFile(dir: string, name: string, text: string): string {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, name);
  fs.writeFileSync(file, text, { mode: 0o600 });
  return file;
}
