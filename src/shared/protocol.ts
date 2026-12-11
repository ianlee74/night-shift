/**
 * Messages between the parts of Night Shift.
 *
 * - Renderer ⇄ main: `ns:call` (invoke) and `ns:topic` (push), through the sandboxed preload.
 * - Main ⇄ engine host: the utilityProcess message port, carrying `HostRequest` / `HostMessage`.
 * - CLI ⇄ engine host: the named pipe, one JSON object per line (`PipeRequest` / `PipeResponse`).
 *
 * Every command, wherever it comes from, goes through the one command table in the host.
 */

export type Origin = "ui" | "cli";

export interface CommandError {
  /** `unknown_command`, `bad_args`, `not_allowed`, `failed`, `unauthorized`. */
  code: string;
  message: string;
}

export type CallResult<T = unknown> = { ok: true; result: T } | { ok: false; error: CommandError };

/** Main → host. */
export type HostRequest =
  | { type: "call"; id: number; cmd: string; args: unknown; origin: Origin }
  | { type: "shutdown" }
  | { type: "secretReply"; id: number; ok: boolean; value?: string; names?: string[]; error?: string }
  | { type: "desktopReply"; id: number; ok: boolean; result?: unknown; error?: string };

/** Things only main can do (the OS login item, opening a file with its app), asked for by the host's desktop commands. */
export type DesktopOp = "login.get" | "login.set" | "open.path" | "window.capture" | "clipboard.image";

export type SecretOp = "get" | "set" | "delete" | "list";

/** Host → main. */
export type HostMessage =
  | ({ type: "reply"; id: number } & CallResult)
  | { type: "topic"; topic: string; data: unknown }
  | { type: "quit" }
  | { type: "ready"; pipe: string }
  /** Secrets live in main (safeStorage); the host asks for them by name. Values never reach the renderer or the CLI. */
  | { type: "secret"; id: number; op: SecretOp; name?: string; value?: string }
  | { type: "desktop"; id: number; op: DesktopOp; args?: unknown }
  /** A desktop notification; clicking it opens `page`. */
  | { type: "notify"; title: string; body: string; page: string }
  /** How many needs are open, and whether to flash the taskbar button for them. */
  | { type: "attention"; count: number; flash: boolean };

export interface PipeRequest {
  id: number;
  token: string;
  cmd: string;
  args?: unknown;
}

export type PipeResponse = { id: number } & CallResult;

/** What `app.status` returns. */
export interface AppStatus {
  version: string;
  home: string;
  pid: number;
  startedAt: string;
  uptimeSec: number;
  node: string;
  electron: string | null;
  paused: boolean;
  /** Projects paused on their own (ids). */
  pausedProjects: string[];
  /** Pipelines paused on their own (ids). */
  pausedPipelines: string[];
  storage: { driver: "node:sqlite"; sqlite: string } | { driver: "none"; error: string };
}

/** Exit codes shared by the CLI and its docs. */
export const EXIT = { ok: 0, error: 1, notAllowed: 2, notRunning: 3 } as const;
