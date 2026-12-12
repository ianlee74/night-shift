import { generateKeyPairSync } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { sharedAppClient, type GitHub } from "../../src/github/client.js";

/** GitHub App clients are shared by installation, whatever repos the project lists. */

const PEM = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs1", format: "pem" }).toString();
const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { "content-type": "application/json" } });

/** repo → installation id; counts the lookups. */
function stubApi(installs: Record<string, number>) {
  const lookups: string[] = [];
  vi.stubGlobal("fetch", (async (url: string | URL) => {
    const m = /\/repos\/(.+)\/installation$/.exec(new URL(String(url)).pathname);
    if (!m) return json({ message: "?" }, 404);
    lookups.push(m[1]!);
    return installs[m[1]!] ? json({ id: installs[m[1]!] }) : json({ message: "Not Found" }, 404);
  }) as typeof fetch);
  return lookups;
}
afterEach(() => vi.unstubAllGlobals());

const make = () => {
  const made: string[] = [];
  return { made, fn: (_a: unknown, id: string) => (made.push(id), { id } as unknown as GitHub) };
};
const app = (repos: string[], extra: object = {}) => ({ appId: "1", privateKey: PEM, repos, ...extra });

describe("shared GitHub App client", () => {
  it("gives projects on one installation the same client, looking the installation up once per repo set", async () => {
    const lookups = stubApi({ "t1/a": 7, "t1/b": 7, "t1/c": 7 });
    const m = make();
    const one = await sharedAppClient(app(["t1/a", "t1/b"]), "https://t1.test", m.fn);
    const two = await sharedAppClient(app(["t1/b", "t1/c"]), "https://t1.test", m.fn);
    const again = await sharedAppClient(app(["t1/a", "t1/b"]), "https://t1.test", m.fn);
    expect(two).toBe(one);
    expect(again).toBe(one);
    expect(m.made).toEqual(["7"]);
    expect(lookups).toEqual(["t1/a", "t1/b"]);
  });

  it("gives different installations different clients", async () => {
    stubApi({ "t2/a": 7, "t2/z": 8 });
    const m = make();
    const one = await sharedAppClient(app(["t2/a"]), "https://t2.test", m.fn);
    const two = await sharedAppClient(app(["t2/z"]), "https://t2.test", m.fn);
    expect(two).not.toBe(one);
    expect(m.made).toEqual(["7", "8"]);
  });

  it("uses a given installation id without a lookup, and shares with a project that found the same one", async () => {
    const lookups = stubApi({ "t3/a": 9 });
    const m = make();
    const given = await sharedAppClient(app([], { installationId: "9" }), "https://t3.test", m.fn);
    const found = await sharedAppClient(app(["t3/a"]), "https://t3.test", m.fn);
    expect(found).toBe(given);
    expect(lookups).toEqual(["t3/a"]);
  });

  it("surfaces a failed lookup and tries again next time", async () => {
    stubApi({});
    const m = make();
    // No repo knows the app, and listing installations isn't stubbed: it fails.
    await expect(sharedAppClient(app(["t4/a"]), "https://t4.test", m.fn)).rejects.toThrow();
    stubApi({ "t4/a": 3 });
    await expect(sharedAppClient(app(["t4/a"]), "https://t4.test", m.fn)).resolves.toBeTruthy();
  });
});
