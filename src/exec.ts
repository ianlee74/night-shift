import { execFile } from "node:child_process";

export interface ExecResult {
  code: number;
  stdout: string;
  stderr: string;
}

/**
 * Runs a program with an argument array, never through a shell, so no text from GitHub can become
 * part of a command line (SPEC §2.1). On Windows, `gh` and `git` are .exe files, and `claude` may be
 * a .cmd shim; .cmd shims need a shell, so those are run through `cmd /d /s /c` with every argument
 * checked to be a plain token first.
 */
export function run(
  file: string,
  args: string[],
  opts: { cwd?: string; timeoutMs?: number; env?: NodeJS.ProcessEnv } = {},
): Promise<ExecResult> {
  return new Promise((resolve) => {
    execFile(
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
        const e = err as (NodeJS.ErrnoException & { code?: number | string }) | null;
        let code = 0;
        if (e) code = typeof e.code === "number" ? e.code : e.code === "ENOENT" ? 127 : 1;
        resolve({ code, stdout: String(stdout ?? ""), stderr: String(stderr ?? "") });
      },
    );
  });
}

const SAFE_ARG = /^[A-Za-z0-9_./:=@-]*$/;

/** Runs the `claude` CLI, which on Windows is often a .cmd shim. */
export async function runClaude(args: string[], opts: { cwd?: string; timeoutMs?: number } = {}) {
  if (process.platform !== "win32") return run("claude", args, opts);
  const direct = await run("claude.exe", args, opts);
  if (direct.code !== 127) return direct;
  for (const a of args) {
    if (!SAFE_ARG.test(a)) throw new Error("refusing to pass a non-plain argument through cmd.exe");
  }
  return run(process.env.ComSpec ?? "cmd.exe", ["/d", "/s", "/c", "claude", ...args], opts);
}
