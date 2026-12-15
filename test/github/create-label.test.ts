import { describe, expect, it } from "vitest";
import { createGitHub } from "../../src/github/client.js";
import { codeHostTools, RELATIONS } from "../../src/codehost/tools.js";
import { z } from "zod";

async function client(respond: (url: string, init: RequestInit) => Response) {
  const seen: { url: string; init: RequestInit }[] = [];
  const fetchFn = (async (url: string, init: RequestInit) => {
    seen.push({ url, init });
    return respond(url, init);
  }) as unknown as typeof fetch;
  let t = 1_000_000;
  const gh = await createGitHub({ apiBase: "https://gh.test", token: "t", fetch: fetchFn, now: () => t, sleep: async (ms) => void (t += ms) });
  return { gh, seen };
}

const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("create_label", () => {
  it("POSTs the label with its color and description", async () => {
    const { gh, seen } = await client(() => reply(201, { name: "ready" }));
    expect(await gh.createLabel("o/r", { name: "ready", color: "0e8a16", description: "Build these" })).toEqual({ created: true });
    expect(seen[0]!.url).toBe("https://gh.test/repos/o/r/labels");
    expect(seen[0]!.init.method).toBe("POST");
    expect(JSON.parse(String(seen[0]!.init.body))).toEqual({ name: "ready", color: "0e8a16", description: "Build these" });
  });

  it("uses GitHub's default grey without a color, and leaves out an empty description", async () => {
    const { gh, seen } = await client(() => reply(201, {}));
    await gh.createLabel("o/r", { name: "x" });
    expect(JSON.parse(String(seen[0]!.init.body))).toEqual({ name: "x", color: "ededed" });
  });

  it("counts an existing label as not created", async () => {
    const { gh } = await client(() => reply(422, { message: "Validation Failed", errors: [{ resource: "Label", code: "already_exists", field: "name" }] }));
    expect(await gh.createLabel("o/r", { name: "ready" })).toEqual({ created: false });
  });

  it("says plainly when the connection can't create labels", async () => {
    for (const status of [403, 404]) {
      const { gh } = await client(() => reply(status, { message: "nope" }));
      await expect(gh.createLabel("o/r", { name: "ready" })).rejects.toThrow("This connection can't create labels on o/r; use the script instead.");
    }
  });

  it("fails on another 422", async () => {
    const { gh } = await client(() => reply(422, { message: "Validation Failed", errors: [{ code: "invalid", field: "color" }] }));
    await expect(gh.createLabel("o/r", { name: "ready", color: "zzzzzz" })).rejects.toThrow(/422/);
  });

  it("is a write tool whose fields all have help", () => {
    const t = codeHostTools({ host: "GitHub", issue: "issue", labels: "labels", repo: "owner/name", where: "a repo", relations: RELATIONS }).find((x) => x.name === "create_label")!;
    expect(t.access).toBe("write");
    const shape = (t.input!(z) as z.ZodObject<Record<string, z.ZodType>>).shape;
    for (const [k, f] of Object.entries(shape)) expect(f.description, k).toBeTruthy();
    expect(Object.keys(shape)).toEqual(["repo", "name", "color", "description"]);
  });
});
