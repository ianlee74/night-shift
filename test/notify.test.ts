import net from "node:net";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import discord from "../src/connectors/discord.js";
import email from "../src/connectors/email.js";
import slack from "../src/connectors/slack.js";
import { buildMessage, cleanAddress, sendMail } from "../src/connectors/smtp.js";
import type { ConnectorImpl, ConnectorType } from "../src/sdk/index.js";

/** Notification channels: Discord, Email (SMTP) and Slack's send. */

let cleanup: (() => unknown)[] = [];
afterEach(async () => {
  for (const c of cleanup.reverse()) await c();
  cleanup = [];
  vi.unstubAllGlobals();
});

async function open(type: ConnectorType, config: unknown, secrets: Record<string, string> = {}): Promise<ConnectorImpl> {
  const impl = await type.create({ id: "c", name: "C", config: type.configSchema!(z).parse(config), secret: async (n) => secrets[n], log: () => {}, z });
  cleanup.push(() => impl.close?.());
  return impl;
}

/** A tiny SMTP server: records the commands and the message, optionally wants AUTH. */
function smtpServer(o: { auth?: string; rejectRcpt?: boolean } = {}) {
  const got = { commands: [] as string[], data: "", auth: "" };
  const s = net.createServer((c) => {
    c.setEncoding("utf8");
    let buf = "";
    let inData = false;
    c.write("220 fake ESMTP\r\n");
    c.on("data", (d: string) => {
      buf += d;
      for (;;) {
        if (inData) {
          const end = buf.indexOf("\r\n.\r\n");
          if (end < 0) return;
          got.data = buf.slice(0, end);
          buf = buf.slice(end + 5);
          inData = false;
          c.write("250 queued\r\n");
          continue;
        }
        const i = buf.indexOf("\r\n");
        if (i < 0) return;
        const line = buf.slice(0, i);
        buf = buf.slice(i + 2);
        got.commands.push(line.startsWith("AUTH") ? "AUTH …" : line);
        const verb = line.split(" ")[0]!.toUpperCase();
        if (verb === "EHLO") c.write(`250-fake\r\n${o.auth ? `250-AUTH ${o.auth}\r\n` : ""}250 8BITMIME\r\n`);
        else if (verb === "AUTH") {
          got.auth = Buffer.from(line.split(" ")[2] ?? "", "base64").toString("utf8");
          c.write("235 ok\r\n");
        } else if (verb === "MAIL") c.write("250 ok\r\n");
        else if (verb === "RCPT") c.write(o.rejectRcpt ? "550 no such user\r\n" : "250 ok\r\n");
        else if (verb === "DATA") {
          c.write("354 go\r\n");
          inData = true;
        } else if (verb === "QUIT") {
          c.write("221 bye\r\n");
          c.end();
        } else c.write("502 no\r\n");
      }
    });
  });
  return new Promise<{ port: number; got: typeof got }>((resolve) =>
    s.listen(0, "127.0.0.1", () => {
      cleanup.push(() => new Promise((r) => s.close(r)));
      resolve({ port: (s.address() as AddressInfo).port, got });
    }),
  );
}

describe("SMTP", () => {
  it("refuses addresses that could add a header or command", () => {
    expect(cleanAddress(" a@b.com ")).toBe("a@b.com");
    expect(() => cleanAddress("a@b.com>\r\nRCPT TO:<x@y.com")).toThrow(/isn't an email address/);
    expect(() => cleanAddress("not an address")).toThrow();
    const m = buildMessage({ from: "ns@b.com", to: ["me@b.com"], subject: "Hi\r\nBcc: x@y.com", text: "line\n.\nend ✓" });
    expect(m).not.toMatch(/^Bcc:/m);
    expect(m).toMatch(/^Subject: =\?UTF-8\?B\?|^Subject: Hi Bcc: x@y.com$/m);
  });

  it("sends a message through a local server, signing in with AUTH PLAIN", async () => {
    const { port, got } = await smtpServer({ auth: "PLAIN LOGIN" });
    const r = await sendMail({ host: "127.0.0.1", port, security: "none", username: "ns@b.com", password: "pw", from: "ns@b.com", to: ["me@b.com", "you@b.com"], subject: "Done: #4 ✓", text: "All good.\n.\nBye" });
    expect(r.accepted).toEqual(["me@b.com", "you@b.com"]);
    expect(got.auth).toBe("\0ns@b.com\0pw");
    expect(got.commands).toEqual(["EHLO night-shift.localhost", "AUTH …", "MAIL FROM:<ns@b.com>", "RCPT TO:<me@b.com>", "RCPT TO:<you@b.com>", "DATA", "QUIT"]);
    expect(got.data).toMatch(/^From: ns@b.com\r\nTo: me@b.com, you@b.com\r\nSubject: =\?UTF-8\?B\?/);
    const body = got.data.split("\r\n\r\n")[1]!.replace(/\r\n/g, "");
    expect(Buffer.from(body, "base64").toString("utf8")).toBe("All good.\r\n.\r\nBye");
  });

  it("says which recipient the server refused", async () => {
    const { port } = await smtpServer({ rejectRcpt: true });
    await expect(sendMail({ host: "127.0.0.1", port, security: "none", from: "ns@b.com", to: ["me@b.com"], subject: "x", text: "x" })).rejects.toThrow(/recipient me@b.com: 550/);
  });

  it("stops when the server doesn't offer the STARTTLS it was set to use, before any sign-in", async () => {
    const { port } = await smtpServer({ auth: "PLAIN" });
    await expect(sendMail({ host: "localhost", port, security: "starttls", username: "u", password: "p", from: "a@b.com", to: ["c@d.com"], subject: "x", text: "x" })).rejects.toThrow(/STARTTLS/);
  });
});

describe("Email connector", () => {
  it("sends to its configured recipients only", async () => {
    const { port, got } = await smtpServer();
    const c = await open(email, { host: "127.0.0.1", port, security: "none", from: "ns@b.com", to: ["me@b.com"], allowPrivate: true });
    const tools = await c.tools();
    expect(tools.map((t) => [t.name, t.access])).toEqual([["send", "write"]]);
    expect(tools[0]!.input!(z).safeParse({ text: "x", to: ["evil@x.com"] }).data).toEqual({ text: "x" });
    expect(await c.call("send", { text: "#4 is done.\nMore.", title: "Done" })).toEqual({ sent: true, to: ["me@b.com"] });
    expect(got.data).toMatch(/^Subject: Night Shift: Done$/m);
    expect((await c.status!()).ok).toBe(true);
  });

  it("refuses a private server or plain SMTP unless allowed, and needs the password when signing in", async () => {
    const c = await open(email, { host: "127.0.0.1", port: 25, security: "none", from: "ns@b.com", to: ["me@b.com"] });
    await expect(c.call("send", { text: "x" })).rejects.toThrow(/private network/);
    const g = await open(email, { host: "smtp.gmail.com", security: "tls", username: "me@gmail.com", from: "me@gmail.com", to: ["me@gmail.com"] });
    await expect(g.call("send", { text: "x" })).rejects.toThrow(/password secret/);
    expect(await g.status!()).toEqual({ ok: false, detail: "password secret isn't set" });
  });
});

describe("Discord connector", () => {
  const URL_ = "https://discord.com/api/webhooks/1/abc";

  it("posts to the webhook with mentions switched off", async () => {
    const calls: { url: string; body: any }[] = [];
    vi.stubGlobal("fetch", async (u: URL, init: RequestInit) => (calls.push({ url: String(u), body: JSON.parse(String(init.body)) }), new Response(null, { status: 204 })));
    const c = await open(discord, { username: "Night Shift" }, { url: URL_ });
    expect(await c.call("send", { text: "@everyone #4 is done", title: "Done" })).toEqual({ sent: true });
    expect(calls[0]!.url).toBe(URL_);
    expect(calls[0]!.body).toEqual({ content: "**Done**\n@everyone #4 is done", allowed_mentions: { parse: [] }, username: "Night Shift" });
  });

  it("only posts to Discord webhook URLs, and never shows the URL in errors", async () => {
    vi.stubGlobal("fetch", async () => new Response(null, { status: 404 }));
    const bad = await open(discord, {}, { url: "https://example.com/api/webhooks/1/abc" });
    await expect(bad.call("send", { text: "x" })).rejects.toThrow(/isn't a Discord webhook URL/);
    const c = await open(discord, {}, { url: URL_ });
    const err = await c.call("send", { text: "x" }).catch((e) => e as Error);
    expect(String(err)).toMatch(/Discord answered 404/);
    expect(String(err)).not.toContain("abc");
    expect((await (await open(discord, {})).status!()).ok).toBe(false);
  });

  it("Test asks Discord about the webhook without posting", async () => {
    const methods: string[] = [];
    vi.stubGlobal("fetch", async (_u: URL, init?: RequestInit) => (methods.push(init?.method ?? "GET"), Response.json({ name: "Builds" })));
    const c = await open(discord, {}, { url: URL_ });
    const ok = await c.status!();
    expect(ok.ok).toBe(true);
    expect(ok.detail).toMatch(/"Builds"/);
    expect(methods).toEqual(["GET"]);
    vi.stubGlobal("fetch", async () => Response.json({ name: "Builds", guild_id: "5", channel_id: "3" }));
    expect((await c.status!()).detail).toMatch(/"Builds", which posts to the channel https:\/\/discord\.com\/channels\/5\/3\. Nothing was posted/);
    vi.stubGlobal("fetch", async () => new Response(null, { status: 404 }));
    const gone = await c.status!();
    expect(gone.ok).toBe(false);
    expect(gone.detail).toMatch(/deleted or the URL is wrong/);
    expect(gone.detail).not.toContain("abc");
  });
});

describe("Slack send", () => {
  it("posts to the notice's channel or the default one, and says when there's neither", async () => {
    const posts: any[] = [];
    vi.stubGlobal("fetch", async (u: URL, init: RequestInit) => {
      posts.push({ method: String(u).split("/").pop(), body: Object.fromEntries(new URLSearchParams(String(init.body))) });
      return Response.json({ ok: true, channel: "C1", ts: "1.2" });
    });
    const c = await open(slack, { socketMode: false, notifyChannel: "C1" }, { botToken: "xoxb-test" });
    expect(await c.call("send", { text: "#4 is done", title: "Done" })).toMatchObject({ ts: "1.2" });
    expect(posts.at(-1)).toMatchObject({ method: "chat.postMessage", body: { channel: "C1", text: "*Done*\n#4 is done" } });
    await c.call("send", { text: "elsewhere", channel: "G7" });
    expect(posts.at(-1)).toMatchObject({ body: { channel: "G7", text: "elsewhere" } });
    const none = await open(slack, { socketMode: false }, { botToken: "xoxb-test" });
    await expect(none.call("send", { text: "x" })).rejects.toThrow(/Choose a Slack channel for this notice/);
    await none.call("send", { text: "y", channel: "C3" });
    expect(posts.at(-1)).toMatchObject({ body: { channel: "C3", text: "y" } });
  });
});

describe("docs/examples/notify-channel", () => {
  it("is a working notification channel", async () => {
    const path = "../docs/examples/notify-channel/index.mjs";
    const mod = (await import(/* @vite-ignore */ path)) as { default: ConnectorType[] };
    const calls: { url: string; headers: Record<string, string>; body: string }[] = [];
    vi.stubGlobal("fetch", async (u: URL, init: RequestInit) => (calls.push({ url: String(u), headers: init.headers as Record<string, string>, body: String(init.body) }), new Response(null, { status: 200 })));
    const c = await open(mod.default[0]!, {}, { topic: "ns-test_1" });
    expect((await c.tools()).map((t) => [t.name, t.access])).toEqual([["send", "write"]]);
    expect(await c.call("send", { text: "#4 is done", title: "Done ✓" })).toEqual({ sent: true });
    expect(calls[0]).toMatchObject({ url: "https://ntfy.sh/ns-test_1", body: "#4 is done", headers: { title: "Done  ", priority: "3" } });
    const bad = await open(mod.default[0]!, {}, { topic: "../x" });
    expect((await bad.status!()).ok).toBe(false);
  });
});
