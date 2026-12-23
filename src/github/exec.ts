import { execFile } from "node:child_process";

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
    const child = execFile(
      file,
      args,
      {
        cwd: opts.cwd,
        timeout: opts.timeoutMs ?? 60_000,
        env: opts.env ?? process.env,
        maxBuffer: 32 * 1024 * 1024,
        windowsHide: true,
        encoding: "utf8",
      },
      (err, stdout, stderr) => {
        const e = err as (NodeJS.ErrnoException & { code?: number | string; killed?: boolean }) | null;
        let code = 0;
        if (e) code = typeof e.code === "number" ? e.code : e.code === "ENOENT" ? 127 : 1;
        resolve({ code, stdout: String(stdout ?? ""), stderr: String(stderr ?? ""), ...(e?.killed ? { timedOut: true } : {}) });
      },
    );
    if (opts.input !== undefined) child.stdin?.end(opts.input);
  });
}

/** Never asks for a password (it would only hang), and answers in English, which `remoteError` reads. */
const REMOTE_ENV = { GIT_TERMINAL_PROMPT: "0", LC_ALL: "C" };

/** Runs a git command that talks to the remote. */
export const runRemote = (args: string[], timeoutMs: number): Promise<ExecResult> => run("git", args, { timeoutMs, env: { ...process.env, ...REMOTE_ENV } });

const REFUSED = /permission denied|authentication failed|could not read username|could not read password|repository not found|requested url returned error: 40[134]|host key verification failed/i;
const NO_REMOTE = /could not resolve (host|proxy)|temporary failure in name resolution|name or service not known|connection (timed out|refused|reset|was reset)|connection closed by|operation timed out|failed to connect to|couldn't connect to server|network is unreachable|no route to host|requested url returned error: 50[0234]|remote end hung up|early eof|recv failure|ssl_error_syscall|internal server error/i;

/**
 * The error for a git command that failed at the remote. Not reached is an outage, which the step
 * waits for (docs/STEP-STANDARD.md, rule 2): a fetch or a push does no harm when it's done again.
 */
export function remoteError(what: string, r: ExecResult): Error & { unavailable?: boolean } {
  const said = r.stderr.trim().slice(0, 300);
  const e: Error & { unavailable?: boolean } = new Error(`${what}: ${said || (r.timedOut ? "it got no answer in time" : `exit ${r.code}`)}`);
  if (!REFUSED.test(r.stderr) && (r.timedOut || NO_REMOTE.test(r.stderr))) e.unavailable = true;
  return e;
}
