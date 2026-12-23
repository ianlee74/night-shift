import net from "node:net";
import { describe, expect, it } from "vitest";
import { createAzureDevOps } from "../src/azure-devops/client.js";
import { sendMail } from "../src/connectors/smtp.js";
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
  it("email: lost before the message went out, it wasn't sent; lost after, it may have been", async () => {
    expect(outageOf(await mail("HELLO"))).toBe("not-sent");
    expect(outageOf(await mail("BODY"))).toBe("no-answer");
  });
});
