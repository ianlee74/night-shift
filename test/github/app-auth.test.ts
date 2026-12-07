import { generateKeyPairSync, createVerify } from "node:crypto";
import { describe, expect, it } from "vitest";
import { AppTokens, normalisePem } from "../../src/github/app-auth.js";
import { createGitHub } from "../../src/github/client.js";

/** GitHub App sign-in against a fake API that checks the app's JWTs with its public key. */

const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const PEM = privateKey.export({ type: "pkcs1", format: "pem" }).toString();

function fakeApi(o: { installations?: { id: number; account: { login: string } }[]; repoInstall?: Record<string, number>; now: () => number }) {
  const calls: string[] = [];
  let issued = 0;
  const verify = (auth: string | null) => {
    const jwt = (auth ?? "").replace(/^Bearer /, "");
    const [h, b, sig] = jwt.split(".");
    const ok = createVerify("RSA-SHA256").update(`${h}.${b}`).verify(publicKey, Buffer.from(sig ?? "", "base64url"));
    const claims = JSON.parse(Buffer.from(b ?? "", "base64url").toString());
    const now = Math.floor(o.now() / 1000);
    return ok && claims.iss === "42" && claims.iat <= now && claims.exp > now && claims.exp - claims.iat <= 600;
  };
  const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { "content-type": "application/json" } });
  const f = (async (url: string | URL, init?: RequestInit) => {
    const u = new URL(String(url));
    const method = init?.method ?? "GET";
    const auth = new Headers(init?.headers).get("authorization");
    calls.push(`${method} ${u.pathname}`);
    if (u.pathname.startsWith("/app") || /\/installation$/.test(u.pathname)) {
      if (!verify(auth)) return json({ message: "bad jwt" }, 401);
      if (u.pathname === "/app") return json({ slug: "night-bot" });
      if (u.pathname === "/app/installations") return json(o.installations ?? []);
      const m = /^\/repos\/(.+)\/installation$/.exec(u.pathname);
      if (m) return o.repoInstall?.[m[1]!] ? json({ id: o.repoInstall[m[1]!] }) : json({ message: "Not Found" }, 404);
      const t = /^\/app\/installations\/(\d+)\/access_tokens$/.exec(u.pathname);
      if (t && method === "POST") return json({ token: `inst-${t[1]}-${++issued}`, expires_at: new Date(o.now() + 3600_000).toISOString() });
      return json({ message: "?" }, 404);
    }
    if (!/^Bearer inst-/.test(auth ?? "")) return json({ message: "Bad credentials" }, 401);
    if (u.pathname === "/repos/o/app") return json({ default_branch: "main", token: auth });
    if (u.pathname === "/users/night-bot%5Bbot%5D") return json({ id: 41, login: "night-bot[bot]" });
    return json({ message: "?" }, 404);
  }) as typeof fetch;
  return { f, calls, issued: () => issued };
}

describe("GitHub App sign-in", () => {
  it("puts a pasted key's line breaks back", () => {
    const flat = PEM.replace(/\n/g, " ");
    expect(normalisePem(flat)).toBe(PEM.endsWith("\n") ? PEM : `${PEM}\n`);
    expect(() => normalisePem("not a key")).toThrow(/isn't a PEM key/);
  });

  it("refuses a bad app id or key before calling GitHub", () => {
    expect(() => new AppTokens({ appId: "x", privateKey: PEM })).toThrow(/App id is a number/);
    expect(() => new AppTokens({ appId: "42", privateKey: "-----BEGIN RSA PRIVATE KEY-----\nAAAA\n-----END RSA PRIVATE KEY-----" })).toThrow(/can't be read/);
  });

  it("finds the installation from a repo, keeps its token until five minutes before it runs out, then renews it", async () => {
    const clock = { now: Date.UTC(2026, 11, 7, 9) };
    const api = fakeApi({ repoInstall: { "o/app": 7 }, now: () => clock.now });
    const t = new AppTokens({ appId: "42", privateKey: PEM, repos: ["o/gone", "o/app"], apiBase: "https://gh.test", fetch: api.f, now: () => clock.now });
    expect(await t.token()).toBe("inst-7-1");
    expect(await Promise.all([t.token(), t.token()])).toEqual(["inst-7-1", "inst-7-1"]);
    clock.now += 54 * 60_000;
    expect(await t.token()).toBe("inst-7-1");
    clock.now += 2 * 60_000;
    expect(await t.token()).toBe("inst-7-2");
    expect(api.calls.filter((c) => c.startsWith("POST"))).toHaveLength(2);
    expect(await t.botLogin()).toBe("night-bot[bot]");
  });

  it("uses the app's only installation, and asks which when there are several", async () => {
    const now = () => Date.UTC(2026, 11, 7, 9);
    const one = fakeApi({ installations: [{ id: 5, account: { login: "o" } }], now });
    expect(await new AppTokens({ appId: "42", privateKey: PEM, apiBase: "https://gh.test", fetch: one.f, now }).token()).toBe("inst-5-1");
    const two = fakeApi({ installations: [{ id: 5, account: { login: "o" } }, { id: 6, account: { login: "p" } }], now });
    await expect(new AppTokens({ appId: "42", privateKey: PEM, apiBase: "https://gh.test", fetch: two.f, now }).token()).rejects.toThrow(/installed on 2 accounts \(o, p\)/);
    expect(await new AppTokens({ appId: "42", privateKey: PEM, installationId: "6", apiBase: "https://gh.test", fetch: two.f, now }).token()).toBe("inst-6-1");
  });

  it("a client signed in as the app sends installation tokens, gets a new one on a 401, and reports the bot as its login", async () => {
    const clock = { now: Date.UTC(2026, 11, 7, 9) };
    const api = fakeApi({ installations: [{ id: 5, account: { login: "o" } }], now: () => clock.now });
    const tokens = new AppTokens({ appId: "42", privateKey: PEM, apiBase: "https://gh.test", fetch: api.f, now: () => clock.now });
    let revoked = false;
    const f = (async (url: string | URL, init?: RequestInit) => {
      // The first token is revoked after its first use.
      const auth = new Headers(init?.headers).get("authorization");
      if (revoked && auth === "Bearer inst-5-1") return new Response(JSON.stringify({ message: "Bad credentials" }), { status: 401 });
      const r = await api.f(url, init);
      if (auth === "Bearer inst-5-1") revoked = true;
      return r;
    }) as typeof fetch;
    const g = await createGitHub({ apiBase: "https://gh.test", fetch: f, now: () => clock.now, auth: { token: () => tokens.token(), invalidate: () => tokens.invalidate(), login: () => tokens.botLogin() } });
    expect((await g.repo("o/app")).default_branch).toBe("main");
    expect(((await g.repo("o/app")) as unknown as { token: string }).token).toBe("Bearer inst-5-2");
    expect(await g.viewerLogin()).toBe("night-bot[bot]");
    expect(await g.coAuthor()).toEqual({ name: "night-bot[bot]", email: "41+night-bot[bot]@users.noreply.github.com" });
    // Signed in with a token, there's no app to credit.
    expect(await (await createGitHub({ apiBase: "https://gh.test", fetch: f, token: "t" })).coAuthor()).toBeNull();
  });
});
