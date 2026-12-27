import http from "node:http";
import type { AddressInfo } from "node:net";
import { idAt } from "../../src/connectors/discord.js";
import { wsAccept } from "./fake-ws.js";

/** A local server that answers like the parts of Discord's API the connector uses: one server, one channel that is written in, one bot, and the Gateway when `gateway` is on. */

export const BOT = { id: "400000000000000001", username: "NightShift", bot: true };
export const CHANNEL = "300000000000000001";
export const GUILD = "500000000000000001";
/** A role the bot has. */
export const ROLE = "500000000000000002";
const ANN = { id: "600000000000000001", username: "ann", global_name: "Ann" };

let n = 0;
/** A message id for a time, unlike any other. */
export const idFor = (ms: number) => String(idAt(ms) + BigInt(++n % 4096));

export class FakeDiscord {
  url = "";
  messages: any[] = [];
  posts: any[] = [];
  /** The bot's reactions, as `message id emoji`; and everything done with them, and the posts, in order. */
  reactions = new Set<string>();
  log: string[] = [];
  /** The bot isn't allowed to add reactions. */
  noReactions = false;
  headers: http.IncomingHttpHeaders[] = [];
  guilds: { id: string; name: string; permissions: string }[] = [{ id: GUILD, name: "Acme", permissions: String((1n << 10n) | (1n << 11n) | (1n << 16n)) }];
  /** More channels in the server that the bot can view (Discord leaves the others out), beside the one and a voice channel of the same name. */
  more: { id: string; name: string; type: number; permission_overwrites?: object[] }[] = [];
  /** Channels (by id) it no longer lets the bot into. */
  closed = new Set<string>();
  /** Message pages read. */
  reads = 0;
  /** How many of the next calls are refused with a rate limit. */
  limitNext = 0;
  /** Live updates: off, Discord has no Gateway to give. */
  gateway = false;
  /** Every sign-in to the Gateway, and the open connections. */
  signIns: any[] = [];
  lines = new Set<ReturnType<typeof wsAccept>>();
  heartbeatMs = 60_000;
  /** How many heartbeats came, and whether they're answered. */
  beats = 0;
  deaf = false;
  /** Refuses the next sign-ins with this close code. */
  refuse = 0;
  startsLeft = 1000;
  private server!: http.Server;

  static async start() {
    const d = new FakeDiscord();
    d.server = http.createServer((req, res) => {
      let raw = "";
      req.on("data", (c) => (raw += c));
      req.on("end", () => d.answer(req, res, raw));
    });
    d.server.on("upgrade", (req, socket) => {
      socket.on("error", () => {});
      const line = wsAccept(req, socket, (t) => {
        const m = JSON.parse(t);
        if (m.op === 1) {
          d.beats++;
          if (!d.deaf) line.send(JSON.stringify({ op: 11 }));
        }
        if (m.op !== 2) return;
        d.signIns.push(m.d);
        if (d.refuse) return line.close(d.refuse);
        d.lines.add(line);
        line.send(JSON.stringify({ op: 0, s: 1, t: "READY", d: { user: BOT, session_id: "s" } }));
      });
      socket.on("close", () => d.lines.delete(line));
      line.send(JSON.stringify({ op: 10, d: { heartbeat_interval: d.heartbeatMs } }));
    });
    await new Promise<void>((r) => d.server.listen(0, "127.0.0.1", r));
    d.url = `http://127.0.0.1:${(d.server.address() as AddressInfo).port}`;
    return d;
  }
  close() {
    for (const l of this.lines) l.cut();
    return new Promise((r) => (this.server.closeAllConnections(), this.server.close(r)));
  }

  /** Someone (Ann, unless said) writes in the channel. */
  say(content: string, o: { id?: string; author?: object; mentions?: object[]; mention_roles?: string[]; type?: number; webhook_id?: string; reply?: string } = {}) {
    const m = {
      id: o.id ?? idFor(Date.now()),
      type: o.type ?? 0,
      content,
      author: o.author ?? ANN,
      mentions: o.mentions ?? [],
      mention_roles: o.mention_roles ?? [],
      timestamp: new Date().toISOString(),
      ...(o.webhook_id ? { webhook_id: o.webhook_id } : {}),
      ...(o.reply ? { message_reference: { message_id: o.reply }, referenced_message: this.messages.find((x) => x.id === o.reply) ?? null } : {}),
    };
    this.messages.push(m);
    this.tell({ op: 0, s: 2, t: "MESSAGE_CREATE", d: { ...m, channel_id: CHANNEL, guild_id: GUILD } });
    return m;
  }

  /** Sends something to every open Gateway connection. */
  tell(what: object) {
    for (const l of this.lines) l.send(JSON.stringify(what));
  }

  private answer(req: http.IncomingMessage, res: http.ServerResponse, raw: string) {
    this.headers.push(req.headers);
    const url = new URL(req.url!, "http://x");
    const json = (o: unknown, status = 200, headers = {}) => (res.writeHead(status, { "content-type": "application/json", ...headers }), res.end(JSON.stringify(o)));
    if (req.headers.authorization !== "Bot tok") return json({ message: "401: Unauthorized", code: 0 }, 401);
    if (this.limitNext-- > 0) return json({ message: "You are being rate limited.", retry_after: 0.01, global: false }, 429, { "retry-after": "0" });
    const route = `${req.method} ${url.pathname}`;
    if (route === "GET /users/@me") return json(BOT);
    if (route === "GET /gateway/bot" && this.gateway) return json({ url: this.url.replace("http", "ws"), shards: 1, session_start_limit: { total: 1000, remaining: this.startsLeft, reset_after: 3600_000, max_concurrency: 1 } });
    if (route === "GET /users/@me/guilds") return json(this.guilds);
    if (route === `GET /guilds/${GUILD}/channels`) return json([{ id: "300000000000000009", name: "night-shift", type: 2 }, { id: CHANNEL, name: "night-shift", type: 0 }, ...this.more]);
    if (route === `GET /guilds/${GUILD}/members/${BOT.id}`) return json({ roles: [ROLE] });
    if (route === `GET /guilds/${GUILD}/roles`) return json([{ id: GUILD, name: "@everyone" }, { id: "500000000000000003", name: "NightShift" }, { id: ROLE, name: "NightShift", managed: true, tags: { bot_id: BOT.id } }]);
    const channel = /^\/channels\/(\d+)/.exec(url.pathname)?.[1];
    if (channel && this.closed.has(channel)) return json({ message: "Missing Access", code: 50001 }, 403);
    const other = this.more.find((c) => c.id === channel);
    if (other && route === `GET /channels/${channel}`) return json({ ...other, guild_id: GUILD });
    if (other && route === `GET /channels/${channel}/messages`) return json([]);
    if (route === `GET /channels/${CHANNEL}`) return json({ id: CHANNEL, guild_id: GUILD });
    if (route === `GET /channels/${CHANNEL}/messages`) {
      this.reads++;
      const before = url.searchParams.get("before");
      const newest = [...this.messages].sort((a, b) => (BigInt(a.id) < BigInt(b.id) ? 1 : -1)).filter((m) => !before || BigInt(m.id) < BigInt(before));
      return json(newest.slice(0, Number(url.searchParams.get("limit") ?? 50)));
    }
    if (route === `POST /channels/${CHANNEL}/messages`) {
      const body = JSON.parse(raw);
      this.posts.push(body);
      this.log.push("post");
      return json(this.say(body.content, { author: BOT, type: 19, reply: body.message_reference?.message_id }));
    }
    const react = new RegExp(`^(PUT|DELETE) /channels/${CHANNEL}/messages/(\\d+)/reactions/([^/]+)/@me$`).exec(route);
    if (react) {
      const key = `${react[2]} ${decodeURIComponent(react[3]!)}`;
      if (!this.messages.some((m) => m.id === react[2])) return json({ message: "Unknown Message", code: 10008 }, 404);
      if (react[1] === "PUT" && this.noReactions) return json({ message: "Missing Permissions", code: 50013 }, 403);
      if (react[1] === "DELETE" && !this.reactions.has(key)) return json({ message: "Unknown Emoji", code: 10014 }, 404);
      if (react[1] === "PUT") this.reactions.add(key);
      else this.reactions.delete(key);
      this.log.push(`${react[1] === "PUT" ? "add" : "remove"} ${decodeURIComponent(react[3]!)}`);
      return res.writeHead(204), res.end();
    }
    const del = new RegExp(`^DELETE /channels/${CHANNEL}/messages/(\\d+)$`).exec(route);
    if (del) {
      const had = this.messages.length;
      this.messages = this.messages.filter((m) => m.id !== del[1]);
      return this.messages.length < had ? (res.writeHead(204), res.end()) : json({ message: "Unknown Message", code: 10008 }, 404);
    }
    json({ message: "404: Not Found", code: 0 }, 404);
  }
}
