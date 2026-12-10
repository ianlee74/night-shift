import type { AppStatus, CallResult, CommandError, Origin } from "../shared/protocol.js";

/**
 * The command table: the only way into the engine, for the UI (over IPC) and the CLI (over the
 * pipe) alike. Each command says whether it changes anything, so the CLI's read-only fallback and
 * later permission checks can rely on it.
 */

export interface CommandCtx {
  origin: Origin;
}

export interface Command<A = any, R = unknown> {
  access: "read" | "write";
  summary: string;
  run(args: A, ctx: CommandCtx): R | Promise<R>;
}

export type CommandTable = Record<string, Command>;

export class CommandFailure extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export async function dispatch(table: CommandTable, cmd: string, args: unknown, ctx: CommandCtx): Promise<CallResult> {
  const c = Object.hasOwn(table, cmd) ? table[cmd] : undefined;
  if (!c) return { ok: false, error: { code: "unknown_command", message: `Unknown command: ${cmd}` } };
  try {
    return { ok: true, result: await c.run(args ?? {}, ctx) };
  } catch (e) {
    const error: CommandError =
      e instanceof CommandFailure ? { code: e.code, message: e.message } : { code: "failed", message: (e as Error)?.message ?? String(e) };
    return { ok: false, error };
  }
}

export interface CoreDeps {
  status(): AppStatus;
  /** With a project: pauses or resumes that project only. */
  setPaused(paused: boolean, project?: string): void;
  requestQuit(): void;
  publish(topic: string, data: unknown): void;
  /** The whole table, so app.commands lists every command. */
  table(): CommandTable;
}

/** The app's own commands. The engine's (work, needs, config, secrets, modules) are in engine-commands.ts. */
export function coreCommands(d: CoreDeps): CommandTable {
  return {
    "app.ping": { access: "read", summary: "Checks the app answers.", run: () => ({ pong: true, at: new Date().toISOString() }) },
    "app.status": { access: "read", summary: "Version, home, storage and the global, project and pipeline pauses.", run: () => d.status() },
    "app.commands": {
      access: "read",
      summary: "Lists the commands.",
      run: () => Object.entries(d.table()).map(([name, c]) => ({ name, access: c.access, summary: c.summary })),
    },
    "app.pause": {
      access: "write",
      summary: "Global pause: no new work starts anywhere. Running turns finish. With project=<id>: pauses that project only.",
      run: (a: { project?: string }) => {
        d.setPaused(true, a.project || undefined);
        d.publish("app.status", d.status());
        return { paused: true, ...(a.project ? { project: a.project } : {}) };
      },
    },
    "app.resume": {
      access: "write",
      summary: "Lifts the global pause. With project=<id>: resumes that project only.",
      run: (a: { project?: string }) => {
        d.setPaused(false, a.project || undefined);
        d.publish("app.status", d.status());
        return { paused: false, ...(a.project ? { project: a.project } : {}) };
      },
    },
    "app.stop": {
      access: "write",
      summary: "Quits Night Shift.",
      run: () => {
        // Reply first, then quit, so the caller sees the answer.
        setTimeout(() => d.requestQuit(), 50);
        return { stopping: true };
      },
    },
  };
}
