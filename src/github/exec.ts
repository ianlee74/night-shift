import { execFile, type ChildProcess } from "node:child_process";
import path from "node:path";

export interface ExecResult {
  code: number;
  stdout: string;
  stderr: string;
  /** It was ended by its time limit. */
  timedOut?: boolean;
}

/**
 * Runs a program with an argument array, never through a shell, so no text from GitHub can become
 * part of a command line. `gh` and `git` are real executables on every platform, so nothing here
 * needs a shell. Ported from Night Shift 1 without its cmd.exe fallback.
 */
export function run(
  file: string,
  args: string[],
  opts: { cwd?: string; timeoutMs?: number; env?: NodeJS.ProcessEnv; input?: string } = {},
): Promise<ExecResult> {
  return new Promise((resolve) => {
    let timedOut = false;
    let done = false;
    const finish = (r: ExecResult) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(r);
    };
    const child = execFile(
      file,
      args,
      {
        cwd: opts.cwd,
        env: opts.env ?? process.env,
        maxBuffer: 32 * 1024 * 1024,
        windowsHide: true,
        encoding: "utf8",
      },
      (err, stdout, stderr) => {
        const e = err as (NodeJS.ErrnoException & { code?: number | string }) | null;
        if (e?.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") killTree(child);
        let code = 0;
        if (e) code = typeof e.code === "number" ? e.code : e.code === "ENOENT" ? 127 : 1;
        finish({ code: timedOut && code === 0 ? 1 : code, stdout: String(stdout ?? ""), stderr: String(stderr ?? ""), ...(timedOut ? { timedOut } : {}) });
      },
    );
    const ms = opts.timeoutMs ?? 60_000;
    const timer = setTimeout(() => {
      timedOut = true;
      killTree(child);
      // Something it started that couldn't be ended may hold its output open: don't wait for that.
      setTimeout(() => finish({ code: 1, stdout: "", stderr: "", timedOut }), 5000).unref?.();
    }, ms);
    // A program that ends without reading its input breaks the pipe: its exit code says what happened.
    child.stdin?.on("error", () => {});
    if (opts.input !== undefined) child.stdin?.end(opts.input);
  });
}

/** Ends a program and everything it started: ending only the program leaves its children running. (Windows has no gentle way: `signal` counts elsewhere.) */
export function killTree(child: Pick<ChildProcess, "pid" | "kill">, signal: "SIGKILL" | "SIGTERM" = "SIGKILL"): void {
  const { pid } = child;
  if (!pid) return;
  if (process.platform === "win32") {
    execFile("taskkill", ["/T", "/F", "/PID", String(pid)], { windowsHide: true, timeout: 30_000 }, (e) => {
      if (e) child.kill("SIGKILL");
    });
    return;
  }
  execFile("ps", ["-A", "-o", "pid=,ppid="], { timeout: 10_000 }, (_e, out) => {
    const rows = String(out ?? "").split("\n").map((l) => l.trim().split(/\s+/).map(Number));
    const all = [pid];
    for (let i = 0; i < all.length; i++) for (const [p, up] of rows) if (up === all[i] && p && !all.includes(p)) all.push(p);
    for (const p of all.slice(1)) {
      try {
        process.kill(p, signal);
      } catch {
        /* already gone */
      }
    }
    child.kill(signal);
  });
}

/**
 * Set on every git command Night Shift runs itself. An agent can write files in a worktree, and some
 * files there are programs to git: a hook (`core.hooksPath` may name a folder of the repo, as husky's
 * does) and a file system monitor. Neither may run in Night Shift's own process. The hooks folder is
 * one under a file, so nobody can ever make it.
 */
const GIT_OWN = ["-c", `core.hooksPath=${path.join(process.execPath, "no-hooks").replaceAll("\\", "/")}`, "-c", "core.fsmonitor=false", "-c", "diff.ignoreSubmodules=dirty"];

/** Never asks for a password (it would only hang), and answers in English, which `remoteError` reads. A saved sign-in still works. */
const GIT_ENV = { GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "Never", LC_ALL: "C" };

/** Runs a git command of Night Shift's own: no hooks, no file system monitor, no prompts. Use it for every one. */
export const git = (args: string[], opts: { cwd?: string; timeoutMs?: number; input?: string } = {}): Promise<ExecResult> => run("git", [...GIT_OWN, ...args], { ...opts, env: { ...process.env, ...GIT_ENV } });

/** Runs a git command that talks to the remote. */
export const runRemote = (args: string[], timeoutMs: number): Promise<ExecResult> => git(args, { timeoutMs });

const REFUSED = /permission denied|authentication failed|could not read username|could not read password|repository not found|requested url returned error: 40[134]|host key verification failed/i;
const NO_REMOTE = /could not resolve (host|proxy)|temporary failure in name resolution|name or service not known|connection (timed out|refused|reset|was reset)|connection closed by|operation timed out|failed to connect to|couldn't connect to server|network is unreachable|no route to host|requested url returned error: 50[0234]|remote end hung up|early eof|recv failure|ssl_error_syscall|internal server error/i;

/**
 * The error for a git command that failed at the remote. Not reached is an outage, which the step
 * waits for (docs/STEP-STANDARD.md, rule 2): a fetch or a push does no harm when it's done again.
 */
export function remoteError(what: string, r: { stderr: string; code?: number; timedOut?: boolean }): Error & { unavailable?: boolean } {
  const said = r.stderr.trim().slice(0, 300);
  const e: Error & { unavailable?: boolean } = new Error(`${what}: ${said || (r.timedOut ? "it got no answer in time" : `exit ${r.code}`)}`);
  if (!REFUSED.test(r.stderr) && (r.timedOut || NO_REMOTE.test(r.stderr))) e.unavailable = true;
  return e;
}
