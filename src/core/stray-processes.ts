import path from "node:path";
import { run } from "../github/exec.js";

/** One running process, as the system lists it. */
export interface Proc {
  pid: number;
  ppid: number;
  name: string;
  cmd: string;
}

const norm = (s: string) => (process.platform === "win32" ? s.replace(/\//g, "\\").toLowerCase() : s);

/** Whether a command line names something inside dir (the folder itself, or a path under it). */
export function namesPathIn(cmd: string, dir: string): boolean {
  const c = norm(cmd);
  const d = norm(path.resolve(dir)).replace(/[\\/]+$/, "");
  let at = c.indexOf(d);
  while (at >= 0) {
    const next = c[at + d.length];
    if (next === undefined || next === path.sep || next === "/" || next === '"' || next === "'" || next === " ") return true;
    at = c.indexOf(d, at + 1);
  }
  return false;
}

const baseName = (name: string) => name.toLowerCase().replace(/\.exe$/, "");

/**
 * The roots of the process trees left running from inside dir: processes whose command line names a
 * path in dir, each with its parent when that is the same program and its own parent is gone (a dev
 * server's supervisor started with relative paths, holding dir as its working folder, after the run that
 * started it ended). A process whose parents lead to one of the protected processes (this app, so its live AI runs) is never one, and neither is any of those.
 */
export function strayRoots(procs: Proc[], dir: string, protect: number[]): number[] {
  const by = new Map(procs.map((p) => [p.pid, p]));
  const guarded = new Set(protect);
  const isGuarded = (p: Proc): boolean => {
    const seen = new Set<number>();
    for (let q: Proc | undefined = p; q && !seen.has(q.pid); q = by.get(q.ppid)) {
      if (guarded.has(q.pid)) return true;
      seen.add(q.pid);
    }
    return false;
  };
  const roots = new Set<number>();
  for (const p of procs) {
    if (!namesPathIn(p.cmd, dir) || isGuarded(p)) continue;
    // Its parent goes with it when that is the same program and its own parent is gone (the run that started it has ended).
    const up = by.get(p.ppid);
    roots.add(up && up.pid !== p.pid && baseName(up.name) === baseName(p.name) && !by.has(up.ppid) && !guarded.has(up.pid) ? up.pid : p.pid);
  }
  // A root under another root goes with it.
  const under = (pid: number) => {
    const seen = new Set<number>();
    for (let q = by.get(by.get(pid)?.ppid ?? -1); q && !seen.has(q.pid); q = by.get(q.ppid)) {
      if (roots.has(q.pid)) return true;
      seen.add(q.pid);
    }
    return false;
  };
  return [...roots].filter((pid) => !under(pid));
}

/** The processes running on this computer. */
export async function listProcesses(): Promise<Proc[]> {
  if (process.platform === "win32") {
    const r = await run("powershell", ["-NoProfile", "-NonInteractive", "-Command", "Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name,CommandLine | ConvertTo-Json -Compress"], { timeoutMs: 60_000 });
    if (r.code !== 0) throw new Error(r.stderr.trim().slice(0, 300));
    const rows = JSON.parse(r.stdout || "[]") as { ProcessId: number; ParentProcessId: number; Name: string | null; CommandLine: string | null }[];
    return (Array.isArray(rows) ? rows : [rows]).map((x) => ({ pid: x.ProcessId, ppid: x.ParentProcessId, name: x.Name ?? "", cmd: x.CommandLine ?? "" }));
  }
  const r = await run("ps", ["-A", "-o", "pid=,ppid=,args="], { timeoutMs: 60_000 });
  if (r.code !== 0) throw new Error(r.stderr.trim().slice(0, 300));
  return r.stdout.split("\n").flatMap((line) => {
    const m = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line);
    if (!m) return [];
    const cmd = m[3]!;
    return [{ pid: Number(m[1]), ppid: Number(m[2]), name: path.basename(cmd.split(" ")[0] ?? ""), cmd }];
  });
}

/**
 * Stops what an AI run left running from inside a worktree that is being removed (a local server, a
 * game client), so its files can be deleted. This app and its live runs are never stopped. Returns
 * how many process trees were stopped; a failure to list or stop is not an error.
 */
export async function stopStrayProcesses(dir: string, protect: number[] = [process.pid, process.ppid]): Promise<number> {
  let roots: number[];
  try {
    roots = strayRoots(await listProcesses(), dir, protect);
  } catch {
    return 0;
  }
  for (const pid of roots) {
    if (process.platform === "win32") await run("taskkill", ["/T", "/F", "/PID", String(pid)], { timeoutMs: 30_000 });
    else {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        /* already gone */
      }
    }
  }
  if (roots.length) await new Promise((r) => setTimeout(r, 1000));
  return roots.length;
}
