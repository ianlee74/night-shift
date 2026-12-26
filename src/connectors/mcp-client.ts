import { spawn, type ChildProcess } from "node:child_process";
import { cant, outageOf } from "../core/step-errors.js";
import { killTree } from "../github/exec.js";
import { outbound, readStart } from "../core/outbound.js";
import { startOf } from "./program.js";

/**
 * A small MCP client: stdio (newline-delimited JSON-RPC) or Streamable HTTP (JSON-RPC POSTs whose
 * reply is JSON or an SSE stream, with the `Mcp-Session-Id` header). Enough for initialize,
 * tools/list and tools/call. Processes are spawned with an argument array, never a shell (but see
 * program.ts for Windows' `.cmd` files).
 */

export interface McpTool {
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
  annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean; title?: string };
}

export interface McpCallResult {
  content?: Array<{ type: string; text?: string; [k: string]: unknown }>;
  structuredContent?: unknown;
  isError?: boolean;
}

export interface McpTransport {
  request(method: string, params?: unknown, timeoutMs?: number, signal?: AbortSignal): Promise<any>;
  notify(method: string, params?: unknown): Promise<void>;
  close(): Promise<void>;
  /** False once a stdio server has exited, so the client initializes again on next use. */
  alive?(): boolean;
}

const PROTOCOL = "2025-06-18";

export class McpError extends Error {
  constructor(
    message: string,
    readonly code?: number,
  ) {
    super(message);
  }
}

export function stdioTransport(command: string, args: string[], env: Record<string, string>, cwd: string | undefined, log: (m: string) => void): McpTransport {
  let child: ChildProcess | null = null;
  let nextId = 1;
  const pending = new Map<number, { resolve(v: unknown): void; reject(e: Error): void; timer: NodeJS.Timeout }>();
  let exited: Error | null = null;

  const fail = (e: Error) => {
    exited = e;
    for (const p of pending.values()) (clearTimeout(p.timer), p.reject(e));
    pending.clear();
  };

  const start = () => {
    if (child) return child;
    exited = null;
    const full = { ...process.env, ...env };
    const to = startOf(command, args, full, cwd);
    const c = spawn(to.file, to.args, { cwd, env: full, stdio: ["pipe", "pipe", "pipe"], windowsHide: true, shell: false, windowsVerbatimArguments: to.windowsVerbatimArguments });
    child = c;
    let buf = "";
    c.stdout!.setEncoding("utf8");
    c.stdout!.on("data", (chunk: string) => {
      buf += chunk;
      let nl: number;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        let msg: any;
        try {
          msg = JSON.parse(line);
        } catch {
          continue;
        }
        if (msg.id === undefined || msg.method) continue; // server requests and notifications: not used
        const p = pending.get(msg.id);
        if (!p) continue;
        pending.delete(msg.id);
        clearTimeout(p.timer);
        if (msg.error) p.reject(new McpError(String(msg.error.message ?? "MCP error"), msg.error.code));
        else p.resolve(msg.result);
      }
    });
    c.stderr!.setEncoding("utf8");
    c.stderr!.on("data", (d: string) => log(d.trim().slice(0, 500)));
    // Writing to a program that has just ended breaks the pipe; its exit says what happened.
    c.stdin!.on("error", () => {});
    c.on("error", (e) => {
      // Never started: the next use tries again, as it may have been installed by then.
      if (child !== c || c.pid) return;
      child = null;
      fail(cant(`Can't start the MCP server: ${e.message}`));
    });
    c.on("exit", (code) => {
      // One that was closed and replaced says nothing about its successor.
      if (child !== c) return;
      child = null;
      fail(Object.assign(new Error(`The MCP server exited (${code})`), { exited: true }));
    });
    return c;
  };

  const send = (m: object) => {
    const c = start();
    if (exited) throw exited;
    c.stdin!.write(JSON.stringify(m) + "\n");
  };

  return {
    request(method, params, timeoutMs = 60_000, signal) {
      const id = nextId++;
      return new Promise((resolve, reject) => {
        if (signal?.aborted) return reject(new Error("Stopped"));
        signal?.addEventListener("abort", () => {
          const p = pending.get(id);
          if (!p) return;
          pending.delete(id);
          clearTimeout(p.timer);
          reject(new Error("Stopped"));
          try {
            send({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: id, reason: "The step was stopped" } });
          } catch {
            /* it's gone already */
          }
        }, { once: true });
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(Object.assign(new Error(`MCP ${method} timed out`), { code: "ETIMEDOUT" }));
        }, timeoutMs);
        pending.set(id, { resolve, reject, timer });
        try {
          send({ jsonrpc: "2.0", id, method, ...(params !== undefined ? { params } : {}) });
        } catch (e) {
          pending.delete(id);
          clearTimeout(timer);
          reject(e as Error);
        }
      });
    },
    async notify(method, params) {
      send({ jsonrpc: "2.0", method, ...(params !== undefined ? { params } : {}) });
    },
    alive: () => child !== null,
    async close() {
      const c = child;
      child = null;
      if (!c) return;
      c.stdin?.end();
      killTree(c, "SIGTERM");
      fail(Object.assign(new Error("The MCP server was closed"), { exited: true }));
    },
  };
}

/** The server no longer knows the session (it was restarted, say): it did nothing with the request. */
class SessionGone extends McpError {}

type Post = (url: string, init: { method: string; headers: Record<string, string>; body?: string; signal?: AbortSignal }) => Promise<Response>;
/** The owner chose the address, so one on this PC is fine; a redirect elsewhere still doesn't get the key. */
const send: Post = (url, init) => outbound(url, { ...init, allowPrivate: true });

export function httpTransport(url: string, headers: () => Promise<Record<string, string>>, fetchImpl: Post = send): McpTransport {
  let session: string | null = null;
  let nextId = 1;
  const post = async (body: object, timeoutMs: number, signal?: AbortSignal) => {
    const h: Record<string, string> = { "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": PROTOCOL, ...(await headers()) };
    const sent = session;
    if (sent) h["mcp-session-id"] = sent;
    const r = await fetchImpl(url, { method: "POST", headers: h, body: JSON.stringify(body), signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs) });
    // The protocol says 404 for a session that has ended; the common server libraries say 400 and why.
    if (sent && (r.status === 404 || (r.status === 400 && /session/i.test((await readStart(r, 4096)).text)))) {
      if (session === sent) session = null;
      await r.body?.cancel().catch(() => {});
      throw new SessionGone(`The MCP server answered ${r.status}: it doesn't know the session any more`);
    }
    const sid = r.headers.get("mcp-session-id");
    if (sid) session = sid;
    return r;
  };
  return {
    async request(method, params, timeoutMs = 60_000, signal) {
      const id = nextId++;
      if (method === "initialize") session = null;
      const r = await post({ jsonrpc: "2.0", id, method, ...(params !== undefined ? { params } : {}) }, timeoutMs, signal);
      if (!r.ok) await r.body?.cancel().catch(() => {});
      if (r.status === 401 || r.status === 403) throw new McpError(`The MCP server refused the request (${r.status}); check the connector's headers or token`);
      if (!r.ok) throw Object.assign(new McpError(`The MCP server answered ${r.status} ${r.statusText}`), { status: r.status });
      const type = r.headers.get("content-type") ?? "";
      let msg: any;
      if (type.includes("text/event-stream")) {
        // Up to the event that answers this request: a server may keep the stream open after it.
        for await (const data of eventsOf(r)) {
          try {
            const m = JSON.parse(data);
            if (m.id !== id || m.method) continue;
            msg = m;
            break;
          } catch {
            /* not JSON */
          }
        }
        if (!msg) throw Object.assign(new McpError(`The MCP server sent no answer to ${method}`), { status: 504 });
      } else msg = await r.json();
      if (msg.error) throw new McpError(String(msg.error.message ?? "MCP error"), msg.error.code);
      return msg.result;
    },
    async notify(method, params) {
      const r = await post({ jsonrpc: "2.0", method, ...(params !== undefined ? { params } : {}) }, 30_000).catch((e) => {
        // Going on would be without a session; any other failure shows at the next request.
        if (e instanceof SessionGone) throw e;
        return undefined;
      });
      await r?.body?.cancel().catch(() => {});
    },
    async close() {
      if (!session) return;
      const h = await headers();
      const r = await fetchImpl(url, { method: "DELETE", headers: { ...h, "mcp-session-id": session }, signal: AbortSignal.timeout(10_000) }).catch(() => undefined);
      await r?.body?.cancel().catch(() => {});
      session = null;
    },
  };
}

/** The data of each event in an event stream, as it arrives. Leaving the loop ends the stream. */
async function* eventsOf(r: Response): AsyncGenerator<string> {
  const reader = r.body?.getReader();
  if (!reader) return;
  const decoder = new TextDecoder();
  let held: string[] = [];
  let data: string[] = [];
  /** Takes one line; gives the event's data when the line ends one. */
  const line = (l: string): string | undefined => {
    const text = l.endsWith("\r") ? l.slice(0, -1) : l;
    if (text.startsWith("data:")) data.push(text.slice(5).trimStart());
    if (text || !data.length) return undefined;
    const whole = data.join("\n");
    data = [];
    return whole;
  };
  try {
    for (;;) {
      const { done, value } = await reader.read();
      const chunk = done ? "\n\n" : decoder.decode(value, { stream: true });
      let from = 0;
      for (let nl: number; (nl = chunk.indexOf("\n", from)) >= 0; from = nl + 1) {
        const event = line(held.join("") + chunk.slice(from, nl));
        held = [];
        if (event !== undefined) yield event;
      }
      if (done) return;
      held.push(chunk.slice(from));
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}

/** Connects (initialize + initialized) on first use; lists and calls tools. */
export class McpClient {
  private ready: Promise<void> | null = null;
  constructor(private readonly t: McpTransport) {}

  private init() {
    if (this.t.alive && !this.t.alive()) this.ready = null;
    this.ready ??= (async () => {
      await this.t.request("initialize", { protocolVersion: PROTOCOL, capabilities: {}, clientInfo: { name: "night-shift", version: "2" } }, 30_000);
      await this.t.notify("notifications/initialized");
    })().catch((e) => {
      this.ready = null;
      // Only saying hello so far: no tool has run, so nothing can have happened. A program here that
      // says nothing is a broken one, not an outage.
      if (outageOf(e) === "no-answer" && this.t.alive) throw new Error((e as Error).message);
      if (outageOf(e) === "no-answer") throw Object.assign(new Error((e as Error).message, { cause: e }), { status: 503 });
      throw e;
    });
    return this.ready;
  }

  /** A request in a session, in a new one when the server has forgotten this one. */
  private async ask(method: string, params: unknown, timeoutMs?: number, signal?: AbortSignal): Promise<any> {
    const session = this.init();
    await session;
    try {
      return await this.t.request(method, params, timeoutMs, signal);
    } catch (e) {
      if (!(e instanceof SessionGone)) throw e;
      if (this.ready === session) this.ready = null;
      const next = this.init();
      await next;
      return this.t.request(method, params, timeoutMs, signal).catch((again) => {
        // Forgotten once more: the next use starts another session, rather than going on without one.
        if (again instanceof SessionGone && this.ready === next) this.ready = null;
        throw again;
      });
    }
  }

  async listTools(): Promise<McpTool[]> {
    const out: McpTool[] = [];
    let cursor: string | undefined;
    for (let i = 0; i < 20; i++) {
      const r = await this.ask("tools/list", cursor ? { cursor } : {});
      out.push(...(r?.tools ?? []));
      cursor = r?.nextCursor;
      if (!cursor) break;
    }
    return out;
  }

  async callTool(name: string, args: unknown, timeoutMs?: number, signal?: AbortSignal): Promise<McpCallResult> {
    return this.ask("tools/call", { name, arguments: args ?? {} }, timeoutMs, signal);
  }

  async close() {
    this.ready = null;
    await this.t.close();
  }
}
