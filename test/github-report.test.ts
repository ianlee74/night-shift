import { describe, expect, it } from "vitest";
import { createGitHub } from "../src/github/client.js";

/** The two calls /report's screenshot upload uses, against a fake fetch. */
function fake(routes: (method: string, url: string, body: any) => { status: number; json?: unknown }) {
  const seen: { method: string; url: string; body: any }[] = [];
  const fetchImpl = (async (url: string | URL, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    seen.push({ method, url: String(url), body });
    const r = routes(method, String(url), body);
    return new Response(JSON.stringify(r.json ?? {}), { status: r.status, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  return { seen, fetchImpl };
}

describe("ensureBranch and putFile", () => {
  it("creates the branch from the default branch on a 404", async () => {
    const f = fake((m, u) => {
      if (u.endsWith("/git/ref/heads/report-screenshots")) return { status: 404 };
      if (m === "GET" && u.endsWith("/repos/o/r")) return { status: 200, json: { default_branch: "main", full_name: "o/r", private: false } };
      if (u.endsWith("/git/ref/heads/main")) return { status: 200, json: { object: { sha: "abc123" } } };
      if (m === "POST" && u.endsWith("/git/refs")) return { status: 201, json: {} };
      return { status: 500 };
    });
    const gh = await createGitHub({ token: "t", fetch: f.fetchImpl, sleep: async () => {} });
    await gh.ensureBranch("o/r", "report-screenshots");
    const post = f.seen.find((s) => s.method === "POST")!;
    expect(post.body).toEqual({ ref: "refs/heads/report-screenshots", sha: "abc123" });
  });

  it("leaves a branch that exists alone", async () => {
    const f = fake(() => ({ status: 200, json: {} }));
    const gh = await createGitHub({ token: "t", fetch: f.fetchImpl, sleep: async () => {} });
    await gh.ensureBranch("o/r", "report-screenshots");
    expect(f.seen.map((s) => s.method)).toEqual(["GET"]);
  });

  it("puts a file as base64 at the path on the branch", async () => {
    const f = fake(() => ({ status: 201, json: {} }));
    const gh = await createGitHub({ token: "t", fetch: f.fetchImpl, sleep: async () => {} });
    await gh.putFile("o/r", "screenshots/a.png", "report-screenshots", Buffer.from("png").toString("base64"), "msg");
    const put = f.seen.find((s) => s.method === "PUT")!;
    expect(put.url).toContain("/repos/o/r/contents/screenshots/a.png");
    expect(put.body).toEqual({ message: "msg", content: Buffer.from("png").toString("base64"), branch: "report-screenshots" });
  });
});
