import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import mcp from "../src/connectors/mcp.js";
import webSearch, { domainAllowed } from "../src/connectors/web-search.js";
import { htmlToText, tidyLines } from "../src/connectors/html-text.js";
import { isPrivateHost, outbound } from "../src/core/outbound.js";
import webhook, { webhookBody } from "../src/connectors/webhook.js";
import { marksOf } from "../src/core/step-errors.js";
import { Bridges } from "../src/core/bridge.js";
import { Engine } from "../src/core/engine.js";
import { MemorySecrets, secretName } from "../src/core/gateway.js";
import { Registry } from "../src/core/modules.js";
import { defineConnector, defineProvider, type ConnectorImpl, type ConnectorType, type ProviderRunRequest } from "../src/sdk/index.js";

/** Milestone 5: the MCP, web search and webhook connectors, and what a web search grant gives a run. */

const FAKE_MCP = path.resolve("test/fixtures/fake-mcp.mjs");
let cleanup: (() => unknown)[] = [];
afterEach(async () => {
  for (const c of cleanup.reverse()) await c();
  cleanup = [];
});

async function open(type: ConnectorType, config: unknown, secrets: Record<string, string> = {}): Promise<ConnectorImpl> {
  const impl = await type.create({ id: "c", name: "C", config: type.configSchema!(z).parse(config), secret: async (n) => secrets[n], log: () => {}, z });
  cleanup.push(() => impl.close?.());
  return impl;
}

function server(handler: http.RequestListener) {
  const s = http.createServer(handler);
  return new Promise<string>((resolve) =>
    s.listen(0, "127.0.0.1", () => {
      cleanup.push(() => new Promise((r) => s.close(r)));
      resolve(`http://127.0.0.1:${(s.address() as AddressInfo).port}`);
    }),
  );
}

const body = (req: http.IncomingMessage) =>
  new Promise<string>((resolve) => {
    let b = "";
    req.on("data", (c) => (b += c));
    req.on("end", () => resolve(b));
  });

describe("MCP connector", () => {
  const stdio = { transport: "stdio", command: process.execPath, args: [FAKE_MCP] };

  it("lists the server's tools, counts only listed tools as reads, and calls them", async () => {
    const c = await open(mcp, { ...stdio, readTools: ["echo", "e*v"], hideTools: ["secret_*"] });
    const tools = await c.tools();
    expect(tools.map((t) => [t.name, t.access])).toEqual([
      ["echo", "read"],
      ["env", "read"],
      ["boom", "write"],
      ["write_note", "write"],
      ["die", "write"],
    ]);
    expect(tools[0]!.inputSchema).toMatchObject({ required: ["text"] });
    expect(await c.call("echo", { text: "hi" })).toBe("echo: hi");
    expect(await c.call("write_note", { note: "n" })).toEqual({ saved: "n" });
    await expect(c.call("boom", {})).rejects.toThrow(/it broke/);
    await expect(c.call("secret_admin", {})).rejects.toThrow(/no tool/);
    expect(await c.status!()).toEqual({ ok: true, detail: "5 tools" });
  });

  it("trusts read-only hints only when asked, and writeTools always wins", async () => {
    const c = await open(mcp, { ...stdio, trustReadOnlyHints: true, writeTools: ["env"] });
    const access = Object.fromEntries((await c.tools()).map((t) => [t.name, t.access]));
    expect(access).toMatchObject({ echo: "read", env: "write", write_note: "write" });
  });

  it("passes secrets as environment variables and starts again after the server exits", async () => {
    const c = await open(mcp, { ...stdio, secretEnv: { TOKEN: "token" } }, { token: "s3cret" });
    expect(await c.call("env", {})).toBe("s3cret");
    await expect(c.call("die", {})).rejects.toThrow(/exited/);
    expect(await c.call("echo", { text: "back" })).toBe("echo: back");
  });

  it("speaks Streamable HTTP: session header, SSE replies and a secret bearer token", async () => {
    const seen: { auth?: string; session?: string; method: string }[] = [];
    const url = await server(async (req, res) => {
      if (req.method === "DELETE") return res.writeHead(204).end();
      const m = JSON.parse(await body(req));
      seen.push({ auth: req.headers.authorization, session: req.headers["mcp-session-id"] as string | undefined, method: m.method });
      if (m.id === undefined) return res.writeHead(202).end();
      const result =
        m.method === "initialize"
          ? { protocolVersion: "2025-06-18", capabilities: {}, serverInfo: { name: "h", version: "1" } }
          : m.method === "tools/list"
            ? { tools: [{ name: "lookup", inputSchema: { type: "object" }, annotations: { readOnlyHint: true } }] }
            : { content: [{ type: "text", text: `found ${m.params.arguments.q}` }] };
      if (m.method === "tools/call") {
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.end(`event: message\ndata: {"jsonrpc":"2.0","method":"notifications/progress","params":{}}\n\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: m.id, result })}\n\n`);
      } else {
        res.writeHead(200, { "content-type": "application/json", ...(m.method === "initialize" ? { "mcp-session-id": "sess-1" } : {}) });
        res.end(JSON.stringify({ jsonrpc: "2.0", id: m.id, result }));
      }
    });
    const c = await open(mcp, { transport: "http", url: `${url}/mcp`, secretHeaders: { Authorization: "token" }, readTools: ["lookup"] }, { token: "abc" });
    expect((await c.tools()).map((t) => t.access)).toEqual(["read"]);
    expect(await c.call("lookup", { q: "x" })).toBe("found x");
    expect(seen.every((s) => s.auth === "Bearer abc")).toBe(true);
    expect(seen[0]!.session).toBeUndefined();
    expect(seen.slice(1).every((s) => s.session === "sess-1")).toBe(true);
  });

  it("reaches AI runs through the bridge, where a read grant sees only read tools", async () => {
    const r = new Registry();
    r.register(mcp);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ns-mcp-"));
    const db = new DatabaseSync(path.join(dir, "t.db"));
    const e = new Engine({ db, home: dir, registry: r, secrets: new MemorySecrets() });
    cleanup.push(() => (e.gateway.closeAll(), db.close(), fs.rmSync(dir, { recursive: true, force: true })));
    e.store.putConfig("connector", { id: "srv", name: "Server", type: "mcp", config: { ...stdio, readTools: ["echo"] }, enabled: true });
    e.store.programs.approve(e.store.getConfig("connector", "srv")!);
    const worker = { id: "w", name: "W", grants: [{ connector: "srv", access: "read" as const }] };
    const b = new Bridges(e.gateway);
    const t = b.open({ worker, dryRun: false, connectors: ["srv"], workId: 1 });
    const list = await b.list(t);
    expect(list.map((x) => x.name)).toEqual(["srv__echo"]);
    expect(list[0]!.inputSchema).toMatchObject({ required: ["text"] });
    expect(await b.call(t, "srv__echo", { text: "via bridge" })).toBe("echo: via bridge");
    await expect(e.gateway.call({ worker }, "srv", "write_note", {})).rejects.toThrow(/only read access/);
  });
});

describe("Web search connector", () => {
  it("matches domains and refuses local addresses", () => {
    const cfg = { allowedDomains: ["docs.python.org", "*.mozilla.org"], blockedDomains: ["bad.mozilla.org"] };
    expect(domainAllowed(cfg, "docs.python.org")).toBe(true);
    expect(domainAllowed(cfg, "developer.mozilla.org")).toBe(true);
    expect(domainAllowed(cfg, "bad.mozilla.org")).toBe(false);
    expect(domainAllowed(cfg, "evil.com")).toBe(false);
    expect(domainAllowed({ allowedDomains: [], blockedDomains: ["x.com"] }, "a.x.com")).toBe(false);
    for (const h of ["localhost", "127.0.0.1", "10.1.2.3", "192.168.0.4", "172.20.0.1", "169.254.169.254", "[::1]", "printer", "nas.local"]) expect(isPrivateHost(h), h).toBe(true);
    for (const h of ["example.com", "8.8.8.8", "172.32.0.1"]) expect(isPrivateHost(h), h).toBe(false);
    expect(tidyLines(htmlToText("<p>Hi&amp;<script>alert(1)</script><b>there</b></p><style>x{}</style>"))).toBe("Hi& there");
  });

  it("native backend turns on the provider's web tools with domain rules, and has no bridge tools", async () => {
    const c = await open(webSearch, { allowedDomains: ["docs.python.org"], blockedDomains: ["evil.com"], maxSearchesPerItem: 3 });
    expect(await c.tools()).toEqual([]);
    expect(await c.runTools!()).toEqual({ tools: ["WebSearch", "WebFetch"], allowed: ["WebSearch", "WebFetch(domain:docs.python.org)"], denied: ["WebFetch(domain:evil.com)"] });
    expect(c.instructions).toMatch(/untrusted/);
    expect(c.instructions).toMatch(/at most 3 web searches/);
  });

  it("brave backend searches with the key, filters results by domain, and limits searches per item", async () => {
    let key: string | undefined;
    const base = await server((req, res) => {
      key = req.headers["x-subscription-token"] as string;
      const q = new URL(req.url!, "http://x").searchParams.get("q");
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ web: { results: [{ title: `About ${q}`, url: "https://ok.dev/a", description: "<b>good</b>" }, { title: "Bad", url: "https://blocked.dev/b", description: "x" }] } }));
    });
    const c = await open(webSearch, { backend: "brave", baseUrl: base, blockedDomains: ["blocked.dev"], maxSearchesPerItem: 2 }, { apiKey: "k1" });
    expect((await c.tools()).map((t) => [t.name, t.access])).toEqual([
      ["search", "read"],
      ["fetch", "read"],
    ]);
    expect(await c.runTools!()).toBeUndefined();
    expect(await c.call("search", { query: "zod", count: 5 }, { workId: 1 })).toEqual([{ title: "About zod", url: "https://ok.dev/a", snippet: "good" }]);
    expect(key).toBe("k1");
    await c.call("search", { query: "again", count: 5 }, { workId: 1 });
    await expect(c.call("search", { query: "third", count: 5 }, { workId: 1 })).rejects.toThrow(/used its 2 searches/);
    await c.call("search", { query: "other item", count: 5 }, { workId: 2 });
    await expect(c.call("fetch", { url: "http://127.0.0.1:1/x" }, { workId: 1 })).rejects.toThrow(/private network/);
    await expect(c.call("fetch", { url: "https://blocked.dev/x" }, { workId: 1 })).rejects.toThrow(/isn't an allowed domain/);
    await expect(c.call("fetch", { url: "file:///etc/passwd" }, { workId: 1 })).rejects.toThrow(/http and https/);
  });
});

describe("Webhook connector", () => {
  it("formats for Discord, Slack and Teams", () => {
    expect(webhookBody("discord", "hi", "T")).toEqual({ content: "**T**\nhi", allowed_mentions: { parse: [] } });
    expect(webhookBody("slack", "hi")).toEqual({ text: "hi" });
    expect(JSON.stringify(webhookBody("teams", "hi", "T"))).toContain("AdaptiveCard");
  });

  it("posts to the secret URL, refuses private addresses unless allowed, and never echoes the URL", async () => {
    const got: unknown[] = [];
    const url = await server(async (req, res) => {
      got.push(JSON.parse(await body(req)));
      res.writeHead(req.url === "/fail" ? 500 : 204).end();
    });
    const strict = await open(webhook, { format: "discord" }, { url: `${url}/hook` });
    await expect(strict.call("send", { text: "x" })).rejects.toThrow(/https/);
    const c = await open(webhook, { format: "discord", allowPrivate: true }, { url: `${url}/hook` });
    expect(await c.call("send", { text: "done!" })).toEqual({ sent: true });
    expect(got).toEqual([{ content: "done!", allowed_mentions: { parse: [] } }]);
    const bad = await open(webhook, { allowPrivate: true }, { url: `${url}/fail` });
    const err = await bad.call("send", { text: "x" }).catch((e: Error) => e.message);
    expect(err).toBe("The webhook answered 500");
  });

  it("mark what no retry can fix, and a page's own answer so an outage is waited for", async () => {
    const page = await open(webSearch, { backend: "brave", allowedDomains: ["ok.dev"], maxFetchesPerItem: 1 }, {});
    const why = (p: Promise<unknown>) => p.then(() => ({}), (e: Error) => ({ ...marksOf(e), said: e.message }));
    expect(await why(page.call("search", { query: "x" }, { workId: 1 }))).toMatchObject({ retry: false, said: expect.stringMatching(/needs its apiKey/) });
    expect(await why(page.call("fetch", { url: "https://other.dev/" }, { workId: 1 }))).toMatchObject({ retry: false });
    expect(await why(page.call("fetch", { url: "https://ok.dev/" }, { workId: 1 }))).toMatchObject({ retry: false, said: expect.stringMatching(/used its 1 page reads/) });
    const noUrl = await open(webhook, {}, {});
    expect(await why(noUrl.call("send", { text: "x" }))).toMatchObject({ retry: false });
    const odd = await open(webhook, {}, { url: "hooks.example/secret-part" });
    const e = (await odd.call("send", { text: "x" }).catch((x) => x)) as Error & { input?: string };
    expect(marksOf(e)).toMatchObject({ retry: false });
    expect(`${e.message} ${e.input ?? ""}`).not.toContain("secret-part");
  });
});

describe("Engine with M5 connectors", () => {
  const st = { runs: [] as ProviderRunRequest[] };
  const inbox = defineConnector({
    kind: "connector",
    type: "inbox",
    title: "Inbox",
    intakeQuery: (z) => z.object({}),
    create: () => ({
      tools: () => [],
      call: async () => ({}),
      intake: { poll: async () => ({ items: [], cursor: null }) },
    }),
  });
  const provider = defineProvider({
    kind: "provider",
    type: "cap",
    title: "Capture",
    create: () => ({
      ask: async () => ({ value: {} }),
      run: async (req) => (st.runs.push(req), { text: "ok" }),
    }),
  });

  function engine() {
    st.runs = [];
    const r = new Registry();
    for (const m of [inbox, provider, webSearch]) r.register(m);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ns-m5-"));
    const db = new DatabaseSync(path.join(dir, "t.db"));
    const secrets = new MemorySecrets();
    // The bridge is never started: the capture provider doesn't launch MCP servers.
    const e = new Engine({ db, home: dir, registry: r, secrets, bridge: () => ({ command: "unused", args: [], env: {} }) });
    cleanup.push(() => (db.close(), fs.rmSync(dir, { recursive: true, force: true })));
    const s = e.store;
    s.putConfig("connector", { id: "in", name: "Inbox", type: "inbox", config: {}, enabled: true });
    s.putConfig("connector", { id: "web", name: "Web", type: "web-search", config: { blockedDomains: ["evil.com"] }, enabled: true });
    s.putConfig("provider", { id: "p", name: "P", type: "cap", config: {}, isDefault: true });
    s.putConfig("pipeline", {
      id: "pl",
      name: "Inbox",
      running: false,
      retries: [60],
      triggers: [{ id: "in", kind: "connector", connector: "in" }],
      steps: [{ id: "look", name: "Look it up", kind: "build", mode: "agent", prompt: "look it up: {{title}}", grants: [{ connector: "web" }] }],
      edges: [{ from: "in", to: "look" }],
    } as never);
    const settle = async () => {
      for (let i = 0; i < 6; i++) (e.tick(), await e.idle());
    };
    return { e, s, settle, secrets };
  }

  it("gives runs the provider's web tools and the untrusted-content note from a web search grant", async () => {
    const { e, s, settle } = engine();
    const id = e.testItem("pl", undefined, { title: "research this" });
    await settle();
    expect(s.work(id)!.stage).toBe("done");
    const [run] = st.runs;
    expect(run!.tools).toEqual(expect.arrayContaining(["WebSearch", "WebFetch"]));
    expect(run!.allowedTools).toEqual(expect.arrayContaining(["WebSearch", "WebFetch"]));
    expect(run!.deniedTools).toEqual(["WebFetch(domain:evil.com)"]);
    expect(run!.system).toMatch(/untrusted content/);
    expect(secretName("connector", "web", "apiKey")).toBe("connector:web:apiKey");
  });
});
