import fs from "node:fs";
import net from "node:net";
import { files } from "../shared/home.js";
import type { CallResult, PipeRequest, PipeResponse } from "../shared/protocol.js";

/** Thrown when nothing is listening on the pipe: Night Shift isn't running. */
export class NotRunning extends Error {}

export function readToken(home: string): string | null {
  try {
    return fs.readFileSync(files.token(home), "utf8").trim() || null;
  } catch {
    return null;
  }
}

/** One request over the pipe. */
export function callPipe(pipe: string, token: string, cmd: string, args?: unknown, timeoutMs = 15_000): Promise<CallResult> {
  return new Promise((resolve, reject) => {
    const sock = net.connect(pipe);
    let buf = "";
    const timer = setTimeout(() => {
      sock.destroy();
      reject(new Error("Night Shift didn't answer in time."));
    }, timeoutMs);
    sock.setEncoding("utf8");
    sock.on("connect", () => {
      const req: PipeRequest = { id: 1, token, cmd, args };
      sock.write(JSON.stringify(req) + "\n");
    });
    sock.on("data", (d: string) => {
      buf += d;
      const nl = buf.indexOf("\n");
      if (nl < 0) return;
      clearTimeout(timer);
      sock.end();
      try {
        const r = JSON.parse(buf.slice(0, nl)) as PipeResponse;
        resolve(r.ok ? { ok: true, result: r.result } : { ok: false, error: r.error });
      } catch (e) {
        reject(e);
      }
    });
    // It quit, or stopped listening to us: don't wait out the time limit. (After an answer this does nothing.)
    sock.on("close", () => {
      clearTimeout(timer);
      reject(new Error("Night Shift closed the connection before it answered."));
    });
    sock.on("error", (e: NodeJS.ErrnoException) => {
      clearTimeout(timer);
      if (e.code === "ENOENT" || e.code === "ECONNREFUSED") reject(new NotRunning("Night Shift isn't running."));
      else reject(e);
    });
  });
}
