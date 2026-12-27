import { createHash } from "node:crypto";
import type http from "node:http";
import type { Duplex } from "node:stream";

const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

/** A minimal WebSocket server end: handshake, text frames out, masked text frames in. */
export function wsAccept(req: http.IncomingMessage, socket: Duplex, onText: (t: string) => void) {
  const accept = createHash("sha1").update(`${req.headers["sec-websocket-key"]}${WS_GUID}`).digest("base64");
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
  let buf = Buffer.alloc(0);
  socket.on("data", (d: Buffer) => {
    buf = Buffer.concat([buf, d]);
    while (buf.length >= 2) {
      const op = buf[0]! & 0x0f;
      let len = buf[1]! & 0x7f;
      let off = 2;
      if (len === 126) ((len = buf.readUInt16BE(2)), (off = 4));
      const masked = (buf[1]! & 0x80) !== 0;
      const need = off + (masked ? 4 : 0) + len;
      if (buf.length < need) return;
      const mask = masked ? buf.subarray(off, off + 4) : null;
      const payload = Buffer.from(buf.subarray(off + (masked ? 4 : 0), need));
      if (mask) for (let i = 0; i < payload.length; i++) payload[i]! ^= mask[i % 4]!;
      buf = buf.subarray(need);
      if (op === 1) onText(payload.toString("utf8"));
      if (op === 8) socket.end();
    }
  });
  return {
    send(t: string) {
      const p = Buffer.from(t, "utf8");
      const head = p.length < 126 ? Buffer.from([0x81, p.length]) : Buffer.from([0x81, 126, p.length >> 8, p.length & 0xff]);
      socket.write(Buffer.concat([head, p]));
    },
    /** Closes it with a code, as a server does. */
    close(code: number) {
      socket.end(Buffer.from([0x88, 2, code >> 8, code & 0xff]));
    },
    /** Cuts the line without a word. */
    cut: () => void socket.destroy(),
  };
}
