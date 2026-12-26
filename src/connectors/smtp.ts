import { outageOf } from "../core/step-errors.js";
import { randomUUID } from "node:crypto";
import net from "node:net";
import tls from "node:tls";

/**
 * A small SMTP client: enough to send a plain-text notice through a mail server (Gmail, Outlook,
 * a company relay). Implicit TLS (port 465), STARTTLS (587) or plain (a local relay only),
 * AUTH PLAIN or LOGIN. The body is base64, so no line in it can end the message early.
 */

export type Security = "tls" | "starttls" | "none";

export interface Mail {
  host: string;
  port: number;
  security: Security;
  username?: string;
  password?: string;
  from: string;
  to: string[];
  subject: string;
  text: string;
  timeoutMs?: number;
  /** Tests only: accept a self-signed certificate. */
  insecureTls?: boolean;
}

const ADDRESS = /^[^\s<>@,;:"()[\]\\]+@[^\s<>@,;:"()[\]\\]+$/;

/** Checks an address and strips anything that could start a new header or command. */
export function cleanAddress(a: string): string {
  const s = String(a ?? "").replace(/[\r\n]/g, "").trim();
  if (!ADDRESS.test(s)) throw new Error(`"${s.slice(0, 80)}" isn't an email address`);
  return s;
}

/** A header value on one line; non-ASCII is encoded (RFC 2047). */
function headerText(s: string): string {
  const one = s.replace(/[\r\n]+/g, " ").trim();
  // eslint-disable-next-line no-control-regex
  return /^[\x20-\x7e]*$/.test(one) ? one : `=?UTF-8?B?${Buffer.from(one, "utf8").toString("base64")}?=`;
}

export function buildMessage(m: Pick<Mail, "from" | "to" | "subject" | "text">, now = new Date()): string {
  const from = cleanAddress(m.from);
  const to = m.to.map(cleanAddress);
  const body = Buffer.from(m.text.replace(/\r?\n/g, "\r\n"), "utf8").toString("base64").replace(/.{1,76}/g, "$&\r\n");
  const domain = from.split("@")[1];
  return [
    `From: ${from}`,
    `To: ${to.join(", ")}`,
    `Subject: ${headerText(m.subject)}`,
    `Date: ${now.toUTCString().replace("GMT", "+0000")}`,
    `Message-ID: <${randomUUID()}@${domain}>`,
    "MIME-Version: 1.0",
    "Content-Type: text/plain; charset=utf-8",
    "Content-Transfer-Encoding: base64",
    "X-Mailer: Night Shift",
    "",
    body,
  ].join("\r\n");
}

/** One conversation with a mail server. (Exported for tests.) */
export class Conn {
  private buf = "";
  private lines: string[] = [];
  private waiting: { resolve(r: Reply): void; reject(e: Error): void } | null = null;
  private failed: Error | null = null;
  private sock!: net.Socket;

  constructor(
    sock: net.Socket,
    private readonly timeoutMs: number,
  ) {
    this.attach(sock);
  }

  attach(sock: net.Socket) {
    this.sock = sock;
    sock.setEncoding("utf8");
    sock.setTimeout(this.timeoutMs, () => this.fail(new Error("The mail server stopped answering")));
    sock.on("data", (d: string) => {
      this.buf += d;
      let i: number;
      while ((i = this.buf.indexOf("\n")) >= 0) {
        this.lines.push(this.buf.slice(0, i).replace(/\r$/, ""));
        this.buf = this.buf.slice(i + 1);
      }
      this.pump();
    });
    sock.on("error", (e) => this.fail(e));
    sock.on("close", () => this.fail(new Error("The mail server closed the connection")));
  }

  get socket() {
    return this.sock;
  }

  /** Stops reading from the current socket (before a TLS upgrade takes it over). */
  detach() {
    this.sock.removeAllListeners("data");
    this.sock.removeAllListeners("error");
    this.sock.removeAllListeners("close");
    this.sock.setTimeout(0);
    // Anything already received came before the encryption, so whoever is on the line may have added it.
    this.buf = "";
    this.lines = [];
  }

  private fail(e: Error) {
    this.failed ??= e;
    const w = this.waiting;
    this.waiting = null;
    w?.reject(this.failed);
  }

  private pump() {
    if (!this.waiting) return;
    // A reply is lines "250-..." ending with "250 ...".
    const end = this.lines.findIndex((l) => /^\d{3}(?: |$)/.test(l));
    if (end < 0) return;
    const got = this.lines.splice(0, end + 1);
    const code = Number(got.at(-1)!.slice(0, 3));
    const w = this.waiting;
    this.waiting = null;
    w.resolve({ code, lines: got.map((l) => l.slice(4)) });
  }

  read(): Promise<Reply> {
    if (this.failed) return Promise.reject(this.failed);
    return new Promise((resolve, reject) => {
      this.waiting = { resolve, reject };
      this.pump();
    });
  }

  async cmd(line: string, ok: number[], what = line.split(" ")[0]!): Promise<Reply> {
    this.sock.write(`${line}\r\n`);
    return expect(await this.read(), ok, what);
  }

  close() {
    this.sock.end();
    this.sock.destroy();
  }
}

interface Reply {
  code: number;
  lines: string[];
}

function expect(r: Reply, ok: number[], what: string): Reply {
  if (!ok.includes(r.code)) throw new Error(`The mail server refused ${what}: ${r.code} ${r.lines.join(" ").slice(0, 300)}`);
  return r;
}

function isLocal(host: string) {
  return host === "localhost" || host === "127.0.0.1" || host === "::1";
}

function connect(m: Mail, timeoutMs: number): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    const s =
      m.security === "tls"
        ? tls.connect({ host: m.host, port: m.port, servername: net.isIP(m.host) ? undefined : m.host, rejectUnauthorized: !m.insecureTls }, () => resolve(s))
        : net.connect({ host: m.host, port: m.port }, () => resolve(s));
    s.setTimeout(timeoutMs, () => {
      s.destroy();
      reject(Object.assign(new Error(`Couldn't reach ${m.host}:${m.port}`), { status: 503 }));
    });
    s.once("error", reject);
  });
}

function upgrade(sock: net.Socket, m: Mail, timeoutMs: number): Promise<tls.TLSSocket> {
  return new Promise((resolve, reject) => {
    const t = tls.connect({ socket: sock, servername: net.isIP(m.host) ? undefined : m.host, rejectUnauthorized: !m.insecureTls }, () => (clearTimeout(timer), resolve(t)));
    const stop = (e: Error) => {
      clearTimeout(timer);
      reject(e);
      t.destroy();
      sock.destroy();
    };
    const timer = setTimeout(() => stop(new Error("The mail server stopped answering")), timeoutMs);
    t.once("error", stop);
    sock.once("close", () => stop(new Error("The mail server closed the connection")));
  });
}

/** Sends one plain-text message. Returns who the server accepted it for. */
export async function sendMail(m: Mail): Promise<{ accepted: string[] }> {
  const timeoutMs = m.timeoutMs ?? 30_000;
  const from = cleanAddress(m.from);
  const to = m.to.map(cleanAddress);
  if (!to.length) throw new Error("No one to send to");
  const message = buildMessage({ ...m, from, to });
  const c = new Conn(await connect(m, timeoutMs), timeoutMs);
  // Whether the message itself went out: from there on, a lost connection may mean it was delivered.
  let sent = false;
  let answered = false;
  try {
    expect(await c.read(), [220], "the connection");
    let ehlo = await c.cmd("EHLO night-shift.localhost", [250], "EHLO");
    let secure = m.security === "tls";
    if (m.security === "starttls") {
      if (!ehlo.lines.some((l) => /^STARTTLS\b/i.test(l))) throw new Error(`${m.host} doesn't offer STARTTLS`);
      await c.cmd("STARTTLS", [220]);
      c.detach();
      c.attach(await upgrade(c.socket, m, timeoutMs));
      secure = true;
      ehlo = await c.cmd("EHLO night-shift.localhost", [250], "EHLO");
    }
    if (m.username) {
      if (!secure && !isLocal(m.host)) throw new Error("Won't send a password over an unencrypted connection; use tls or starttls");
      const auth = ehlo.lines.find((l) => /^AUTH\b/i.test(l))?.toUpperCase() ?? "";
      const pass = m.password ?? "";
      if (/\bPLAIN\b/.test(auth) || !/\bLOGIN\b/.test(auth)) {
        await c.cmd(`AUTH PLAIN ${Buffer.from(`\0${m.username}\0${pass}`, "utf8").toString("base64")}`, [235], "the sign-in");
      } else {
        await c.cmd("AUTH LOGIN", [334], "the sign-in");
        await c.cmd(Buffer.from(m.username, "utf8").toString("base64"), [334], "the sign-in");
        await c.cmd(Buffer.from(pass, "utf8").toString("base64"), [235], "the sign-in");
      }
    }
    await c.cmd(`MAIL FROM:<${from}>`, [250], "the sender");
    const accepted: string[] = [];
    for (const r of to) {
      await c.cmd(`RCPT TO:<${r}>`, [250, 251], `the recipient ${r}`);
      accepted.push(r);
    }
    await c.cmd("DATA", [354]);
    // Dot-stuffing: base64 lines never start with ".", but headers are checked anyway.
    sent = true;
    c.socket.write(`${message.replace(/\r\n\./g, "\r\n..")}\r\n.\r\n`);
    const said = await c.read();
    answered = true;
    expect(said, [250], "the message");
    await c.cmd("QUIT", [221]).catch(() => undefined);
    return { accepted };
  } catch (e) {
    // 504: it may have been delivered. 503: it wasn't, the server went quiet first (step-errors.ts reads the status).
    const lost = sent ? !answered : outageOf(e) === "no-answer" || (e as Error).message.startsWith("The mail server ");
    throw lost ? Object.assign(e as Error, { status: sent ? 504 : 503 }) : e;
  } finally {
    c.close();
  }
}
