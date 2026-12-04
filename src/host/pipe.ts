import { timingSafeEqual } from "node:crypto";
import net from "node:net";
import type { PipeRequest, PipeResponse } from "../shared/protocol.js";
import { dispatch, type CommandTable } from "./commands.js";

/**
 * The CLI's way in: a named pipe (a Unix socket elsewhere), one JSON request per line, each carrying
 * the install token. Requests without the right token get `unauthorized` and nothing else.
 */

const MAX_LINE = 1024 * 1024;

export function tokensMatch(given: unknown, expected: string): boolean {
  if (typeof given !== "string") return false;
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Requests from an AI run's MCP bridge, which carry a per-run bridge token instead of the install token. */
export type BridgeHandler = (token: unknown, op: string, args: any) => Promise<unknown>;

export function startPipeServer(pipe: string, token: string, table: () => CommandTable, bridge?: BridgeHandler): Promise<net.Server> {
  const server = net.createServer((sock) => {
    let buf = "";
    sock.setEncoding("utf8");
    sock.on("error", () => sock.destroy());
    sock.on("data", (chunk: string) => {
      buf += chunk;
      if (buf.length > MAX_LINE) return sock.destroy();
      let nl: number;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + 1);
        if (line.trim()) void handle(line);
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
