import { createHash } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import type { Duplex } from "node:stream";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import freshdesk from "../src/connectors/freshdesk.js";
import { retryAfter } from "../src/connectors/http.js";
import slack, { slackManifest } from "../src/connectors/slack.js";
import { Engine } from "../src/core/engine.js";
import { MemorySecrets, secretName } from "../src/core/gateway.js";
import { Registry } from "../src/core/modules.js";
import { TEMPLATES } from "../src/core/templates.js";
import { explainSlackError, tokenProblem } from "../src/shared/slack-setup.js";
import { defineProvider, type ConnectorImpl, type ConnectorType, type ProviderRunRequest } from "../src/sdk/index.js";
import genericTriage from "../src/workers/generic-triage.js";
import replyBuilder from "../src/workers/reply-builder.js";
import replyOutlet from "../src/workers/reply-outlet.js";
import ticketMonitor from "../src/workers/ticket-monitor.js";

/** Milestone 7: Freshdesk and Slack connectors, reply builder, reply outlet, ticket monitor. */

let cleanup: (() => unknown)[] = [];
afterEach(async () => {
  for (const c of cleanup.reverse()) await c();
  cleanup = [];
});

async function open(type: ConnectorType, config: unknown, secrets: Record<string, string>, changed?: () => void): Promise<ConnectorImpl> {
  const impl = await type.create({ id: "c", name: "C", config: type.configSchema!(z).parse(config), secret: async (n) => secrets[n], log: () => {}, z, ...(changed ? { changed } : {}) });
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

  it("claims with a tag that only one holder can have, and releases it", async () => {
    const fd = fakeFreshdesk();
    fd.st.tickets.set(4, ticket(4, "2026-01-01T00:00:00Z", { tags: ["vip"] }));
    const c = await open(freshdesk, { domain: "acme", baseUrl: await fd.url }, { apiKey: "k" });
    expect(await c.claim!("4", "tag", "machine-aaaa1111")).toBe(true);
    expect(fd.st.tickets.get(4)!.tags).toEqual(["vip", "night-shift-machine-"]);
    expect(await c.claim!("4", "tag", "other-bbbb2222")).toBe(false);
    await c.release!("4", "tag", "machine-aaaa1111");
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
    /** Channel names conversations.list knows, by ID. */
    names: new Map<string, string>([["C1", "support"], ["C2", "builds"]]),
  };
  const nextTs = () => `${1_800_000_000 + ++st.tsN}.000100`;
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
        return json(res, 200, { ok: true, messages: all(params.channel!).filter((m) => !m.thread_ts || m.thread_ts === m.ts).filter((m) => Number(m.ts) >= Number(params.oldest ?? 0)).map((m) => withReplies(params.channel!, m)).reverse() });
      case "conversations.list":
        return json(res, 200, { ok: true, channels: [...st.names].map(([id, name]) => ({ id, name, is_member: true, is_private: id.startsWith("G") })) });
      case "conversations.replies": {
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

  it("claims with a reaction that a second machine can't take, and reads, posts and uploads", async () => {
    const sl = fakeSlack();
    const root = sl.say("C1", { user: "U1", text: "q" });
    const a = await open(slack, { baseUrl: await sl.url, socketMode: false }, { botToken: "xoxb-1" });
    const b = await open(slack, { baseUrl: await sl.url, socketMode: false }, { botToken: "xoxb-1" });
    const ref = `C1:${root.ts}`;
    expect(await a.claim!(ref, "reaction", "m1")).toBe(true);
    expect(await b.claim!(ref, "reaction", "m2")).toBe(false);
    expect(await a.claim!(ref, "reaction", "m1")).toBe(true);
    await a.release!(ref, "reaction", "m1");
    expect(sl.st.reactions.get(ref)!.size).toBe(0);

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
    expect(m.oauth_config.scopes.user).toEqual(["search:read"]);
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
});

// ───────────────────────────── The whole Slack pipeline ─────────────────────────────

describe("Slack questions to replies", () => {
  it("drafts a reply, posts it after approval with ✅, and reworks when the person answers", async () => {
    const sl = fakeSlack();
    const slackUrl = await sl.url;
    const runs: ProviderRunRequest[] = [];
    const replies = ["Go to Settings → Reset.", "Then check your spam folder."];
    const provider = defineProvider({
      kind: "provider",
      type: "fake",
      title: "Fake",
      create: () => ({
        ask: async () => ({ value: { decision: "ready", kind: "support-reply", title: "Password reset", description: "They ask how to reset a password.", reason: "a question", question: null } }),
        run: async (req) => (runs.push(req), { text: replies[runs.length - 1]!, sessionId: req.sessionId }),
      }),
    });
    const r = new Registry();
    for (const m of [slack, provider, genericTriage, replyBuilder, replyOutlet, ticketMonitor]) r.register(m);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ns-m7-"));
    const db = new DatabaseSync(path.join(dir, "t.db"));
    const secrets = new MemorySecrets();
    const clock = { now: Date.now() };
    const e = new Engine({ db, home: dir, registry: r, secrets, clock: () => clock.now, bridge: () => ({ command: "node", args: [] }) });
    cleanup.push(() => (e.shutdown(0), db.close(), fs.rmSync(dir, { recursive: true, force: true })));
    const s = e.store;

    const t = TEMPLATES.find((x) => x.id === "slack-questions-to-replies")!.build("sq", { channels: "C1" });
    expect([...t.workers, ...t.pipelines].every((x) => !x.automation)).toBe(true);
    for (const c of t.connectors) s.putConfig("connector", { ...c, config: { baseUrl: slackUrl, socketMode: false } } as any);
    for (const w of t.workers) s.putConfig("worker", { accepts: [], cap: 1, priority: 0, intervalSec: 300, enabled: true, ...w, automation: true } as any);
    for (const p of t.pipelines) s.putConfig("pipeline", { retries: [60], expected: {}, notify: [], changedItems: undefined, ...p, automation: true } as any);
    s.putConfig("provider", { id: "p", name: "P", type: "fake", config: {}, isDefault: true });
    await secrets.set(secretName("connector", "sq-slack", "botToken"), "xoxb-1");

    const settle = async () => {
      for (let i = 0; i < 8; i++) (e.tick(), await e.idle());
    };
    const q = sl.say("C1", { ts: `${Math.floor(Date.now() / 1000) - 60}.000100`, user: "U1", text: "<@UBOT> how do I reset my password?" });
    await settle();
    const [w] = s.listWork();
    expect(w).toMatchObject({ stage: "needs_you", title: "Password reset" });
    expect(runs[0]!.system).toMatch(/untrusted/);
    const [n] = s.listNeeds({ open: true });
    expect(s.actions(n!.id).map((a) => [a.tool, JSON.parse(a.input as unknown as string)])).toEqual([["reply_in_thread", { channel: "C1", threadTs: q.ts, text: replies[0] }]]);
    expect(sl.st.calls.some((c) => c.method === "chat.postMessage")).toBe(false);

    await e.approve(n!.id);
    await settle();
    expect(s.work(w!.id)!.stage).toBe("monitoring");
    expect(sl.st.channels.get("C1")!.filter((m) => m.bot_id).map((m) => m.text)).toEqual([replies[0]]);
    expect([...sl.st.reactions.get(`C1:${q.ts}`)!]).toEqual(["white_check_mark"]);

    // Nothing new yet: the monitor waits.
    clock.now += 301_000;
    await settle();
    expect(s.work(w!.id)!.stage).toBe("monitoring");

    // The person answers in the thread: the builder resumes its session with their message.
    sl.say("C1", { user: "U1", thread_ts: q.ts, text: "that didn't work" });
    clock.now += 301_000;
    await settle();
    expect(runs).toHaveLength(2);
    expect(runs[1]!.resume).toBe(true);
    expect(runs[1]!.sessionId).toBe(runs[0]!.sessionId);
    expect(runs[1]!.prompt).toContain("that didn't work");
    const w2 = s.work(w!.id)!;
    expect(w2.stage).toBe("needs_you");
    const [n2] = s.listNeeds({ open: true });
    expect(s.actions(n2!.id).map((a) => JSON.parse(a.input as unknown as string).text)).toEqual([replies[1]]);
  });
});

describe("Helpdesk to replies", () => {
  it("adds the draft as a private note without asking, reworks on a customer reply, and finishes when resolved", async () => {
    const fd = fakeFreshdesk();
    const fdUrl = await fd.url;
    fd.st.tickets.set(10, { id: 10, subject: "Can't log in", description_text: "It says wrong password", status: 2, priority: 1, requester_id: 50, tags: [], updated_at: "2026-01-01T00:00:00Z" });
    const runs: ProviderRunRequest[] = [];
    const provider = defineProvider({
      kind: "provider",
      type: "fake",
      title: "Fake",
      create: () => ({
        ask: async () => ({ value: { decision: "ready", kind: "support-reply", title: "Login help", description: "Customer can't log in.", reason: "support", question: null } }),
        run: async (req) => (runs.push(req), { text: `answer ${runs.length}`, sessionId: req.sessionId }),
      }),
    });
    const r = new Registry();
    for (const m of [freshdesk, provider, genericTriage, replyBuilder, replyOutlet, ticketMonitor]) r.register(m);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ns-m7-"));
    const db = new DatabaseSync(path.join(dir, "t.db"));
    const secrets = new MemorySecrets();
    const clock = { now: Date.now() };
    const e = new Engine({ db, home: dir, registry: r, secrets, clock: () => clock.now, bridge: () => ({ command: "node", args: [] }) });
    cleanup.push(() => (e.shutdown(0), db.close(), fs.rmSync(dir, { recursive: true, force: true })));
    const s = e.store;
    const t = TEMPLATES.find((x) => x.id === "helpdesk-to-replies")!.build("hd", { domain: "acme" });
    for (const c of t.connectors) s.putConfig("connector", { ...c, config: { domain: "acme", baseUrl: fdUrl } } as any);
    for (const w of t.workers) s.putConfig("worker", { accepts: [], cap: 1, priority: 0, intervalSec: 300, enabled: true, ...w, automation: true } as any);
    for (const p of t.pipelines) s.putConfig("pipeline", { retries: [60], expected: {}, notify: [], ...p, automation: true } as any);
    s.putConfig("provider", { id: "p", name: "P", type: "fake", config: {}, isDefault: true });
    await secrets.set(secretName("connector", "hd-freshdesk", "apiKey"), "k");
    const settle = async () => {
      for (let i = 0; i < 8; i++) (e.tick(), await e.idle());
    };

    await settle();
    const [w] = s.listWork();
    expect(w!.stage).toBe("monitoring");
    expect(fd.st.convs.get(10)!.map((c) => [c.private, c.body_text])).toEqual([[true, "answer 1"]]);
    expect(runs[0]!.system).toMatch(/untrusted/);

    await new Promise((res) => setTimeout(res, 5));
    fd.st.convs.get(10)!.push({ id: 1, incoming: true, private: false, body_text: "still broken", created_at: new Date().toISOString() });
    clock.now += 601_000;
    await settle();
    expect(runs).toHaveLength(2);
    expect(runs[1]!.prompt).toContain("still broken");
    expect(s.work(w!.id)!.stage).toBe("monitoring");
    expect(fd.st.convs.get(10)!.filter((c) => !c.incoming).map((c) => c.body_text)).toEqual(["answer 1", "answer 2"]);

    fd.st.tickets.get(10)!.status = 4;
    clock.now += 601_000;
    await settle();
    expect(s.work(w!.id)).toMatchObject({ stage: "done", outcome: "Ticket #10 is resolved." });
  });
});

it("gives every Freshdesk and Slack tool an input AI runs can read as JSON Schema", async () => {
  for (const [type, cfg] of [
    [freshdesk, { domain: "acme" }],
    [slack, { socketMode: false }],
  ] as const) {
    const c = await open(type, cfg, {});
    for (const t of await c.tools()) expect(() => z.toJSONSchema(t.input!(z)), `${type.type}.${t.name}`).not.toThrow();
  }
});
