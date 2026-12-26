import { timingSafeEqual } from "node:crypto";
import net from "node:net";
import type { PipeRequest, PipeResponse } from "../shared/protocol.js";
import { dispatch, type CommandTable } from "./commands.js";

/**
 * The CLI's way in: a named pipe (a Unix socket elsewhere), one JSON request per line, each carrying
 * the install token. Requests without the right token get `unauthorized` and nothing else.
 */

/** The longest request from a caller who hasn't shown a good token yet. */
const MAX_LINE = 1024 * 1024;
/** The longest one with a good token: a project's zip (25 MB at most) as text, or a tool's large input. */
const MAX_KNOWN = 40 * 1024 * 1024;
/** How a request from `ns` or the bridge starts, so its token is read before the rest of it has come. */
const HEAD = /^\s*\{"id":\d+,"(token|bridge)":"([\w-]{1,200})"/;

export function tokensMatch(given: unknown, expected: string): boolean {
  if (typeof given !== "string") return false;
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Requests from an AI run's MCP bridge, which carry a per-run bridge token instead of the install token. */
export type BridgeHandler = (token: unknown, op: string, args: any) => Promise<unknown>;

export function startPipeServer(pipe: string, token: string, table: () => CommandTable, bridge?: BridgeHandler, isBridge: (token: string) => boolean = () => false): Promise<net.Server> {
  const server = net.createServer((sock) => {
    /** What has come of the line that isn't finished, in the parts it came in. */
    let parts: string[] = [];
    let size = 0;
    let max = 0;
    let refused = false;
    sock.setEncoding("utf8");
    sock.on("error", () => sock.destroy());
    sock.on("data", (chunk: string) => {
      if (refused) return;
      for (let rest = chunk; rest; ) {
        const nl = rest.indexOf("\n");
        parts.push(nl < 0 ? rest : rest.slice(0, nl));
        size += parts.at(-1)!.length;
        if (size > MAX_LINE) {
          if (!max) {
            const m = HEAD.exec(parts.join("").slice(0, 400));
            max = m && (m[1] === "token" ? tokensMatch(m[2], token) : isBridge(m[2]!)) ? MAX_KNOWN : MAX_LINE;
          }
          if (size > max) {
            refused = true;
            parts = [];
            send({ id: 1, ok: false, error: { code: "too_large", message: `That's too large to send to Night Shift (over ${Math.round(max / 1024 / 1024)} MB).` } });
            sock.end();
            // The rest of it is read and dropped, so the caller sees the answer and not a broken pipe.
            setTimeout(() => sock.destroy(), 5000).unref();
            return;
          }
        }
        if (nl < 0) return;
        const line = parts.join("");
        parts = [];
        size = max = 0;
        rest = rest.slice(nl + 1);
        if (line.trim()) handle(line).catch((e) => send({ id: -1, ok: false, error: { code: "failed", message: (e as Error).message } }));
      }
    });
    const send = (r: PipeResponse) => {
      if (!sock.destroyed) sock.write(JSON.stringify(r) + "\n");
    };
    async function handle(line: string) {
      let req: PipeRequest;
      try {
        req = JSON.parse(line) as PipeRequest;
      } catch {
        return send({ id: -1, ok: false, error: { code: "bad_request", message: "Not JSON." } });
      }
      if (!req || typeof req !== "object") return send({ id: -1, ok: false, error: { code: "bad_request", message: "Not a request." } });
      const id = typeof req.id === "number" ? req.id : -1;
      const b = (req as { bridge?: unknown }).bridge;
      if (b !== undefined) {
        if (!bridge) return send({ id, ok: false, error: { code: "unauthorized", message: "No bridge." } });
        try {
          return send({ id, ok: true, result: await bridge(b, String(req.cmd), req.args) });
        } catch (e) {
          return send({ id, ok: false, error: { code: "failed", message: (e as Error).message } });
        }
      }
      if (!tokensMatch(req.token, token)) return send({ id, ok: false, error: { code: "unauthorized", message: "Wrong or missing install token." } });
      if (typeof req.cmd !== "string") return send({ id, ok: false, error: { code: "bad_request", message: "No command." } });
      send({ id, ...(await dispatch(table(), req.cmd, req.args, { origin: "cli" })) });
    }
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(pipe, () => {
      server.off("error", reject);
      resolve(server);
    });
  });
}
