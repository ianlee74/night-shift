import net from "node:net";

/** One bridge request over the pipe, authorised by the run's bridge token. */
export function callBridge(pipe: string, token: string, op: "list" | "call", args?: unknown, timeoutMs = 10 * 60_000): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const sock = net.connect(pipe);
    let buf = "";
    const timer = setTimeout(() => {
      sock.destroy();
      reject(new Error("Night Shift didn't answer in time."));
    }, timeoutMs);
    sock.setEncoding("utf8");
    sock.on("connect", () => sock.write(JSON.stringify({ id: 1, bridge: token, cmd: op, args }) + "\n"));
    sock.on("data", (d: string) => {
      buf += d;
      const nl = buf.indexOf("\n");
      if (nl < 0) return;
      clearTimeout(timer);
      sock.end();
      try {
        const r = JSON.parse(buf.slice(0, nl)) as { ok: boolean; result?: unknown; error?: { message: string } };
        if (r.ok) resolve(r.result);
        else reject(new Error(r.error?.message ?? "failed"));
      } catch (e) {
        reject(e);
      }
    });
    // It quit, or stopped listening to us: don't wait out the time limit. (After an answer this does nothing.)
    sock.on("close", () => {
      clearTimeout(timer);
      reject(new Error("Night Shift closed the connection before it answered."));
    });
    sock.on("error", (e) => {
      clearTimeout(timer);
      reject(new Error(`Can't reach Night Shift: ${e.message}`));
    });
  });
}
