import net from "node:net";
import { describe, expect, it } from "vitest";
import { createAzureDevOps } from "../src/azure-devops/client.js";
import { Conn, sendMail } from "../src/connectors/smtp.js";
import { outageOf } from "../src/core/step-errors.js";
import { createGitHub } from "../src/github/client.js";

/** Rules 2 to 4 of docs/STEP-STANDARD.md at the edge: a call that hangs ends, and its error says whether it may have happened. */

const hangs = (seen: (AbortSignal | null | undefined)[]) =>
  (async (_u: unknown, init?: RequestInit) => {
    seen.push(init?.signal);
    throw Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" });
  }) as unknown as typeof fetch;

describe("a call that gets no answer", () => {
  it("GitHub: has a time limit and may have happened", async () => {
    const seen: (AbortSignal | null | undefined)[] = [];
    const g = await createGitHub({ apiBase: "https://gh.test", token: "t", fetch: hangs(seen) });
    const e = await g.getIssue("o/r", 1).catch((x: unknown) => x);
    expect(seen[0]).toBeInstanceOf(AbortSignal);
    expect((e as Error).message).toMatch(/GitHub didn't answer/);
    expect(outageOf(e)).toBe("no-answer");
  });

  it("Azure DevOps: the same", async () => {
    const seen: (AbortSignal | null | undefined)[] = [];
    const a = createAzureDevOps({ base: "https://ado.test/o", auth: { mode: "secret", pat: "t" }, fetch: hangs(seen) });
    const e = await a.request("GET", "/_apis/projects").catch((x: unknown) => x);
    expect(seen[0]).toBeInstanceOf(AbortSignal);
    expect((e as Error).message).toMatch(/didn't answer/);
    expect(outageOf(e)).toBe("no-answer");
  });

  /** A mail server that hangs up at `at`. */
  const mail = async (at: "HELLO" | "BODY") => {
    const server = net.createServer((s) => {
      let body = false;
      s.on("error", () => {});
      if (at === "HELLO") return void s.end();
      s.write("220 hi\r\n");
      s.on("data", (d) => {
        const t = String(d);
        if (body) return void s.end();
        if (/^DATA/.test(t)) (body = true), s.write("354 go\r\n");
        else s.write("250 ok\r\n");
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    try {
      return await sendMail({ host: "127.0.0.1", port: (server.address() as net.AddressInfo).port, security: "none", from: "a@example.test", to: ["b@example.test"], subject: "s", text: "t", timeoutMs: 2000 } as never).catch((x: unknown) => x);
    } finally {
      server.close();
    }
  };
  it("email: a server that goes quiet while the connection is being encrypted is given up on in time", async () => {
    const socks: net.Socket[] = [];
    const server = net.createServer((s) => {
      socks.push(s.on("error", () => {}));
      s.write("220 hi\r\n");
      s.on("data", (d) => /^EHLO/.test(String(d)) ? s.write("250-hi\r\n250 STARTTLS\r\n") : /^STARTTLS/.test(String(d)) && s.write("220 go\r\n"));
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const from = Date.now();
    const e = await sendMail({ host: "127.0.0.1", port: (server.address() as net.AddressInfo).port, security: "starttls", from: "a@example.test", to: ["b@example.test"], subject: "s", text: "t", timeoutMs: 500 } as never).catch((x: unknown) => x);
    expect((e as Error).message).toMatch(/stopped answering/);
    expect(outageOf(e)).toBe("not-sent");
    expect(Date.now() - from).toBeLessThan(5000);
    for (const s of socks) s.destroy();
    server.close();
  });

  it("email: what came before the encryption doesn't count as an answer after it", async () => {
    let far!: net.Socket;
    const server = net.createServer((s) => void (far = s));
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const near = net.connect((server.address() as net.AddressInfo).port, "127.0.0.1");
    const c = new Conn(near, 5000);
    await new Promise((r) => near.once("connect", r));
    const go = c.read();
    await new Promise((r) => setTimeout(r, 50));
    far.write("220 go\r\n250 slipped in\r\n250 and ha");
    expect((await go).lines).toEqual(["go"]);
    c.detach();
    c.attach(near);
    const next = c.read();
    far.write("250 real\r\n");
    expect((await next).lines).toEqual(["real"]);
    c.close();
    server.close();
  });

  it("email: lost before the message went out, it wasn't sent; lost after, it may have been", async () => {
    expect(outageOf(await mail("HELLO"))).toBe("not-sent");
    expect(outageOf(await mail("BODY"))).toBe("no-answer");
  });
});
