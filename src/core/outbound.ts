import dns from "node:dns";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import { Readable, Transform, type Duplex } from "node:stream";
import zlib from "node:zlib";
import { isPrivateAddress } from "./private-address.js";
import { cant } from "./step-errors.js";

/**
 * Web requests to addresses somebody else may have picked: a page an AI step reads, a web address in
 * a setting, where a service redirects to. Unlike `fetch`:
 *
 * - it looks the name up itself, refuses this PC and private networks when any address of the name is
 *   one (`allowPrivate` allows them), and connects to an address it checked, so a name that answers
 *   differently the second time gains nothing;
 * - it checks every redirect the same way, and sends another site only the headers that say what is
 *   asked for: a key in a header of its own (`x-api-key`) stays behind like Authorization does;
 * - it can give up on an answer that is too big while it is read.
 *
 * What comes back is a `Response`, and an aborted `signal` throws its reason, as with `fetch`.
 */

export interface OutboundInit {
  method?: string;
  headers?: HeadersInit;
  body?: string | Uint8Array | null;
  signal?: AbortSignal;
  /** Allows addresses on this PC and private networks. Only for an address the owner set. A function is asked for each hop. */
  allowPrivate?: boolean | ((url: URL) => boolean);
  /** Redirects followed (default 5). With 0 a redirect is an error. */
  maxRedirects?: number;
  /** Called for the address and for each redirect before anything is sent; throws to refuse it. */
  check?(url: URL): void | Promise<void>;
  /** Bytes of the answer (unpacked) after which reading it fails. No limit when left out. */
  maxBytes?: number;
  /** Looks a name up, for tests (default: the system's). */
  lookup?: Lookup;
}

export type Lookup = (host: string) => Promise<{ address: string; family: number }[]>;
const systemLookup: Lookup = (host) => dns.promises.lookup(host, { all: true });

/** Headers another site may get after a redirect. */
const PLAIN = new Set(["accept", "accept-language", "accept-encoding", "content-type", "user-agent"]);
const NO_BODY = new Set([204, 205, 304]);

/** A name or address as it's compared: lower case, without an IPv6 address's brackets or the dot a full name may end in (`localhost.`). */
export const plainHost = (hostname: string) => hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.+$/, "");

/** Whether a host is this PC or on a private network, as far as its name says. What a public name leads to is only known by looking it up. */
export function isPrivateHost(hostname: string): boolean {
  const h = plainHost(hostname);
  if (net.isIP(h.replace(/%.*$/, ""))) return isPrivateAddress(h);
  return h === "localhost" || /\.(localhost|local|internal)$/.test(h) || !h.includes(".");
}

const refused = (host: string) => cant(`${host} is on this machine or a private network, so it isn't used`);

export async function outbound(url: string | URL, init: OutboundInit = {}): Promise<Response> {
  let u = new URL(url);
  let method = (init.method ?? "GET").toUpperCase();
  let body = init.body == null ? undefined : typeof init.body === "string" ? Buffer.from(init.body, "utf8") : init.body;
  const headers = new Headers(init.headers);
  for (const [k, v] of [["accept", "*/*"], ["user-agent", "night-shift"], ["accept-encoding", "gzip, deflate, br"]] as const) if (!headers.has(k)) headers.set(k, v);
  for (let hops = 0; ; hops++) {
    if (u.protocol !== "https:" && u.protocol !== "http:") throw cant("Only http and https addresses can be used");
    if (u.username || u.password) throw cant("A web address can't have a name and password in it");
    await init.check?.(u);
    const open = typeof init.allowPrivate === "function" ? init.allowPrivate(u) : !!init.allowPrivate;
    if (!open && isPrivateHost(u.hostname)) throw refused(u.hostname);
    const r = await send(u, method, headers, body, open, init);
    const to = r.statusCode! >= 300 && r.statusCode! < 400 ? r.headers.location : undefined;
    if (!to || r.statusCode === 304 || r.statusCode === 300) return response(u, method, r, init);
    r.destroy();
    if (hops >= (init.maxRedirects ?? 5)) throw cant(`${u.host} redirects too many times`);
    const next = new URL(to, u);
    if (next.origin !== u.origin) for (const k of [...headers.keys()]) if (!PLAIN.has(k)) headers.delete(k);
    if ((r.statusCode === 303 && method !== "HEAD") || ((r.statusCode === 301 || r.statusCode === 302) && method === "POST")) {
      method = "GET";
      body = undefined;
      headers.delete("content-type");
    }
    u = next;
  }
}

function send(u: URL, method: string, headers: Headers, body: Uint8Array | undefined, open: boolean, init: OutboundInit): Promise<http.IncomingMessage> {
  const { signal } = init;
  const find = init.lookup ?? systemLookup;
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const h = Object.fromEntries(headers.entries());
    if (body) h["content-length"] = String(body.length);
    const req = (u.protocol === "https:" ? https : http).request(u, {
      method,
      headers: h,
      // A connection of its own: one kept open for a call that allows private addresses would skip the look-up below.
      agent: false,
      ...(signal ? { signal } : {}),
      // Not called for an address (checked by `outbound`). What it gives is what is connected to.
      lookup: ((host: string, o: dns.LookupOptions, done: (e: Error | null, a?: unknown, family?: number) => void) => {
        find(host).then(
          (all) => {
            if (!all.length) return done(Object.assign(new Error(`${host} has no address`), { code: "ENOTFOUND" }));
            if (!open && all.some((a) => isPrivateAddress(a.address))) return done(refused(host));
            const want = o.family === 4 || o.family === 6 ? all.filter((a) => a.family === o.family) : all;
            const list = want.length ? want : all;
            if (o.all) done(null, list);
            else done(null, list[0]!.address, list[0]!.family);
          },
          (e: Error) => done(e),
        );
      }) as net.LookupFunction,
    });
    req.on("error", (e) => reject(signal?.aborted ? signal.reason : e));
    req.on("response", resolve);
    req.end(body);
  });
}

/** The answer as a `Response`, unpacked, and cut off when it is over the limit or the call is stopped. */
function response(u: URL, method: string, r: http.IncomingMessage, init: OutboundInit): Response {
  const headers = new Headers();
  for (let i = 0; i < r.rawHeaders.length; i += 2) headers.append(r.rawHeaders[i]!, r.rawHeaders[i + 1]!);
  const status = r.statusCode!;
  let body: ReadableStream<Uint8Array> | null = null;
  if (method === "HEAD" || NO_BODY.has(status)) r.resume();
  else {
    const steps: Duplex[] = [];
    const packed = (r.headers["content-encoding"] ?? "").trim().toLowerCase();
    if (packed === "gzip" || packed === "x-gzip") steps.push(zlib.createGunzip());
    else if (packed === "deflate") steps.push(zlib.createInflate());
    else if (packed === "br") steps.push(zlib.createBrotliDecompress());
    if (steps.length) for (const k of ["content-encoding", "content-length"]) headers.delete(k);
    let size = 0;
    steps.push(
      new Transform({
        transform(part: Buffer, _e, done) {
          size += part.length;
          if (init.maxBytes !== undefined && size > init.maxBytes) done(cant(`The answer from ${u.host} is over ${Math.round((init.maxBytes / 1024 / 1024) * 10) / 10} MB`));
          else done(null, part);
        },
      }),
    );
    const last = steps.at(-1)!;
    // An error anywhere ends them all, and the reader sees that error (a stopped call: its reason).
    const all = [r, ...steps];
    const end = (e: Error) => {
      for (const s of all) if (s !== last) s.destroy();
      last.destroy(init.signal?.aborted ? (init.signal.reason as Error) : e);
    };
    for (const s of all) s.on("error", end);
    r.on("aborted", () => end(Object.assign(new Error(`${u.host} ended its answer early`), { code: "ECONNRESET" })));
    last.on("close", () => r.destroy());
    let from: Readable = r;
    for (const s of steps) from = from.pipe(s);
    body = Readable.toWeb(last) as ReadableStream<Uint8Array>;
  }
  const res = new Response(body, { status, statusText: r.statusMessage ?? "", headers });
  Object.defineProperty(res, "url", { value: u.href });
  return res;
}

/** The start of an answer as text: at most `bytes` of it. The rest isn't downloaded. */
export async function readStart(r: Response, bytes: number): Promise<{ text: string; cut: boolean }> {
  const parts: Uint8Array[] = [];
  let size = 0;
  let cut = false;
  for await (const part of (r.body ?? []) as AsyncIterable<Uint8Array>) {
    parts.push(part.subarray(0, bytes - size));
    size += part.length;
    if (size > bytes) {
      cut = true;
      break;
    }
  }
  return { text: new TextDecoder().decode(Buffer.concat(parts)), cut };
}
