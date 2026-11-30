import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import Fastify, { type FastifyInstance } from "fastify";
import fastifyStatic from "@fastify/static";
import type { Store } from "./store.js";
import type { Overview } from "./overview.js";
import type { NightShift } from "./nightShift.js";
import { registerActionRoutes } from "./api.js";
import { withQueueRows } from "./queueView.js";

/**
 * HTTP API + UI (SPEC §11). Listens on loopback only. Every /api route needs the install token,
 * and the Host header must be a loopback name, so a web page on another site can't reach the API
 * through DNS rebinding.
 */

export interface ServerDeps {
  store: Store;
  token: string;
  port: number;
  instance: string;
  startedAt: string;
  getOverview: () => Overview | null;
  refreshOverview: () => Promise<void>;
  shutdown: () => void;
  uiDir?: string;
  nightShift?: NightShift | null;
}

function tokenMatches(given: string | undefined, token: string): boolean {
  if (!given) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(token);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export function readOrCreateToken(file: string): string {
  if (fs.existsSync(file)) {
    const t = fs.readFileSync(file, "utf8").trim();
    if (/^[0-9a-f]{64}$/.test(t)) return t;
  }
  const t = crypto.randomBytes(32).toString("hex");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, t + "\n", { encoding: "utf8", mode: 0o600 });
  return t;
}

export async function buildServer(deps: ServerDeps): Promise<FastifyInstance> {
  const app = Fastify({ logger: false });
  const allowedHosts = new Set([`127.0.0.1:${deps.port}`, `localhost:${deps.port}`, `[::1]:${deps.port}`]);

  app.addHook("onRequest", async (req, reply) => {
    if (!allowedHosts.has(String(req.headers.host ?? "").toLowerCase())) {
      return reply.code(421).send({ error: "wrong host" });
    }
    if (!req.url.startsWith("/api/")) return;
    const auth = req.headers.authorization;
    const given = auth?.startsWith("Bearer ") ? auth.slice(7) : undefined;
    if (!tokenMatches(given, deps.token)) return reply.code(401).send({ error: "token required" });
  });

  app.addHook("onSend", async (_req, reply, payload) => {
    reply.header("x-content-type-options", "nosniff");
    reply.header("referrer-policy", "no-referrer");
    reply.header(
      "content-security-policy",
      "default-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'",
    );
    return payload;
  });

  app.get("/api/health", async () => ({
    ok: true,
    instance: deps.instance,
    startedAt: deps.startedAt,
    pid: process.pid,
  }));

  app.get("/api/overview", async () => ({
    instance: deps.instance,
    startedAt: deps.startedAt,
    overview: withQueueRows(deps.store, deps.getOverview()),
    activeRuns: deps.store.activeRuns(),
    recentEvents: deps.store.recentEvents(20),
  }));

  app.post("/api/overview/refresh", async () => {
    await deps.refreshOverview();
    return { overview: withQueueRows(deps.store, deps.getOverview()) };
  });

  app.get<{
    Querystring: { project?: string; job?: string; status?: string; q?: string; limit?: string; offset?: string };
  }>("/api/runs", async (req) => {
    const q = req.query;
    const num = (v: string | undefined, d: number) => {
      const n = Number(v);
      return Number.isInteger(n) && n >= 0 ? n : d;
    };
    return deps.store.listRuns({
      project: q.project || undefined,
      job: q.job || undefined,
      status: q.status || undefined,
      text: q.q?.slice(0, 200) || undefined,
      limit: num(q.limit, 50),
      offset: num(q.offset, 0),
    });
  });

  app.get<{ Params: { id: string } }>("/api/runs/:id", async (req, reply) => {
    const run = deps.store.getRun(req.params.id);
    if (!run) return reply.code(404).send({ error: "no such run" });
    return { run, events: deps.store.runEvents(run.id) };
  });

  if (deps.nightShift) registerActionRoutes(app, deps.nightShift);

  app.post("/api/shutdown", async () => {
    setTimeout(deps.shutdown, 50);
    return { ok: true };
  });

  if (deps.uiDir && fs.existsSync(path.join(deps.uiDir, "index.html"))) {
    await app.register(fastifyStatic, { root: deps.uiDir, index: ["index.html"] });
    app.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith("/api/")) return reply.code(404).send({ error: "not found" });
      return reply.sendFile("index.html");
    });
  } else {
    app.get("/", async (_req, reply) =>
      reply.type("text/plain").send("Night Shift is running. The UI isn't built: run `npm run build`."),
    );
  }

  return app;
}
