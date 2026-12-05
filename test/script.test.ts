import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import script, { parseItems } from "../src/connectors/script.js";
import type { ConnectorImpl } from "../src/sdk/index.js";

/** The Script connector: runs a fake intake script (node) and reads what it prints. */

const FAKE = path.resolve("test/fixtures/fake-script.mjs");
const SECRET = "s3cr3t-value";

let logs: string[] = [];
afterEach(() => {
  logs = [];
});

async function open(config: Record<string, unknown>, secrets: Record<string, string> = {}): Promise<ConnectorImpl> {
  return script.create({
    id: "s",
    name: "S",
    config: script.configSchema!(z).parse({ command: process.execPath, ...config }),
    secret: async (n) => secrets[n],
    log: (m) => logs.push(m),
    z,
  });
}

const poll = (impl: ConnectorImpl, query?: unknown) => impl.intake!.poll(query ?? {}, null);

describe("script connector", () => {
  it("reads JSON lines (with a BOM and blank lines)", async () => {
    const impl = await open({ args: [FAKE, "lines"] });
    const r = await poll(impl);
    expect(r.cursor).toBeNull();
    expect(r.items).toEqual([
      { ref: "a-1", title: "First", body: "one", url: "https://example.com/1", data: { n: 1 } },
      { ref: "2", title: "Second" },
    ]);
    expect((await impl.status!()).ok).toBe(true);
  });

  it("reads a JSON array", async () => {
    const r = await poll(await open({ args: [FAKE, "array"] }));
    expect(r.items.map((i) => i.ref)).toEqual(["a-1", "2"]);
  });

  it("takes empty output as no work", async () => {
    expect((await poll(await open({ args: [FAKE, "empty"] }))).items).toEqual([]);
  });

  it("adds a pipeline's extra arguments, unchanged and unsplit", async () => {
    const r = await poll(await open({ args: [FAKE, "args"] }), { args: ["queue one", "&& echo hi"] });
    expect(r.items[0]!.title).toBe("queue one && echo hi");
  });

  it("fills environment settings, secrets included", async () => {
    const impl = await open({ args: [FAKE, "env"], env: { PLAIN: "plain" }, secretEnv: { API_KEY: "token" } }, { token: SECRET });
    expect((await poll(impl)).items[0]!.title).toBe("plain|secret ok");
  });

  it("fails on a non-zero exit, takes nothing and never logs the secret", async () => {
    const impl = await open({ args: [FAKE, "fail"], secretEnv: { API_KEY: "token" } }, { token: SECRET });
    const err = await poll(impl).catch((e: Error) => e);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toMatch(/exited with 3: boom: key was \[secret\]/);
    expect((err as Error).message).not.toContain(SECRET);
    expect(logs.join("\n")).toContain("check failed");
    expect(logs.join("\n")).not.toContain(SECRET);
    const st = await impl.status!();
    expect(st.ok).toBe(false);
    expect(st.detail).not.toContain(SECRET);
  });

  it("recovers its status after a good check", async () => {
    const impl = await open({ args: [FAKE] });
    await poll(impl, { args: ["fail"] }).catch(() => {});
    expect((await impl.status!()).ok).toBe(false);
    await poll(impl, { args: ["array"] });
    expect(await impl.status!()).toEqual({ ok: true, detail: "last check found 2 items" });
  });

  it("fails on output that isn't JSON, taking none of the items", async () => {
    await expect(poll(await open({ args: [FAKE, "bad"] }))).rejects.toThrow(/line 2 of the output isn't valid JSON/);
  });

  it("fails on an item with no ref", async () => {
    await expect(poll(await open({ args: [FAKE, "noref"] }))).rejects.toThrow(/item 1 has no ref/);
  });

  it("scrubs secrets from a parse error", async () => {
    const impl = await open({ args: [FAKE, "badjson-secret"], secretEnv: { API_KEY: "token" } }, { token: SECRET });
    const err = (await poll(impl).catch((e: Error) => e)) as Error;
    expect(err.message).toMatch(/isn't valid/);
    expect(err.message).not.toContain(SECRET);
    expect(logs.join("\n")).not.toContain(SECRET);
  });

  it("stops a script that takes too long", async () => {
    const impl = await open({ args: [FAKE, "slow"], timeoutSec: 1 });
    await expect(poll(impl)).rejects.toThrow(/longer than 1 seconds/);
  });

  it("names a missing secret without running the script", async () => {
    const impl = await open({ args: [FAKE, "env"], secretEnv: { API_KEY: "token" } });
    await expect(poll(impl)).rejects.toThrow(/"token" secret isn't set/);
    expect((await impl.status!()).ok).toBe(false);
  });

  it("fails clearly when the program doesn't exist", async () => {
    const impl = await open({ command: "no-such-program-night-shift" });
    await expect(poll(impl)).rejects.toThrow(/can't start/);
  });

  it("parseItems checks every item", () => {
    expect(() => parseItems('[{"ref":"a","title":"A"},{"ref":"a","title":"B"}]')).toThrow(/repeats the ref/);
    expect(() => parseItems('{"ref":"a"}')).toThrow(/has no title/);
    expect(() => parseItems('{"ref":"a","title":"A","body":5}')).toThrow(/body must be text/);
    expect(() => parseItems('{"a":1}')).toThrow(/has no ref/);
    expect(parseItems('{"ref":"a","title":"A","version":"v2"}')).toEqual([{ ref: "a", title: "A", version: "v2" }]);
  });
});
