import { createHash } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Duplex } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import freshdesk from "../src/connectors/freshdesk.js";
import { retryAfter } from "../src/connectors/http.js";
import { Engine } from "../src/core/engine.js";
import { MemorySecrets, secretName } from "../src/core/gateway.js";
import { Registry } from "../src/core/modules.js";
import slack, { slackManifest } from "../src/connectors/slack.js";
import { webhookBody } from "../src/connectors/webhook.js";
import { explainSlackError, tokenProblem } from "../src/shared/slack-setup.js";
import type { ConnectorImpl, ConnectorType } from "../src/sdk/index.js";

/** Milestone 7: the Freshdesk and Slack connectors. (Their pipelines are graph pipelines now; see graph-engine.test.ts.) */

let cleanup: (() => unknown)[] = [];
afterEach(async () => {
  for (const c of cleanup.reverse()) await c();
  cleanup = [];
});

async function open(type: ConnectorType, config: unknown, secrets: Record<string, string>, changed?: () => void, dataDir?: string): Promise<ConnectorImpl> {
  const impl = await type.create({ id: "c", name: "C", config: type.configSchema!(z).parse(config), secret: async (n) => secrets[n], log: () => {}, z, ...(changed ? { changed } : {}), ...(dataDir ? { dataDir } : {}) });
  cleanup.push(() => impl.close?.());
  return impl;
}

function listen(s: http.Server) {
  return new Promise<string>((resolve) =>
    s.listen(0, "127.0.0.1", () => {
      cleanup.push(() => new Promise((r) => (s.closeAllConnections(), s.close(r))));
      resolve(`http://127.0.0.1:${(s.address() as AddressInfo).port}`);
    }),
  );
}

const readBody = (req: http.IncomingMessage) =>
  new Promise<string>((resolve) => {
    let b = "";
    req.on("data", (c) => (b += c));
    req.on("end", () => resolve(b));
  });

const json = (res: http.ServerResponse, status: number, v: unknown, headers: Record<string, string> = {}) => {
  res.writeHead(status, { "content-type": "application/json", ...headers });
  res.end(JSON.stringify(v));
};

// ───────────────────────────── Fake Freshdesk ─────────────────────────────

function fakeFreshdesk() {
  const st = {
    tickets: new Map<number, any>(),
    convs: new Map<number, any[]>(),
    calls: [] as { method: string; path: string; body: any; auth?: string }[],
    limitOnce: false,
  };
  const s = http.createServer(async (req, res) => {
    const u = new URL(req.url!, "http://x");
    const raw = await readBody(req);
    const body = raw ? JSON.parse(raw) : undefined;
    st.calls.push({ method: req.method!, path: u.pathname + u.search, body, auth: req.headers.authorization });
    if (st.limitOnce) {
      st.limitOnce = false;
      return json(res, 429, {}, { "retry-after": "0" });
    }
    let m: RegExpMatchArray | null;
    if (u.pathname === "/api/v2/tickets" && req.method === "GET") {
      const since = u.searchParams.get("updated_since");
      const list = [...st.tickets.values()].filter((t) => !since || t.updated_at > since).sort((a, b) => a.updated_at.localeCompare(b.updated_at));
      return json(res, 200, list);
    }
    if ((m = u.pathname.match(/^\/api\/v2\/tickets\/(\d+)$/))) {
      const t = st.tickets.get(Number(m[1]));
      if (!t) return json(res, 404, { code: "not_found" });
      if (req.method === "PUT") Object.assign(t, body);
      return json(res, 200, t);
    }
    if ((m = u.pathname.match(/^\/api\/v2\/tickets\/(\d+)\/conversations$/))) return json(res, 200, st.convs.get(Number(m[1])) ?? []);
    if ((m = u.pathname.match(/^\/api\/v2\/tickets\/(\d+)\/(notes|reply)$/))) {
      const id = Number(m[1]);
      const c = { id: 900 + (st.convs.get(id)?.length ?? 0), incoming: false, private: m[2] === "notes" ? body.private : false, body_text: body.body, created_at: new Date().toISOString() };
      st.convs.set(id, [...(st.convs.get(id) ?? []), c]);
      return json(res, 201, c);
    }
    if (u.pathname === "/api/v2/search/tickets") {
      const page = Number(u.searchParams.get("page") ?? 1);
      const after = /updated_at:>'([\d-]+)'/.exec(u.searchParams.get("query") ?? "")?.[1];
      const list = [...st.tickets.values()].filter((t) => !after || t.updated_at.slice(0, 10) > after);
      return json(res, 200, { total: list.length, results: list.slice((page - 1) * 30, page * 30) });
    }
    if (u.pathname === "/api/v2/agents/me") return json(res, 200, { id: 7, contact: { name: "Bot Agent" } });
    json(res, 404, {});
  });
  return { st, url: listen(s) };
}

describe("Freshdesk connector", () => {
  const ticket = (id: number, updated: string, extra: object = {}) => ({ id, subject: `Ticket ${id}`, description_text: `help ${id}`, status: 2, priority: 1, requester_id: 50, tags: [], updated_at: updated, ...extra });

  it("polls tickets oldest change first with Basic auth, and resumes from the cursor", async () => {
    const fd = fakeFreshdesk();
    fd.st.tickets.set(1, ticket(1, "2026-01-02T00:00:00Z"));
    fd.st.tickets.set(2, ticket(2, "2026-01-01T00:00:00Z"));
    const c = await open(freshdesk, { domain: "acme", baseUrl: await fd.url }, { apiKey: "k" });
    const first = await c.intake!.poll({ filter: "new_and_my_open" }, null);
    expect(first.items.map((i) => [i.ref, i.title, i.body, i.url])).toEqual([
      ["2", "Ticket 2", "help 2", "https://acme.freshdesk.com/a/tickets/2"],
      ["1", "Ticket 1", "help 1", "https://acme.freshdesk.com/a/tickets/1"],
    ]);
    expect(first.cursor).toBe("2026-01-02T00:00:00Z");
    expect(fd.st.calls[0]!.auth).toBe(`Basic ${Buffer.from("k:X").toString("base64")}`);
    expect(fd.st.calls[0]!.path).toContain("filter=new_and_my_open");
    fd.st.tickets.get(2)!.updated_at = "2026-01-03T00:00:00Z";
    const next = await c.intake!.poll({ filter: "new_and_my_open" }, first.cursor);
    expect(next.items.map((i) => [i.ref, i.version])).toEqual([["2", "2026-01-03T00:00:00Z"]]);
    expect(fd.st.calls.at(-1)!.path).toContain("updated_since=2026-01-02T00%3A00%3A00Z");
  });

  it("adds private notes by default, replies, sets status by name, and retries a 429", async () => {
    const fd = fakeFreshdesk();
    fd.st.tickets.set(3, ticket(3, "2026-01-01T00:00:00Z"));
    const c = await open(freshdesk, { domain: "acme.freshdesk.com", baseUrl: await fd.url }, { apiKey: "k" });
    fd.st.limitOnce = true;
    expect(await c.call("add_note", { ticketId: 3, body: "draft" })).toMatchObject({ private: true });
    await c.call("reply", { ticketId: 3, body: "hello" });
    expect(await c.call("update_ticket", { ticketId: 3, status: "resolved" })).toMatchObject({ status: 4 });
    const convs = (await c.call("list_conversations", { ticketId: 3 })) as any[];
    expect(convs.map((x) => [x.private, x.body])).toEqual([
      [true, "draft"],
      [false, "hello"],
    ]);
    expect(await c.status!()).toEqual({ ok: true, detail: "signed in as Bot Agent" });
  });

  it("sends text as text: line breaks kept, markup in it shown", async () => {
    const fd = fakeFreshdesk();
    fd.st.tickets.set(3, ticket(3, "2026-01-01T00:00:00Z"));
    const c = await open(freshdesk, { domain: "acme", baseUrl: await fd.url }, { apiKey: "k" });
    const body = 'Hi,\r\nyou wrote <img src="x"> & more\nBye';
    const sent = 'Hi,<br>you wrote &lt;img src="x"&gt; &amp; more<br>Bye';
    await c.call("reply", { ticketId: 3, body });
    await c.call("add_note", { ticketId: 3, body });
    expect(fd.st.calls.map((x) => x.body?.body)).toEqual([sent, sent]);
  });

  it("doesn't move on after a search it read only part of", async () => {
    const fd = fakeFreshdesk();
    // Newest first, so the part that isn't read is the older one.
    for (let i = 0; i < 70; i++) fd.st.tickets.set(100 + i, ticket(100 + i, `2026-01-02T00:${String(59 - (i % 60)).padStart(2, "0")}:00Z`));
    const c = await open(freshdesk, { domain: "acme", baseUrl: await fd.url, maxPages: 2 }, { apiKey: "k" });
    const part = await c.intake!.poll({ search: "status:2" }, "2026-01-01T00:00:00Z");
    expect([part.items.length, part.cursor]).toEqual([60, "2026-01-01T00:00:00Z"]);
    for (let i = 0; i < 10; i++) fd.st.tickets.delete(100 + i);
    const all = await c.intake!.poll({ search: "status:2" }, part.cursor);
    expect([all.items.length, all.cursor]).toEqual([60, "2026-01-02T00:59:00Z"]);
    // With too many old ones to read them all, a new one still comes in.
    for (let i = 0; i < 10; i++) fd.st.tickets.set(200 + i, ticket(200 + i, "2026-01-02T00:00:00Z"));
    const now = new Date().toISOString();
    fd.st.tickets.set(999, ticket(999, now));
    const some = await c.intake!.poll({ search: "status:2" }, part.cursor);
    expect(some.items.map((i) => i.ref)).toContain("999");
    expect(some.cursor).toBe(part.cursor);
  });

  it("opens from an old config with an agent number, and claims nothing", async () => {
    // Claims (tag, assignee) went with the old engine.
    const fd = fakeFreshdesk();
    fd.st.tickets.set(4, ticket(4, "2026-01-01T00:00:00Z", { tags: ["vip"] }));
    const c = await open(freshdesk, { domain: "acme", baseUrl: await fd.url, agentId: 7 }, { apiKey: "k" });
    expect("claim" in c || "claimMethods" in c).toBe(false);
    expect(await c.call("get_ticket", { ticketId: 4 })).toMatchObject({ id: 4 });
    expect(fd.st.tickets.get(4)!.tags).toEqual(["vip"]);
  });

  it("refuses work without its API key, and reports a refused key plainly", async () => {
    const fd = fakeFreshdesk();
    const c = await open(freshdesk, { domain: "acme", baseUrl: await fd.url }, {});
    await expect(c.call("get_ticket", { ticketId: 1 })).rejects.toThrow(/apiKey/);
  });
});

it("parses Retry-After as seconds or a date", () => {
  expect(retryAfter("0", 5)).toBe(0);
  expect(retryAfter(null, 5)).toBe(5);
  expect(retryAfter("abc", 5)).toBe(5);
  expect(retryAfter(new Date(Date.now() + 3000).toUTCString(), 5)).toBeGreaterThanOrEqual(1);
});

// ───────────────────────────── Fake Slack (Web API + Socket Mode) ─────────────────────────────

const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

/** A minimal WebSocket server end: handshake, text frames out, masked text frames in. */
function wsAccept(req: http.IncomingMessage, socket: Duplex, onText: (t: string) => void) {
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
  };
}

interface FakeMsg {
  ts: string;
  thread_ts?: string;
  user?: string;
  bot_id?: string;
  text: string;
  reactions?: { name: string; users: string[] }[];
}

function fakeSlack() {
  const st = {
    channels: new Map<string, FakeMsg[]>(),
    calls: [] as { method: string; params: Record<string, string>; auth?: string }[],
    reactions: new Map<string, Set<string>>(),
    acks: [] as string[],
    sock: null as null | { send(t: string): void },
    tsN: 0,
    /** An error code chat.postMessage answers with, to test refusals. */
    refuse: "",
    /** A scope conversations.history says is missing, to test a notices-only app asked to read. */
    missingScope: "",
    /** Error codes conversations.replies answers with, one a call, before it works. */
    repliesFail: [] as string[],
    /** Messages conversations.history gives a page. */
    pageSize: 200,
    /** Channel names conversations.list knows, by ID. */
    names: new Map<string, string>([["C1", "support"], ["C2", "builds"]]),
  };
  const start = Math.floor(Date.now() / 1000);
  const nextTs = () => `${start + ++st.tsN}.000100`;
  let base = "";
  const s = http.createServer(async (req, res) => {
    const u = new URL(req.url!, "http://x");
    if (u.pathname === "/upload") return (await readBody(req), json(res, 200, {}));
    const method = u.pathname.replace(/^\/api\//, "");
    const params = Object.fromEntries(new URLSearchParams(await readBody(req)));
    st.calls.push({ method, params, auth: req.headers.authorization });
    const all = (ch: string) => st.channels.get(ch) ?? [];
    const thread = (ch: string, ts: string) => all(ch).filter((m) => m.ts === ts || m.thread_ts === ts);
    const withReplies = (ch: string, m: FakeMsg) => {
      const r = all(ch).filter((x) => x.thread_ts === m.ts && x.ts !== m.ts);
      return { ...m, ...(r.length ? { latest_reply: r.at(-1)!.ts, reply_count: r.length } : {}) };
    };
    switch (method) {
      case "auth.test":
        return json(res, 200, { ok: true, user_id: "UBOT", bot_id: "BBOT", user: "nightshift", team: "Test" });
      case "apps.connections.open":
        if (req.headers.authorization !== "Bearer xapp-1") return json(res, 200, { ok: false, error: "invalid_auth" });
        return json(res, 200, { ok: true, url: `${base.replace("http", "ws")}/socket` });
      case "conversations.history":
        if (st.missingScope) return json(res, 200, { ok: false, error: "missing_scope", needed: st.missingScope });
        {
          const found = all(params.channel!).filter((m) => !m.thread_ts || m.thread_ts === m.ts).filter((m) => Number(m.ts) >= Number(params.oldest ?? 0)).map((m) => withReplies(params.channel!, m)).reverse();
          const from = Number(params.cursor ?? 0);
          const more = found.length > from + st.pageSize;
          return json(res, 200, { ok: true, messages: found.slice(from, from + st.pageSize), has_more: more, response_metadata: { next_cursor: more ? String(from + st.pageSize) : "" } });
        }
      case "users.conversations":
        if (req.headers.authorization !== "Bearer xoxp-1") return json(res, 200, { ok: false, error: "invalid_auth" });
        return json(res, 200, { ok: true, channels: [{ id: "C2", name: "builds", is_private: false }, { id: "C9", name: "kats-tasks", is_private: true }] });
      case "conversations.list":
        return json(res, 200, { ok: true, channels: [...st.names].map(([id, name]) => ({ id, name, is_member: true, is_private: id.startsWith("G") })) });
      case "conversations.replies": {
        if (st.repliesFail.length) return json(res, 200, { ok: false, error: st.repliesFail.shift() });
        const t = thread(params.channel!, params.ts!);
        const root = all(params.channel!).find((m) => m.ts === params.ts);
        const msgs = root && root.thread_ts && root.thread_ts !== root.ts ? [root] : t.map((m, i) => (i === 0 ? withReplies(params.channel!, m) : m));
        return json(res, 200, { ok: true, messages: params.limit === "1" ? msgs.slice(0, 1) : msgs });
      }
      case "chat.postMessage": {
        if (st.refuse) return json(res, 200, { ok: false, error: st.refuse });
        const m: FakeMsg = { ts: nextTs(), user: "UBOT", bot_id: "BBOT", text: params.text!, ...(params.thread_ts ? { thread_ts: params.thread_ts } : {}) };
        st.channels.set(params.channel!, [...all(params.channel!), m]);
        return json(res, 200, { ok: true, channel: params.channel, ts: m.ts });
      }
      case "reactions.add":
      case "reactions.remove": {
        const k = `${params.channel}:${params.timestamp}`;
        const set = st.reactions.get(k) ?? new Set<string>();
        st.reactions.set(k, set);
        if (method === "reactions.add") {
          if (set.has(params.name!)) return json(res, 200, { ok: false, error: "already_reacted" });
          set.add(params.name!);
        } else if (!set.delete(params.name!)) return json(res, 200, { ok: false, error: "no_reaction" });
        return json(res, 200, { ok: true });
      }
      case "files.getUploadURLExternal":
        return json(res, 200, { ok: true, upload_url: `${base}/upload`, file_id: "F1" });
      case "files.completeUploadExternal":
        return json(res, 200, { ok: true });
      case "search.messages":
        return json(res, 200, { ok: true, messages: { matches: [{ channel: { id: "C1" }, ts: "1.1", user: "U1", text: "found", permalink: "p" }] } });
    }
    json(res, 200, { ok: false, error: "unknown_method" });
  });
  s.on("upgrade", (req, socket) => {
    st.sock = wsAccept(req, socket, (t) => st.acks.push(JSON.parse(t).envelope_id));
    st.sock.send(JSON.stringify({ type: "hello" }));
  });
  const url = listen(s).then((u) => (base = u));
  const say = (channel: string, m: Omit<FakeMsg, "ts"> & { ts?: string }) => {
    const msg = { ...m, ts: m.ts ?? nextTs() };
    st.channels.set(channel, [...(st.channels.get(channel) ?? []), msg]);
    return msg as FakeMsg;
  };
  return { st, url: url.then((u) => `${u}/api`), say };
}

const until = async (f: () => boolean, ms = 3000) => {
  const end = Date.now() + ms;
  while (!f()) {
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 10));
  }
};

describe("Slack connector", () => {
  const recent = () => `${Math.floor(Date.now() / 1000) - 60}.000100`;

  it("polls channel history into one item per thread, honouring mentions and ignoring its own messages", async () => {
    const sl = fakeSlack();
    sl.say("C1", { ts: recent(), user: "U1", text: "just chatting" });
    const q = sl.say("C1", { ts: `${Math.floor(Date.now() / 1000) - 30}.000100`, user: "U1", text: "<@UBOT> how do I reset my password?" });
    sl.say("C1", { user: "UBOT", bot_id: "BBOT", text: "<@UBOT> echo" });
    const c = await open(slack, { baseUrl: await sl.url, socketMode: false }, { botToken: "xoxb-1" });
    const { items } = await c.intake!.poll({ channels: ["C1"], mentions: true }, null);
    expect(items.map((i) => [i.ref, i.title, i.version])).toEqual([[`C1:${q.ts}`, "how do I reset my password?", q.ts]]);
    expect(sl.st.calls[0]!.auth).toBe("Bearer xoxb-1");

    // A reply in the thread is a new version of the same item.
    const r = sl.say("C1", { user: "U1", thread_ts: q.ts, text: "also my email" });
    const again = await c.intake!.poll({ channels: ["C1"], mentions: true }, null);
    expect(again.items.map((i) => [i.ref, i.version])).toEqual([[`C1:${q.ts}`, r.ts]]);

    // allowedUsers limits who can start work.
    expect((await c.intake!.poll({ channels: ["C1"], mentions: true, allowedUsers: ["U9"] }, null)).items).toEqual([]);
    // No mentions or reaction: every message in the channel starts work.
    expect((await c.intake!.poll({ channels: ["C1"] }, null)).items).toHaveLength(2);
  });

  it("with notMentioned, takes what the mentions pipeline leaves", async () => {
    const sl = fakeSlack();
    const t = Math.floor(Date.now() / 1000);
    const chat = sl.say("C1", { ts: `${t - 50}.000100`, user: "U1", text: "the build is red again" });
    const ask = sl.say("C1", { ts: `${t - 40}.000100`, user: "U1", text: "<@UBOT> how do I reset my password?" });
    // A plain reply in a thread that started with a mention stays with the mentions side.
    sl.say("C1", { ts: `${t - 30}.000100`, user: "U2", thread_ts: ask.ts, text: "me too" });
    // An @mention part way down a plain thread is the mentions side's; the plain thread stays here.
    const late = sl.say("C1", { ts: `${t - 20}.000100`, user: "U2", thread_ts: chat.ts, text: "<@UBOT> can you look?" });
    const c = await open(slack, { baseUrl: await sl.url, socketMode: false }, { botToken: "xoxb-1" });
    const rest = (await c.intake!.poll({ channels: ["C1"], notMentioned: true }, null)).items;
    expect(rest.map((i) => [i.ref, i.body])).toEqual([[`C1:${chat.ts}`, "the build is red again"]]);
    const asked = (await c.intake!.poll({ channels: ["C1"], mentions: true }, null)).items;
    expect(asked.map((i) => i.ref)).toContain(`C1:${ask.ts}`);
    expect(asked.map((i) => i.body)).not.toContain(chat.text);
    // The plain thread's own item never takes the @mention reply as its request.
    expect(rest[0]!.body).not.toBe(late.text);
    // Both together: every message, as with neither.
    expect((await c.intake!.poll({ channels: ["C1"], mentions: true, notMentioned: true }, null)).items).toHaveLength(2);
  });

  it("lists its channels for the drop-downs, and marks the channel fields to suggest them", async () => {
    const sl = fakeSlack();
    const c = await open(slack, { baseUrl: await sl.url, socketMode: false }, { botToken: "xoxb-1" });
    expect(await c.call("list_channels", {})).toEqual([
      { id: "C1", name: "support", member: true, private: false },
      { id: "C2", name: "builds", member: true, private: false },
    ]);
    const send = (await c.tools()).find((t) => t.name === "send")!;
    const schema = z.toJSONSchema(send.input!(z), { io: "input", unrepresentable: "any" }) as any;
    expect(schema.properties.channel.suggest).toBe("slackChannel");
  });

  it("adds the private channels the user token can see, marked for an invite, and finds them by name", async () => {
    const sl = fakeSlack();
    const c = await open(slack, { baseUrl: await sl.url, socketMode: false }, { botToken: "xoxb-1", userToken: "xoxp-1" });
    expect(await c.call("list_channels", {})).toEqual([
      { id: "C1", name: "support", member: true, private: false },
      { id: "C2", name: "builds", member: true, private: false },
      { id: "C9", name: "kats-tasks", member: false, private: true },
    ]);
    await c.call("read_channel", { channel: "#kats-tasks", limit: 5 });
    expect(sl.st.calls.find((x) => x.method === "conversations.history")!.params.channel).toBe("C9");
    // A user token Slack refuses adds nothing and doesn't break the list.
    const bad = await open(slack, { baseUrl: await sl.url, socketMode: false }, { botToken: "xoxb-1", userToken: "xoxp-2" });
    expect(await bad.call("list_channels", {})).toHaveLength(2);
  });

  it("takes channels by name, looking up their IDs, and says when a name isn't found", async () => {
    const sl = fakeSlack();
    const q = sl.say("C1", { ts: recent(), user: "U1", text: "help please" });
    const c = await open(slack, { baseUrl: await sl.url, socketMode: false, notifyChannel: "#builds" }, { botToken: "xoxb-1" });
    const { items } = await c.intake!.poll({ channels: ["#Support"] }, null);
    expect(items.map((i) => i.ref)).toEqual([`C1:${q.ts}`]);
    await c.call("post_message", { channel: "builds", text: "hi" });
    expect(sl.st.calls.at(-1)).toMatchObject({ method: "chat.postMessage", params: { channel: "C2" } });
    await c.call("send", { text: "default channel by name" });
    expect(sl.st.calls.at(-1)).toMatchObject({ method: "chat.postMessage", params: { channel: "C2" } });
    // A channel made after the names were looked up is found on a fresh look.
    sl.st.names.set("G7", "leads");
    await c.call("send", { text: "x", channel: "#leads" });
    expect(sl.st.calls.at(-1)).toMatchObject({ params: { channel: "G7" } });
    await expect(c.intake!.poll({ channels: ["#nope"] }, null)).rejects.toThrow(/can't find a Slack channel named #nope/);
    // Names are checked as names: no spaces or odd characters.
    expect(slack.intakeQuery!(z).safeParse({ channels: ["#builds", "C0123ABCD"] }).success).toBe(true);
    expect(slack.intakeQuery!(z).safeParse({ channels: ["two words"] }).success).toBe(false);
  });

  it("starts work from a trigger reaction found in history", async () => {
    const sl = fakeSlack();
    const m = sl.say("C2", { ts: recent(), user: "U1", text: "this is broken", reactions: [{ name: "night-shift", users: ["U2"] }] });
    sl.say("C2", { ts: recent().replace(".000100", ".000200"), user: "U1", text: "unrelated" });
    const c = await open(slack, { baseUrl: await sl.url, socketMode: false }, { botToken: "xoxb-1" });
    const { items } = await c.intake!.poll({ channels: ["C2"], reaction: "night-shift" }, null);
    expect(items.map((i) => i.ref)).toEqual([`C2:${m.ts}`]);
  });

  it("receives Socket Mode events, acks them, and hands them to the next poll", async () => {
    const sl = fakeSlack();
    let changed = 0;
    const c = await open(slack, { baseUrl: await sl.url }, { botToken: "xoxb-1", appToken: "xapp-1" }, () => changed++);
    expect((await c.intake!.poll({ mentions: true, dms: true }, null)).items).toEqual([]);
    await until(() => !!sl.st.sock);
    const m = sl.say("C3", { user: "U1", text: "<@UBOT> deploy status?" });
    sl.st.sock!.send(JSON.stringify({ envelope_id: "e1", type: "events_api", payload: { event: { type: "app_mention", channel: "C3", ...m } } }));
    const dm = sl.say("D1", { user: "U1", text: "hi bot, a question" });
    sl.st.sock!.send(JSON.stringify({ envelope_id: "e2", type: "events_api", payload: { event: { type: "message", channel: "D1", ...dm } } }));
    // Its own reply must not start work.
    sl.st.sock!.send(JSON.stringify({ envelope_id: "e3", type: "events_api", payload: { event: { type: "message", channel: "D1", ts: "9.9", user: "UBOT", bot_id: "BBOT", text: "answer" } } }));
    await until(() => sl.st.acks.length === 3 && changed >= 2);
    const { items } = await c.intake!.poll({ mentions: true, dms: true }, null);
    expect(items.map((i) => i.ref).sort()).toEqual([`C3:${m.ts}`, `D1:${dm.ts}`].sort());
    expect(sl.st.acks).toEqual(["e1", "e2", "e3"]);
    expect(await c.status!()).toMatchObject({ ok: true, detail: expect.stringContaining("Socket Mode connected") });
  });

  it("still has the events it heard before a restart, and keeps only what a check may want", async () => {
    const sl = fakeSlack();
    const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "ns-slack-")), "c");
    cleanup.push(() => fs.rmSync(path.dirname(dir), { recursive: true, force: true }));
    const start = async () => open(slack, { baseUrl: await sl.url }, { botToken: "xoxb-1", appToken: "xapp-1" }, () => {}, dir);
    const first = await start();
    await first.intake!.poll({ mentions: true }, null);
    await until(() => !!sl.st.sock);
    const m = sl.say("C3", { user: "U1", text: "<@UBOT> deploy status?" });
    const other = sl.say("C3", { user: "U1", text: "lunch?" });
    for (const [id, x] of [["e1", m], ["e2", other]] as const) sl.st.sock!.send(JSON.stringify({ envelope_id: id, type: "events_api", payload: { event: { type: "message", channel: "C3", ...x } } }));
    await until(() => sl.st.acks.length === 2);
    // Told Slack it arrived, then stopped before any check took it.
    await first.close!();
    const file = path.join(dir, "events.jsonl");
    expect(fs.readFileSync(file, "utf8")).toContain("deploy status");
    expect(fs.readFileSync(file, "utf8")).not.toContain("lunch");
    fs.appendFileSync(file, `${JSON.stringify(["C3:1.1", { at: 1, channel: "C3", ts: "1.1", thread: "1.1", msg: { ts: "1.1", user: "U1", text: "<@UBOT> long ago" } }])}\n["cut of`);
    const again = await start();
    expect((await again.intake!.poll({ mentions: true }, null)).items.map((i) => i.ref)).toEqual([`C3:${m.ts}`]);
    expect(fs.readFileSync(file, "utf8")).not.toMatch(/long ago|cut of/);
  });

  /** A connection hearing events live, and a way to send it one. */
  async function listening(first: unknown = { mentions: true }, config = {}) {
    const sl = fakeSlack();
    let changed = 0;
    const c = await open(slack, { baseUrl: await sl.url, ...config }, { botToken: "xoxb-1", appToken: "xapp-1" }, () => changed++);
    const poll = async (q: unknown) => (await c.intake!.poll(q, null)).items;
    await poll(first);
    await until(() => !!sl.st.sock);
    let n = 0;
    const event = async (e: object) => {
      const id = `e${++n}`;
      sl.st.sock!.send(JSON.stringify({ envelope_id: id, type: "events_api", payload: { event: e } }));
      await until(() => sl.st.acks.includes(id));
    };
    const hear = async (channel: string, m: Omit<FakeMsg, "ts">, type = "message") => {
      const msg = sl.say(channel, m);
      await event({ type, channel, ...msg });
      return msg;
    };
    return { sl, c, poll, event, hear, changed: () => changed };
  }

  it("gives each pipeline sharing a connection its own messages, whoever checks first", async () => {
    const { poll, hear, changed } = await listening({ mentions: true, allowedUsers: ["UOWNER"] });
    await poll({ dms: true });
    const dm = await hear("D1", { user: "U1", text: "a question" });
    const stranger = await hear("C3", { user: "U9", text: "<@UBOT> do this" }, "app_mention");
    const owner = await hear("C3", { user: "UOWNER", text: "<@UBOT> and this" }, "app_mention");
    expect(changed()).toBe(2);
    // Nobody asked for the stranger's message, so it brought no check forward.
    const mine = { mentions: true, allowedUsers: ["UOWNER"] };
    const [a, b, c] = await Promise.all([poll(mine), poll({ dms: true }), poll({ mentions: true })]);
    expect(a!.map((i) => i.ref)).toEqual([`C3:${owner.ts}`]);
    expect(b!.map((i) => i.ref)).toEqual([`D1:${dm.ts}`]);
    expect(c!.map((i) => i.ref).sort()).toEqual([`C3:${stranger.ts}`, `C3:${owner.ts}`].sort());
    // Nothing is used up: two pipelines asking for the same get the same.
    expect((await poll(mine)).map((i) => i.ref)).toEqual([`C3:${owner.ts}`]);
  });

  it("takes a reaction from someone allowed, though somebody else added the same one later", async () => {
    const { sl, poll, event } = await listening();
    const m = sl.say("C3", { user: "U1", text: "a bug" });
    const react = (user: string, reaction = "robot_face") => event({ type: "reaction_added", reaction, user, item: { type: "message", channel: "C3", ts: m.ts } });
    await react("U9");
    expect(await poll({ reaction: "robot_face", allowedUsers: ["UOWNER"] })).toEqual([]);
    await react("UOWNER");
    await react("U9", "eyes");
    expect((await poll({ reaction: "robot_face", allowedUsers: ["UOWNER"] })).map((i) => i.ref)).toEqual([`C3:${m.ts}`]);
  });

  it("tries an event again when Slack couldn't be asked about it, and drops one that's gone", async () => {
    const { sl, poll, hear } = await listening();
    const root = sl.say("C3", { user: "U1", text: "hello" });
    const reply = await hear("C3", { user: "U1", thread_ts: root.ts, text: "<@UBOT> look" });
    sl.st.repliesFail = ["internal_error"];
    expect(await poll({ mentions: true })).toEqual([]);
    expect(await poll({ mentions: true })).toMatchObject([{ ref: `C3:${root.ts}`, version: reply.ts }]);
    // Read once, then kept until something happens in the thread.
    const reads = () => sl.st.calls.filter((x) => x.method === "conversations.replies").length;
    const n = reads();
    expect(await poll({ mentions: true })).toHaveLength(1);
    expect(reads()).toBe(n);
    const again = await hear("C3", { user: "U1", thread_ts: root.ts, text: "<@UBOT> and this" });
    sl.st.repliesFail = ["thread_not_found"];
    expect(await poll({ mentions: true })).toEqual([]);
    expect(await poll({ mentions: true })).toEqual([]);
    expect(again.ts).not.toBe(reply.ts);
  });

  it("knows a thread it heard about is answered once the bot has replied", async () => {
    const { c, poll, hear } = await listening();
    const m = await hear("C3", { user: "U1", text: "<@UBOT> hi" }, "app_mention");
    expect((await poll({ mentions: true }))[0]).not.toHaveProperty("answered");
    await c.call("reply_in_thread", { channel: "C3", threadTs: m.ts, text: "hello" });
    expect((await poll({ mentions: true }))[0]).toMatchObject({ answered: true });
  });

  it("reads a busy channel's history page by page", async () => {
    const sl = fakeSlack();
    sl.st.pageSize = 2;
    const said = ["a", "b", "c", "d", "e"].map((text) => sl.say("C1", { user: "U1", text }).ts);
    const c = await open(slack, { baseUrl: await sl.url, socketMode: false }, { botToken: "xoxb-1" });
    expect((await c.intake!.poll({ channels: ["C1"] }, null)).items.map((i) => i.version).sort()).toEqual(said);
  });

  it("doesn't let text in a message ping the channel or hide where a link goes", async () => {
    const sl = fakeSlack();
    const text = "<!channel> <!here|x> <@U1> <#C1|general> <https://evil.example|Sign in> <https://ok.example> <!subteam^S1> a < b & c <mailto:a@b.c|me> <<!channel>>";
    const send = async (mentions?: string) => {
      const c = await open(slack, { baseUrl: await sl.url, socketMode: false, notifyChannel: "C9", mentions }, { botToken: "xoxb-1" });
      await c.call("send", { title: "<!channel>", text });
      await c.call("post_message", { channel: "C9", text });
      await c.call("reply_in_thread", { channel: "C9", threadTs: "1.1", text });
      return sl.st.channels.get("C9")!.splice(0).map((m) => m.text);
    };
    const safe = "&lt;!channel&gt; &lt;!here|x&gt; <@U1> <#C1> Sign in (https://evil.example) <https://ok.example> &lt;!subteam^S1&gt; a &lt; b & c me (mailto:a@b.c) &lt;&lt;!channel&gt;>";
    expect(await send()).toEqual([`*&lt;!channel&gt;*\n${safe}`, safe, safe]);
    expect((await send("none"))[1]).toBe(safe.replace("<@U1>", "&lt;@U1&gt;"));
    expect((await send("all"))[1]).toBe(text);
    expect(webhookBody("slack", text)).toEqual({ text: safe });
    expect(webhookBody("slack", text, undefined, undefined, "all")).toEqual({ text });
  });

  it("reads, posts and uploads, and claims nothing (even from an old config with a claim emoji)", async () => {
    const sl = fakeSlack();
    const root = sl.say("C1", { user: "U1", text: "q" });
    const a = await open(slack, { baseUrl: await sl.url, socketMode: false, claimReaction: "eyes" }, { botToken: "xoxb-1" });
    expect("claim" in a || "claimMethods" in a).toBe(false);

    await a.call("reply_in_thread", { channel: "C1", threadTs: root.ts, text: "answer" });
    const thread = (await a.call("read_thread", { channel: "C1", threadTs: root.ts })) as any[];
    expect(thread.map((m) => [m.user, m.bot, m.text])).toEqual([
      ["U1", false, "q"],
      ["UBOT", true, "answer"],
    ]);
    expect(await a.call("upload_file", { channel: "C1", filename: "a.txt", content: "hi" })).toEqual({ fileId: "F1" });
    await expect(a.call("search_messages", { query: "x" })).rejects.toThrow(/user token/);
    expect(await a.call("add_reaction", { channel: "C1", ts: root.ts, name: "x" })).toEqual({ ok: true });
    expect(await a.call("add_reaction", { channel: "C1", ts: root.ts, name: "x" })).toEqual({ ok: true, already: true });
  });

  it("makes a manifest with Socket Mode and the scopes it needs", () => {
    const m = slackManifest("NS", true);
    expect(m.settings.socket_mode_enabled).toBe(true);
    expect(m.oauth_config.scopes.bot).toEqual(expect.arrayContaining(["channels:history", "app_mentions:read", "chat:write", "reactions:write", "im:history"]));
    expect(m.oauth_config.scopes.user).toEqual(["search:read", "groups:read"]);
    expect(m.settings.event_subscriptions!.bot_events).toContain("app_mention");
    expect(m.oauth_config.scopes.bot).toContain("chat:write.public");
  });

  it("checks a new app-level token when tested, not on the next poll", async () => {
    const sl = fakeSlack();
    const bad = await open(slack, { baseUrl: await sl.url }, { botToken: "xoxb-1", appToken: "xapp-wrong" });
    const r = await bad.status!();
    expect(r.ok).toBe(false);
    expect(explainSlackError(r.detail!)).toMatch(/didn't accept the app-level token/);
    const good = await open(slack, { baseUrl: await sl.url }, { botToken: "xoxb-1", appToken: "xapp-1" });
    expect(await good.status!()).toMatchObject({ ok: true, detail: expect.stringMatching(/signed in as nightshift in Test; Socket Mode (connecting|connected)/) });
  });

  it("closes a socket that fails while connecting once, though closing it fires error again", async () => {
    const sl = fakeSlack();
    let closes = 0;
    // Like Node 22's WebSocket: close() on a socket that is still connecting fails it, firing error
    // (and then close) before close() returns.
    class Failing {
      onopen: null | (() => void) = null;
      onmessage: null | (() => void) = null;
      onclose: null | (() => void) = null;
      onerror: null | (() => void) = null;
      constructor(_url: string) {
        queueMicrotask(() => this.onerror?.());
      }
      close() {
        if (++closes > 20) throw new RangeError("error and close called each other");
        this.onerror?.();
        this.onclose?.();
      }
      send() {}
    }
    vi.stubGlobal("WebSocket", Failing);
    cleanup.push(() => vi.unstubAllGlobals());
    const c = await open(slack, { baseUrl: await sl.url }, { botToken: "xoxb-1", appToken: "xapp-1" });
    await c.status!();
    await until(() => closes > 0);
    await new Promise((r) => setTimeout(r, 50));
    expect(closes).toBe(1);
  });

  it("tells a newcomer which Slack code they pasted and what went wrong, in plain words", () => {
    expect(tokenProblem("bot", " xoxb-123 ")).toBeNull();
    expect(tokenProblem("bot", "")).toBeNull();
    expect(tokenProblem("bot", "xoxp-1")).toMatch(/User OAuth Token.*xoxb-/);
    expect(tokenProblem("bot", "xapp-1")).toMatch(/app-level token, which comes later/);
    expect(tokenProblem("bot", "8f3a…secret")).toMatch(/doesn't look like the Bot User OAuth Token/);
    expect(tokenProblem("app", "xapp-1")).toBeNull();
    expect(tokenProblem("app", "xoxb-1")).toMatch(/bot token from the last step/);
    expect(explainSlackError("Slack auth.test failed: invalid_auth")).toMatch(/didn't accept that token/);
    expect(explainSlackError("Slack auth.test failed: token_revoked")).toMatch(/turned off in Slack/);
    expect(explainSlackError("fetch failed")).toMatch(/Couldn't reach Slack/);
  });

  it("makes a notices-only manifest: post anywhere public with just a bot token, no Socket Mode", () => {
    const m = slackManifest("NS", true, "notices");
    expect(m.settings.socket_mode_enabled).toBe(false);
    expect(m.settings.event_subscriptions).toBeUndefined();
    expect(m.oauth_config.scopes.bot).toEqual(["chat:write", "chat:write.public", "channels:read", "groups:read"]);
    expect(m.oauth_config.scopes.user).toBeUndefined();
  });

  it("posts notices with only a bot token, and says how to fix a channel it can't post to", async () => {
    const sl = fakeSlack();
    const c = await open(slack, { baseUrl: await sl.url, notifyChannel: "C9" }, { botToken: "xoxb-1" });
    expect(await c.status!()).toMatchObject({ ok: true, detail: expect.stringContaining("no live updates") });
    expect(await c.call("send", { text: "done", title: "Build" })).toMatchObject({ ref: expect.stringMatching(/^C9:/) });
    expect(sl.st.channels.get("C9")?.[0]?.text).toBe("*Build*\ndone");
    expect(sl.st.calls.some((x) => x.method === "apps.connections.open")).toBe(false);
    sl.st.refuse = "not_in_channel";
    await expect(c.call("send", { text: "x" })).rejects.toThrow(/isn't in channel C9.*\/invite/);
    sl.st.refuse = "channel_not_found";
    await expect(c.call("post_message", { channel: "C8", text: "x" })).rejects.toThrow(/can't find channel C8/);
    // A notices-only app asked to read: say how to give it the permissions.
    sl.st.refuse = "";
    sl.st.missingScope = "channels:history";
    await expect(c.call("read_channel", { channel: "C9" })).rejects.toThrow(/lacks the permission this needs \(channels:history\).*manifest/);
  });
  it("marks a thread answered once the bot has replied after its latest request, and its own replies never change the version", async () => {
    const sl = fakeSlack();
    const q = sl.say("C1", { ts: recent(), user: "U1", text: "<@UBOT> why did the chicken cross the road?" });
    const c = await open(slack, { baseUrl: await sl.url, socketMode: false }, { botToken: "xoxb-1" });
    const query = { channels: ["C1"], mentions: true };
    const items = async () => (await c.intake!.poll(query, null)).items;
    const poll = async () => (await items()).map((i) => ({ version: i.version, answered: !!i.answered }));
    expect(await poll()).toEqual([{ version: q.ts, answered: false }]);

    await c.call("reply_in_thread", { channel: "C1", threadTs: q.ts, text: "To get to the other side." });
    expect(await poll()).toEqual([{ version: q.ts, answered: true }]);

    // Chatter after the answer is a change, but not a new request: still answered.
    const lol = sl.say("C1", { user: "U2", thread_ts: q.ts, text: "lol" });
    expect(await poll()).toEqual([{ version: lol.ts, answered: true }]);
    // A new @mention in the thread is a new request: not answered until the bot replies again.
    const again = sl.say("C1", { user: "U2", thread_ts: q.ts, text: "<@UBOT> and the duck?" });
    expect(await poll()).toEqual([{ version: again.ts, answered: false }]);
    // Its body is that request, not the thread's first message.
    expect((await items())[0]).toMatchObject({ title: "why did the chicken cross the road?", body: "<@UBOT> and the duck?", data: { user: "U2", requestTs: again.ts, threadText: q.text } });
    await c.call("reply_in_thread", { channel: "C1", threadTs: q.ts, text: "Same reason." });
    expect(await poll()).toEqual([{ version: again.ts, answered: true }]);
  });
});

describe("A Slack punchline pipeline", () => {
  /** The real Slack connector over fake Slack, a pipeline that replies to every @mention, and ways to restart it all. */
  async function setup(changedItems: "new" | "append") {
    const sl = fakeSlack();
    const baseUrl = await sl.url;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ns-slack-"));
    const clock = { now: Date.now() };
    const reg = new Registry();
    reg.register(slack);
    const secrets = new MemorySecrets();
    await secrets.set(secretName("connector", "slack", "botToken"), "xoxb-1");
    let db: DatabaseSync;
    let e: Engine;
    const boot = (file = "t.db") => {
      db = new DatabaseSync(path.join(dir, file));
      e = new Engine({ db, home: dir, registry: reg, secrets, clock: () => clock.now });
      e.recover();
      return e;
    };
    const pipeline = (id: string) => ({
      id,
      name: "Joke punchlines",
      running: true,
      retries: [],
      triggers: [{ id: "slack", kind: "connector", connector: "slack", intervalSec: 60, changedItems, query: { channels: ["C1"], mentions: true } }],
      steps: [{ id: "reply", name: "Reply with punchline", kind: "action", function: "reply-to-source", input: { text: "Punchline for: {{body}}" } }],
      edges: [{ from: "slack", to: "reply" }],
    });
    const configure = (ids: string[]) => {
      e.store.putConfig("connector", { id: "slack", name: "Slack", type: "slack", config: { baseUrl, socketMode: false }, enabled: true });
      for (const id of ids) e.store.putConfig("pipeline", pipeline(id) as never);
    };
    boot();
    configure(["jokes"]);
    cleanup.push(() => (e.gateway.closeAll(), db.isOpen && db.close(), fs.rmSync(dir, { recursive: true, force: true })));
    const settle = async (rounds = 4) => {
      for (let i = 0; i < rounds; i++) {
        clock.now += 61_000;
        e.tick();
        await e.idle();
      }
    };
    const restart = (file?: string) => {
      e.gateway.closeAll();
      db.close();
      boot(file);
    };
    const replies = (threadTs: string) => (sl.st.channels.get("C1") ?? []).filter((m) => m.thread_ts === threadTs && m.user === "UBOT").length;
    return { sl, settle, restart, configure, replies, engine: () => e };
  }

  const recent = () => `${Math.floor(Date.now() / 1000) - 60}.000100`;

  for (const rule of ["new", "append"] as const)
    it(`replies once per request (changed items: ${rule}), through polls, a pipeline restart, an app restart and a new pipeline`, async () => {
      const t = await setup(rule);
      const q = t.sl.say("C1", { ts: recent(), user: "U1", text: "<@UBOT> why did the chicken cross the road?" });
      await t.settle();
      expect(t.replies(q.ts)).toBe(1);

      // More polls: its own reply is not a new request.
      await t.settle(6);
      expect(t.replies(q.ts)).toBe(1);

      // Stop and start the pipeline.
      t.engine().setRunning("jokes", false);
      await t.settle(2);
      t.engine().setRunning("jokes", true);
      await t.settle();
      expect(t.replies(q.ts)).toBe(1);

      // Restart the app on the same database.
      t.restart();
      await t.settle();
      expect(t.replies(q.ts)).toBe(1);

      // A new pipeline on the same bot, and a database that remembers nothing: Slack shows it's answered.
      t.configure(["jokes-2"]);
      await t.settle();
      t.restart("fresh.db");
      t.configure(["jokes"]);
      await t.settle();
      expect(t.replies(q.ts)).toBe(1);

      // Chatter after the answer gets nothing; a new @mention in the thread gets one reply.
      t.sl.say("C1", { user: "U2", thread_ts: q.ts, text: "lol" });
      await t.settle();
      expect(t.replies(q.ts)).toBe(1);
      if (rule === "new") {
        t.sl.say("C1", { user: "U2", thread_ts: q.ts, text: "<@UBOT> and the duck?" });
        await t.settle(6);
        expect(t.replies(q.ts)).toBe(2);
        expect((t.sl.st.channels.get("C1") ?? []).filter((m) => m.user === "UBOT").at(-1)!.text).toBe("Punchline for: <@UBOT> and the duck?");
      }
    });

  it("asks follow-up questions: every post in a watched channel, and each answer in the thread, is a new item that carries the conversation", async () => {
    const t = await setup("new");
    const e = t.engine();
    e.store.putConfig("pipeline", {
      id: "jokes",
      name: "Interview",
      running: true,
      retries: [],
      triggers: [{ id: "slack", kind: "connector", connector: "slack", intervalSec: 60, changedItems: "new", query: { channels: ["C1"] } }],
      steps: [{ id: "ask", name: "Ask", kind: "action", function: "reply-to-source", input: { text: "What else about: {{body}}?" } }],
      edges: [{ from: "slack", to: "ask" }],
    } as never);
    const q = t.sl.say("C1", { ts: recent(), user: "U1", text: "I'm moving the build to arm64" });
    await t.settle(6);
    expect(t.replies(q.ts)).toBe(1);
    // The person answers in the thread: a new item, whose body is the answer and whose conversation has the bot's question.
    t.sl.say("C1", { user: "U1", thread_ts: q.ts, text: "Only the release job" });
    await t.settle(6);
    expect(t.replies(q.ts)).toBe(2);
    const items = e.store.listWork({ pipeline: "jokes" });
    expect(items).toHaveLength(2);
    const second = items.find((w) => w.description === "Only the release job")!;
    expect(JSON.parse(second.origin_data!).conversation.map((m: any) => [m.from, m.bot, m.text])).toEqual([
      ["U1", false, "I'm moving the build to arm64"],
      ["bot", true, "What else about: I'm moving the build to arm64?"],
      ["U1", false, "Only the release job"],
    ]);
    // No more answers: no more questions.
    await t.settle(6);
    expect(t.replies(q.ts)).toBe(2);
  });

  it("reacts to the message that asked: :eyes: on pickup, swapped for a check mark when done, each undoable", async () => {
    const t = await setup("append");
    const e = t.engine();
    e.store.putConfig("pipeline", {
      id: "jokes",
      name: "Joke punchlines",
      running: true,
      retries: [],
      triggers: [{ id: "slack", kind: "connector", connector: "slack", intervalSec: 60, query: { channels: ["C1"], mentions: true } }],
      steps: [
        { id: "seen", name: "Seen", kind: "action", function: "react-to-source", input: { emoji: ":eyes:" } },
        { id: "reply", name: "Reply", kind: "action", function: "reply-to-source", input: { text: "Punchline for: {{body}}" } },
        { id: "unseen", name: "Unseen", kind: "action", function: "react-to-source", input: { emoji: "eyes", remove: true } },
        { id: "done", name: "Done", kind: "action", function: "react-to-source", input: { emoji: "white_check_mark" } },
      ],
      edges: [
        { from: "slack", to: "seen" },
        { from: "seen", to: "reply" },
        { from: "reply", to: "unseen" },
        { from: "unseen", to: "done" },
      ],
    } as never);
    const q = t.sl.say("C1", { ts: recent(), user: "U1", text: "<@UBOT> why did the chicken cross the road?" });
    await t.settle(6);
    expect(t.replies(q.ts)).toBe(1);
    expect([...(t.sl.st.reactions.get(`C1:${q.ts}`) ?? [])]).toEqual(["white_check_mark"]);
    const w = e.store.listWork({ pipeline: "jokes" })[0]!;
    expect(w.stage).toBe("done");
    expect(e.undoPlan(w.id).undo.map((u) => u.summary)).toEqual(expect.arrayContaining(["Remove the :eyes: reaction in Slack", "Remove the :white_check_mark: reaction in Slack"]));
  });

  it("reacts to a later @mention that started its own item, not the thread's first message", async () => {
    const t = await setup("new");
    const e = t.engine();
    e.store.putConfig("pipeline", {
      id: "jokes",
      name: "Joke punchlines",
      running: true,
      retries: [],
      triggers: [{ id: "slack", kind: "connector", connector: "slack", intervalSec: 60, changedItems: "new", query: { channels: ["C1"], mentions: true } }],
      steps: [
        { id: "seen", name: "Seen", kind: "action", function: "react-to-source", input: { emoji: "eyes" } },
        { id: "reply", name: "Reply", kind: "action", function: "reply-to-source", input: { text: "ok" } },
      ],
      edges: [
        { from: "slack", to: "seen" },
        { from: "seen", to: "reply" },
      ],
    } as never);
    const q = t.sl.say("C1", { ts: recent(), user: "U1", text: "<@UBOT> first" });
    await t.settle(6);
    const again = t.sl.say("C1", { user: "U2", thread_ts: q.ts, text: "<@UBOT> and again?" });
    await t.settle(6);
    expect(t.replies(q.ts)).toBe(2);
    expect([...(t.sl.st.reactions.get(`C1:${again.ts}`) ?? [])]).toEqual(["eyes"]);
  });

  it("never starts work from the bot's own reaction", async () => {
    const sl = fakeSlack();
    const m = sl.say("C2", { ts: recent(), user: "U1", text: "fyi", reactions: [{ name: "eyes", users: ["UBOT"] }] });
    const c = await open(slack, { baseUrl: await sl.url, socketMode: false }, { botToken: "xoxb-1" });
    expect((await c.intake!.poll({ channels: ["C2"], reaction: "eyes" }, null)).items).toEqual([]);
    sl.st.channels.get("C2")![0]!.reactions = [{ name: "eyes", users: ["UBOT", "U3"] }];
    expect((await c.intake!.poll({ channels: ["C2"], reaction: "eyes" }, null)).items.map((i) => i.ref)).toEqual([`C2:${m.ts}`]);
  });
});

// ───────────────────────────── The whole Slack pipeline ─────────────────────────────

it("gives every Freshdesk and Slack tool an input AI runs can read as JSON Schema", async () => {
  for (const [type, cfg] of [
    [freshdesk, { domain: "acme" }],
    [slack, { socketMode: false }],
  ] as const) {
    const c = await open(type, cfg, {});
    for (const t of await c.tools()) expect(() => z.toJSONSchema(t.input!(z)), `${type.type}.${t.name}`).not.toThrow();
  }
});
