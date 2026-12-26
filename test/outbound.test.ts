import http from "node:http";
import type { AddressInfo } from "node:net";
import zlib from "node:zlib";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { htmlToText as azureText } from "../src/connectors/azure-devops.js";
import { htmlToText, tidyLines } from "../src/connectors/html-text.js";
import { isPrivateHost, outbound, readStart } from "../src/core/outbound.js";
import webSearch from "../src/connectors/web-search.js";
import webhook from "../src/connectors/webhook.js";
import { marksOf, outageOf } from "../src/core/step-errors.js";

/** Web requests to addresses somebody else may have picked, and the HTML that comes back. */

let close: (() => void)[] = [];
afterEach(() => {
  for (const c of close) c();
  close = [];
});
/** A server on this PC, and requests that reach it as if `*.example` were public names. */
async function server(handler: http.RequestListener) {
  const s = http.createServer(handler);
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  close.push(() => (s.closeAllConnections(), s.close()));
  return (s.address() as AddressInfo).port;
}
const here = async () => [{ address: "127.0.0.1", family: 4 }];

describe("an address on this PC or a private network", () => {
  it("is refused by name, by address and by what the name leads to", async () => {
    let hits = 0;
    const port = await server((_q, r) => (hits++, r.end("secret")));
    for (const h of ["localhost", "localhost.", "127.0.0.1", "0x7f.1", "[::1]", "[::ffff:127.0.0.1]", "printer", "nas.local.", "db.internal"]) {
      expect(isPrivateHost(new URL(`http://${h}/`).hostname), h).toBe(true);
      await expect(outbound(`http://${h}:${port}/`), h).rejects.toThrow(/private network/);
    }
    const e = await outbound(`http://rebind.example:${port}/`, { lookup: here }).catch((x) => x);
    expect(e.message).toMatch(/private network/);
    expect(marksOf(e).retry).toBe(false);
    // One private address among public ones is enough.
    await expect(outbound(`http://two.example:${port}/`, { lookup: async () => [{ address: "93.184.216.34", family: 4 }, { address: "10.0.0.1", family: 4 }] })).rejects.toThrow(/private network/);
    expect(hits).toBe(0);
    expect(await (await outbound(`http://rebind.example:${port}/`, { lookup: here, allowPrivate: true })).text()).toBe("secret");
  });

  it("is refused where a redirect leads, and every hop is checked", async () => {
    const seen: string[] = [];
    const port = await server((q, r) => (q.url === "/" ? r.writeHead(302, { location: "/next" }).end() : r.end("ok")));
    const r = await outbound(`http://a.example:${port}/`, { lookup: here, allowPrivate: true, check: (u) => void seen.push(u.pathname) });
    expect([r.status, await r.text(), new URL(r.url).pathname]).toEqual([200, "ok", "/next"]);
    expect(seen).toEqual(["/", "/next"]);
    const refuse = (u: URL) => {
      if (u.pathname === "/next") throw new Error("not there");
    };
    await expect(outbound(`http://a.example:${port}/`, { lookup: here, allowPrivate: true, check: refuse })).rejects.toThrow("not there");
  });
});

it("private addresses can be allowed for some sites only, asked again where a redirect leads", async () => {
  const port = await server((q, r) => (q.url === "/" ? r.writeHead(302, { location: `http://other.example:${port}/x` }).end() : r.end("ok")));
  const asked: string[] = [];
  const only = (host: string) => (u: URL) => (asked.push(u.hostname), u.hostname === host);
  await expect(outbound(`http://named.example:${port}/`, { lookup: here, allowPrivate: only("named.example") })).rejects.toThrow(/other\.example is on this machine or a private network/);
  expect(asked).toEqual(["named.example", "other.example"]);
  expect(await (await outbound(`http://named.example:${port}/x`, { lookup: here, allowPrivate: only("named.example") })).text()).toBe("ok");
  await expect(outbound(`http://localhost:${port}/x`, { allowPrivate: only("named.example") })).rejects.toThrow(/private network/);
  expect(await (await outbound(`http://localhost:${port}/x`, { allowPrivate: only("localhost") })).text()).toBe("ok");
});

describe("a redirect", () => {
  it("to another site carries no key, whatever its header is called", async () => {
    const got: http.IncomingHttpHeaders[] = [];
    const other = await server((q, r) => (got.push(q.headers), r.end("ok")));
    const port = await server((q, r) => (got.push(q.headers), r.writeHead(307, { location: q.url === "/same" ? "/x" : `http://b.example:${other}/` }).end()));
    const headers = { "x-api-key": "k", authorization: "Bearer t", accept: "text/plain", "content-type": "application/json" };
    await outbound(`http://a.example:${port}/`, { lookup: here, allowPrivate: true, method: "POST", body: "{}", headers });
    expect(got[0]).toMatchObject(headers);
    expect(got[1]).toMatchObject({ accept: "text/plain", "content-type": "application/json", "content-length": "2" });
    expect(got[1]).not.toHaveProperty("x-api-key");
    expect(got[1]).not.toHaveProperty("authorization");
  });

  it("ends after a few", async () => {
    const port = await server((_q, r) => r.writeHead(302, { location: "/" }).end());
    await expect(outbound(`http://a.example:${port}/`, { lookup: here, allowPrivate: true })).rejects.toThrow(/too many times/);
  });
});

describe("the answer", () => {
  const packed = (n: number) => zlib.gzipSync(Buffer.alloc(n, "a"));
  it("is unpacked, and given up on once it's too big", async () => {
    const port = await server((q, r) => r.writeHead(200, { "content-encoding": "gzip" }).end(packed(q.url === "/big" ? 5_000_000 : 5)));
    const o = { lookup: here, allowPrivate: true, maxBytes: 1_000_000 };
    expect(await (await outbound(`http://a.example:${port}/`, o)).text()).toBe("aaaaa");
    await expect((await outbound(`http://a.example:${port}/big`, o)).text()).rejects.toThrow(/over 1 MB/);
    expect(await readStart(await outbound(`http://a.example:${port}/big`, { lookup: here, allowPrivate: true }), 10)).toEqual({ text: "aaaaaaaaaa", cut: true });
  });

  it("that doesn't come, or stops half-way, ends as a time-out or an outage", async () => {
    const port = await server((q, r) => {
      if (q.url === "/slow") r.writeHead(200).write("a");
      if (q.url === "/cut") (r.writeHead(200, { "content-length": "10" }).write("a"), setTimeout(() => q.socket.destroy(), 50));
    });
    const get = (p: string, ms = 5000) => outbound(`http://a.example:${port}${p}`, { lookup: here, allowPrivate: true, signal: AbortSignal.timeout(ms) });
    expect((await get("/never", 100).catch((e) => e)).name).toBe("TimeoutError");
    expect((await get("/slow", 300).then((r) => r.text()).catch((e) => e)).name).toBe("TimeoutError");
    expect(outageOf(await get("/cut").then((r) => r.text()).catch((e) => e))).toBe("no-answer");
    const gone = await outbound("http://127.0.0.1:1/", { allowPrivate: true }).catch((e) => e);
    expect(outageOf(gone)).toBe("not-sent");
  });
});

describe("the connectors that use it", () => {
  const open = async (type: typeof webSearch, config: unknown, secrets: Record<string, string>) => type.create({ id: "c", name: "C", config: type.configSchema!(z).parse(config), secret: async (n) => secrets[n], log: () => {}, z });

  it("web pages: a name with a dot at the end, and one blocked by domain", async () => {
    const c = await open(webSearch, { backend: "brave", blockedDomains: ["bad.dev"] }, { apiKey: "k" });
    await expect(c.call("fetch", { url: "http://localhost.:1/" }, { workId: 1 })).rejects.toThrow(/private network/);
    // Your own search service may be on your network; that says nothing about the pages.
    const own = await open(webSearch, { backend: "brave", baseUrl: "http://127.0.0.1:1" }, { apiKey: "k" });
    await expect(own.call("fetch", { url: "http://localhost.:1/" }, { workId: 1 })).rejects.toThrow(/private network/);
    await expect(c.call("fetch", { url: "https://www.bad.dev./" }, { workId: 1 })).rejects.toThrow(/isn't an allowed domain/);
  });

  it("a webhook on this PC is refused unless allowed, without showing the address", async () => {
    const c = await open(webhook as never, { format: "json" }, { url: "https://127.0.0.1:1/hook/SECRET" });
    const e = (await c.call("send", { text: "x" }).catch((x: unknown) => x)) as Error;
    expect(e.message).toMatch(/turn on Allow a local address/);
    expect(e.message).not.toMatch(/SECRET|127/);
  });
});

describe("HTML as text", () => {
  it("reads a page made to be slow in no time", () => {
    vi.setConfig({ testTimeout: 20_000 });
    const slow = ["<script>", "<!--", "<", "<a ", "<style", "\n ", "<svg><svg ", "&", "</", "<script></scrip"].map((x) => x.repeat(Math.ceil(2_000_000 / x.length)));
    for (const s of slow) {
      const from = Date.now();
      tidyLines(htmlToText(s));
      azureText(s);
      expect(Date.now() - from, s.slice(0, 16)).toBeLessThan(2000);
    }
  });

  it("keeps the text and leaves out what isn't", () => {
    expect(tidyLines(htmlToText("<h1>T</h1><p>a &lt;b&gt; &amp;amp; c<br>d</p><script>var x = '</p>'</script><!-- no --> 1 < 2 <STYLE>x</STYLE>end<svg/>!"))).toBe("T\na <b> &amp; c\nd\n1 < 2 end !");
    expect(azureText("<div>One<b>Two</b></div><ul><li>a</li><li>b</li></ul>&nbsp;x")).toBe("OneTwo\n- a\n- b\n x");
    // Not ended: nothing after it is text.
    expect(tidyLines(htmlToText("a<script>b"))).toBe("a");
  });
});
