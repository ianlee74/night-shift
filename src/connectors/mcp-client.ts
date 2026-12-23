import { spawn, type ChildProcess } from "node:child_process";
import { cant, outageOf } from "../core/step-errors.js";

/**
 * A small MCP client: stdio (newline-delimited JSON-RPC) or Streamable HTTP (JSON-RPC POSTs whose
 * reply is JSON or an SSE stream, with the `Mcp-Session-Id` header). Enough for initialize,
 * tools/list and tools/call. Processes are spawned with an argument array, never a shell.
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
    const c = spawn(command, args, { cwd, env: { ...process.env, ...env }, stdio: ["pipe", "pipe", "pipe"], windowsHide: true, shell: false });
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
    c.on("error", (e) => fail(cant(`Can't start the MCP server: ${e.message}`)));
    c.on("exit", (code) => {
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
      if (c) {
        c.stdin?.end();
        c.kill();
      }
    },
  };
}

export function httpTransport(url: string, headers: () => Promise<Record<string, string>>, fetchImpl: typeof fetch = fetch): McpTransport {
  let session: string | null = null;
  let nextId = 1;
  const post = async (body: object, timeoutMs: number, signal?: AbortSignal) => {
    const h: Record<string, string> = { "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": PROTOCOL, ...(await headers()) };
    if (session) h["mcp-session-id"] = session;
    const r = await fetchImpl(url, { method: "POST", headers: h, body: JSON.stringify(body), signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs) });
    const sid = r.headers.get("mcp-session-id");
    if (sid) session = sid;
    return r;
  };
  return {
    async request(method, params, timeoutMs = 60_000, signal) {
      const id = nextId++;
      const r = await post({ jsonrpc: "2.0", id, method, ...(params !== undefined ? { params } : {}) }, timeoutMs, signal);
      if (r.status === 401 || r.status === 403) throw new McpError(`The MCP server refused the request (${r.status}); check the connector's headers or token`);
      if (!r.ok) throw Object.assign(new McpError(`The MCP server answered ${r.status} ${r.statusText}`), { status: r.status });
      const type = r.headers.get("content-type") ?? "";
      let msg: any;
      if (type.includes("text/event-stream")) {
        // Read events until the one that answers this request.
        const text = await r.text();
        for (const block of text.split(/\r?\n\r?\n/)) {
          const data = block
            .split(/\r?\n/)
            .filter((l) => l.startsWith("data:"))
            .map((l) => l.slice(5).trimStart())
            .join("\n");
          if (!data) continue;
          try {
            const m = JSON.parse(data);
            if (m.id === id) {
              msg = m;
              break;
            }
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
      await post({ jsonrpc: "2.0", method, ...(params !== undefined ? { params } : {}) }, 30_000).catch(() => {});
    },
    async close() {
      if (!session) return;
      const h = await headers();
      await fetchImpl(url, { method: "DELETE", headers: { ...h, "mcp-session-id": session } }).catch(() => {});
      session = null;
    },
  };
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

  async listTools(): Promise<McpTool[]> {
    await this.init();
    const out: McpTool[] = [];
    let cursor: string | undefined;
    for (let i = 0; i < 20; i++) {
      const r = await this.t.request("tools/list", cursor ? { cursor } : {});
      out.push(...(r?.tools ?? []));
      cursor = r?.nextCursor;
      if (!cursor) break;
    }
    return out;
  }

  async callTool(name: string, args: unknown, timeoutMs?: number, signal?: AbortSignal): Promise<McpCallResult> {
    await this.init();
    return this.t.request("tools/call", { name, arguments: args ?? {} }, timeoutMs, signal);
  }

  async close() {
    this.ready = null;
    await this.t.close();
  }
}
