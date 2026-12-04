import fs from "node:fs";
import path from "node:path";
import type { FastifyInstance } from "fastify";
import { stringify } from "yaml";
import { AppSettingsSchema } from "./appSettings.js";
import { labelsFor, listQueue, readyQueue, triageQueue } from "./queue.js";
import type { NightShift, JobKey } from "./nightShift.js";
import { claimsOn, liveClaim } from "./coordinator.js";
import { parseRef, shortOf } from "./engine.js";
import { CONFIG_PATH } from "./projects.js";
import { parseProjectConfig } from "./projectConfig.js";
import { releaseNoteWorkflow } from "./templates.js";
import { screenshotsDirFor } from "./worktrees.js";

/** Settings PRs the app opens; found again by branch name, so no label is needed. */
const CONFIG_BRANCH_PREFIX = "nightshift/config-";
const IMAGE_TYPES: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp" };

/** API routes that act (milestones 2–6). All sit behind the token check in server.ts. */

const JOBS: JobKey[] = ["triage", "implementation", "pull_requests"];
const LABEL_COLORS: Record<string, string> = {
  needs_triage: "fbca04",
  ready: "0e8a16",
  question: "d876e3",
};

function bad(reply: { code: (n: number) => { send: (b: unknown) => unknown } }, msg: string, code = 400) {
  return reply.code(code).send({ error: msg });
}

export function registerActionRoutes(app: FastifyInstance, ap: NightShift) {
  const { store, gh } = ap.d;

  const project = (key: string) => ap.projects.get(key) ?? [...ap.projects.values()].find((p) => p.key.toLowerCase() === key.toLowerCase());

  app.get("/api/status", async () => ({
    instance: ap.d.instance,
    usagePausedUntil: ap.engine.usagePausedUntil?.toISOString() ?? null,
    signInProblem: ap.engine.signInProblem,
    machineCap: ap.reloadSettings().provider.machine_cap,
    running: ap.engine.handles.size,
    projects: ap.reloadSettings().projects.map((p) => ({
      repo: p.repo,
      enabled: p.enabled,
      automation: p.automation,
      paused: p.paused,
      error: ap.projectErrors.get(p.repo) ?? null,
    })),
  }));

  app.post<{ Body: { project?: string; job?: string } }>("/api/tick", async (req) => {
    const job = JOBS.includes(req.body?.job as JobKey) ? (req.body!.job as JobKey) : undefined;
    void ap.tick({ force: true, project: req.body?.project, job });
    return { ok: true };
  });

  // ----- pause / automation (this instance only) -----

  app.post<{ Body: { project: string; job?: string; paused: boolean } }>("/api/pause", async (req, reply) => {
    const { project: key, job, paused } = req.body ?? ({} as never);
    if (typeof paused !== "boolean") return bad(reply, "paused must be true or false");
    if (job && !JOBS.includes(job as JobKey)) return bad(reply, "unknown job");
    const s = ap.updateSettings((s) => {
      for (const p of s.projects) {
        if (key !== "*" && p.repo.toLowerCase() !== String(key).toLowerCase()) continue;
        const set = new Set(p.paused);
        for (const j of job ? [job as JobKey] : JOBS) paused ? set.add(j) : set.delete(j);
        p.paused = [...set];
      }
    });
    return { projects: s.projects };
  });

  app.post<{ Body: { project: string; on: boolean } }>("/api/automation", async (req, reply) => {
    if (typeof req.body?.on !== "boolean") return bad(reply, "on must be true or false");
    let found = false;
    ap.updateSettings((s) => {
      for (const p of s.projects) {
        if (p.repo.toLowerCase() === String(req.body.project).toLowerCase()) (p.automation = req.body.on), (found = true);
      }
    });
    if (!found) return bad(reply, "no such project", 404);
    store.addEvent({ project: req.body.project, kind: "automation", message: `Automation ${req.body.on ? "on" : "off"} on this machine` });
    return { ok: true };
  });

  // ----- queues: the owner's order (this machine) and "Start now" -----

  const QUEUE_JOBS = ["triage", "implementation"] as const;
  type QueueJob = (typeof QUEUE_JOBS)[number];

  app.put<{ Body: { project: string; job: string; refs: string[] } }>("/api/queue/order", async (req, reply) => {
    const { project: key, job, refs } = req.body ?? ({} as never);
    if (!QUEUE_JOBS.includes(job as QueueJob)) return bad(reply, "job must be triage or implementation");
    if (!Array.isArray(refs) || refs.length > 1000 || !refs.every((r) => typeof r === "string" && /^[\w.-]+\/[\w.-]+#\d+$/.test(r))) {
      return bad(reply, "refs must be a list of owner/name#number");
    }
    const entry = ap.reloadSettings().projects.find((p) => p.repo.toLowerCase() === String(key).toLowerCase());
    if (!entry) return bad(reply, "no such project", 404);
    store.setQueueOrder(entry.repo, job, refs);
    return { ok: true };
  });

  app.post<{ Body: { project: string; job: string; ref: string } }>("/api/queue/start", async (req, reply) => {
    const { project: key, job, ref } = req.body ?? ({} as never);
    if (!QUEUE_JOBS.includes(job as QueueJob)) return bad(reply, "job must be triage or implementation");
    if (typeof key !== "string" || typeof ref !== "string") return bad(reply, "project and ref are required");
    const r = await ap.startNow(key, job as QueueJob, ref);
    if ("error" in r) return bad(reply, r.error, 409);
    return { ok: true };
  });

  // ----- Needs you -----

  app.get("/api/needs-you", async () => ({ items: store.openNeedsYou() }));

  app.post<{ Params: { id: string }; Body: { text: string } }>("/api/needs-you/:id/answer", async (req, reply) => {
    const item = store.getNeedsYou(Number(req.params.id));
    if (!item || item.resolved_at) return bad(reply, "no such open item", 404);
    const text = String(req.body?.text ?? "").trim();
    if (!text || text.length > 20_000) return bad(reply, "answer text is required (max 20000 chars)");
    if (!item.ref.includes("/")) return bad(reply, "this item has no ticket or PR to answer on");
    if (/<!--\s*nightshift:/i.test(text)) return bad(reply, "answers can't contain Night Shift markers");
    const { repo, number } = parseRef(item.ref);
    const c = await gh.postComment(repo, number, text);
    store.addEvent({ project: item.project, run_id: item.run_id, kind: "answered", message: `Answered on ${item.ref}` });
    // Blocked / review / conflict items have no question marker; resume the run with the answer.
    if (item.kind !== "question" && item.run_id) {
      const run = store.getRun(item.run_id);
      if (run) {
        const resumed = await ap.engine.resume({ run, message: `A person replied: https://github.com/${repo}/issues/${number}#issuecomment-${c.id}. Read it and continue, then end with a run report.` });
        if (resumed) store.resolveNeedsYou({ id: item.id });
      }
    }
    void ap.tick({ force: true, project: item.project });
    return { ok: true, comment: c.id };
  });

  app.post<{ Params: { id: string } }>("/api/needs-you/:id/tested", async (req, reply) => {
    const item = store.getNeedsYou(Number(req.params.id));
    if (!item || item.resolved_at) return bad(reply, "no such open item", 404);
    if (item.kind !== "manual-review") return bad(reply, "only a manual-review item can be marked tested");
    const p = project(item.project);
    if (!p) return bad(reply, "project not loaded", 409);
    try {
      await ap.pullRequests.markTested(p, item.ref);
    } catch (e) {
      return bad(reply, (e as Error).message, 409);
    }
    void ap.tick({ force: true, project: item.project, job: "pull_requests" });
    return { ok: true };
  });

  app.post<{ Params: { id: string } }>("/api/needs-you/:id/dismiss", async (req, reply) => {
    const item = store.getNeedsYou(Number(req.params.id));
    if (!item) return bad(reply, "no such item", 404);
    store.resolveNeedsYou({ id: item.id });
    return { ok: true };
  });

  // ----- runs -----

  app.post<{ Params: { id: string } }>("/api/runs/:id/stop", async (req, reply) => {
    if (!ap.engine.handles.has(req.params.id)) return bad(reply, "run is not running here", 409);
    await ap.engine.stop(req.params.id);
    return { ok: true };
  });

  app.post<{ Params: { id: string }; Body: { message: string } }>("/api/runs/:id/send", async (req, reply) => {
    const run = store.getRun(req.params.id);
    if (!run) return bad(reply, "no such run", 404);
    const msg = String(req.body?.message ?? "").trim();
    if (!msg || msg.length > 20_000) return bad(reply, "message is required");
    if (ap.engine.handles.has(run.id)) return bad(reply, "the run is still going; send when it ends", 409);
    const id = await ap.engine.resume({ run, message: msg });
    if (!id) return bad(reply, "this run's session can't be resumed here (no worktree or session)", 409);
    return { run: id };
  });

  app.get<{ Params: { id: string }; Querystring: { tail?: string } }>("/api/runs/:id/transcript", async (req, reply) => {
    const run = store.getRun(req.params.id);
    if (!run?.transcript_path || !fs.existsSync(run.transcript_path)) return bad(reply, "no transcript", 404);
    const tail = Math.min(Number(req.query.tail) || 400, 2000);
    const lines = fs.readFileSync(run.transcript_path, "utf8").split("\n").filter(Boolean).slice(-tail);
    const items = lines.flatMap((l) => {
      try {
        return [summarizeEvent(JSON.parse(l))].filter(Boolean);
      } catch {
        return [];
      }
    });
    return { items, running: ap.engine.handles.has(run.id) };
  });

  app.get<{ Params: { id: string } }>("/api/runs/:id/screenshots", async (req, reply) => {
    const run = store.getRun(req.params.id);
    if (!run) return bad(reply, "no such run", 404);
    const dir = run.worktree ? screenshotsDirFor(run.worktree) : null;
    if (!dir || !fs.existsSync(dir)) return { items: [] };
    const items: { name: string; size: number; at: string; data: string }[] = [];
    let total = 0;
    const files = fs
      .readdirSync(dir)
      .filter((n) => IMAGE_TYPES[path.extname(n).toLowerCase()])
      .map((n) => ({ n, st: fs.statSync(path.join(dir, n)) }))
      .filter((f) => f.st.isFile())
      .sort((a, b) => a.st.mtimeMs - b.st.mtimeMs);
    for (const { n, st } of files) {
      // Sent inline: images can't carry the install token as a header. Capped per response.
      if (st.size > 8 * 1024 * 1024 || total + st.size > 40 * 1024 * 1024) continue;
      total += st.size;
      const type = IMAGE_TYPES[path.extname(n).toLowerCase()]!;
      items.push({ name: n, size: st.size, at: st.mtime.toISOString(), data: `data:${type};base64,${fs.readFileSync(path.join(dir, n)).toString("base64")}` });
    }
    return { items, dir };
  });

  app.get<{ Params: { id: string } }>("/api/runs/:id/context", async (req, reply) => {
    const run = store.getRun(req.params.id);
    if (!run) return bad(reply, "no such run", 404);
    const p = project(run.project);
    const children = store.listRuns({ limit: 500 }).rows.filter((r) => r.parent_run_id === run.id);
    const earlier = run.ticket && p ? await ap.engine.earlierRuns(p.cfg, run.ticket) : { runs: [], links: [] };
    return { earlier, children, short: run.ticket && p ? shortOf(p.cfg, run.ticket) : run.ticket };
  });

  // ----- pull requests -----

  app.get("/api/prs", async () => ({ projects: Object.fromEntries(ap.pullRequests.views) }));

  // ----- app settings (this machine) -----

  app.get("/api/settings/app", async () => ap.reloadSettings());

  app.put<{ Body: unknown }>("/api/settings/app", async (req, reply) => {
    const r = AppSettingsSchema.safeParse(req.body);
    if (!r.success) return bad(reply, r.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
    ap.updateSettings((s) => Object.assign(s, r.data));
    return ap.reloadSettings();
  });

  // ----- project settings (shared, saved by PR) -----

  const CONFIG_LIVE_MS = 60_000;
  const configLive = new Map<string, { at: number; data: { working: { ticket: string; job: string; instance: string; since: string }[]; openConfigPRs: { number: number; url: string; title: string }[]; secret: boolean | null; workflow: boolean | null } }>();
  app.addHook("onResponse", async (req) => {
    if (req.method !== "GET" && req.url.startsWith("/api/projects/")) configLive.clear();
  });
  app.get<{ Params: { key: string } }>("/api/projects/:key/config", async (req, reply) => {
    const key = decodeURIComponent(req.params.key);
    const entry = ap.reloadSettings().projects.find((p) => p.repo.toLowerCase() === key.toLowerCase());
    if (!entry) return bad(reply, "no such project", 404);
    const p = project(entry.repo);
    // The GitHub part is kept for a minute (and dropped after any change under /api/projects), so
    // open settings pages don't each cost a round of GitHub calls per poll (SPEC §2.4).
    const ckey = entry.repo.toLowerCase();
    let live = configLive.get(ckey);
    if (!live || Date.now() - live.at > CONFIG_LIVE_MS) {
      live = { at: Date.now(), data: await (async () => {
        const working: { ticket: string; job: string; instance: string; since: string }[] = [];
        const openConfigPRs = (await gh.listOpenPRs(entry.repo).catch(() => []))
          .filter((x) => x.headRefName.startsWith(CONFIG_BRANCH_PREFIX))
          .map((x) => ({ number: x.number, url: x.url, title: x.title }));
        // "Working now" from live claims on in-progress tickets.
        if (p) {
          for (const r of p.cfg.repos) {
            for (const issue of (await listQueue(gh, r.repo, triageQueue(p.cfg, r.repo)).catch(() => [])).filter((i) => i.assignees.length)) {
              const c = liveClaim(await claimsOn(gh, issue.repo, issue.number), "triage");
              if (c) working.push({ ticket: shortOf(p.cfg, `${issue.repo}#${issue.number}`), job: "triage", instance: c.instance, since: c.createdAt.toISOString() });
            }
            for (const issue of (await listQueue(gh, r.repo, readyQueue(p.cfg, r.repo)).catch(() => [])).filter((i) => i.assignees.length)) {
              const c = liveClaim(await claimsOn(gh, issue.repo, issue.number), "implement");
              if (c) working.push({ ticket: shortOf(p.cfg, `${issue.repo}#${issue.number}`), job: "implement", instance: c.instance, since: c.createdAt.toISOString() });
            }
          }
        }
        let secret: boolean | null = null;
        if (p?.cfg.release_notes) secret = await gh.secretExists(entry.repo, p.cfg.release_notes.secret).catch(() => null);
        const workflow = p?.cfg.release_notes ? await gh.workflowExists(entry.repo, p.cfg.release_notes.workflow).catch(() => null) : null;
        return { working, openConfigPRs, secret, workflow };
      })() };
      configLive.set(ckey, live);
    }
    const { working, openConfigPRs, secret, workflow } = live.data;
    return {
      repo: entry.repo,
      config: p?.cfg ?? null,
      yaml: p ? stringify(p.cfg, { lineWidth: 0 }) : null,
      error: ap.projectErrors.get(entry.repo) ?? null,
      override: entry.config_override ?? null,
      working,
      openConfigPRs,
      secretSet: secret,
      workflowInstalled: workflow,
    };
  });

  /** Saving project settings opens a PR (SPEC §6.4). Never merged by the app. */
  app.put<{ Params: { key: string }; Body: { yaml: string } }>("/api/projects/:key/config", async (req, reply) => {
    const key = decodeURIComponent(req.params.key);
    const p = project(key);
    if (!p) return bad(reply, "no such project (or its config doesn't load)", 404);
    const text = String(req.body?.yaml ?? "");
    const parsed = parseProjectConfig(text);
    if (!parsed.ok) return bad(reply, parsed.errors.join("; "));
    const marker = parsed.config.jobs.pull_requests.release?.batch_marker;
    const pr = await gh.openFilesPR(p.key, {
      branch: `${CONFIG_BRANCH_PREFIX}${Date.now().toString(36)}`,
      title: `Update Night Shift settings${marker ? ` ${marker}` : ""}`,
      body: `Project settings saved from Night Shift on ${ap.d.instance}. Review and merge by hand; the app never merges this PR.`,
      files: [{ path: CONFIG_PATH, content: text.endsWith("\n") ? text : text + "\n" }],
      labels: [],
    });
    store.addEvent({ project: p.key, kind: "config-pr", message: `Opened settings PR ${pr.url}` });
    return pr;
  });

  app.post<{ Params: { key: string } }>("/api/projects/:key/workflow", async (req, reply) => {
    const p = project(decodeURIComponent(req.params.key));
    if (!p?.cfg.release_notes) return bad(reply, "the project has no release_notes settings", 400);
    const marker = p.cfg.jobs.pull_requests.release?.batch_marker;
    const pr = await gh.openFilesPR(p.key, {
      branch: `${CONFIG_BRANCH_PREFIX}release-note-workflow-${Date.now().toString(36)}`,
      title: `Add the Night Shift release-note workflow${marker ? ` ${marker}` : ""}`,
      body: "Adds the workflow Night Shift runs to post release notes. It reads the webhook from an Actions secret, so no machine holds it. Review and merge by hand.",
      files: [{ path: `.github/workflows/${p.cfg.release_notes.workflow}`, content: releaseNoteWorkflow(p.cfg.release_notes.secret) }],
      labels: [],
    });
    return pr;
  });

  /** Write-only: the value goes to `gh secret set` on stdin and is never stored or echoed. */
  app.post<{ Params: { key: string }; Body: { value: string } }>("/api/projects/:key/secret", async (req, reply) => {
    const p = project(decodeURIComponent(req.params.key));
    if (!p?.cfg.release_notes) return bad(reply, "the project has no release_notes settings");
    const value = String(req.body?.value ?? "").trim();
    if (!/^https:\/\/(discord\.com|discordapp\.com)\/api\/webhooks\/\d+\/[\w-]+$/.test(value)) return bad(reply, "that doesn't look like a Discord webhook URL");
    const info = await gh.repo(p.key);
    if (!info.permissions?.admin) return bad(reply, "setting a repo secret needs admin rights on the repo", 403);
    await gh.setSecret(p.key, p.cfg.release_notes.secret, value);
    store.addEvent({ project: p.key, kind: "secret", message: `Set ${p.cfg.release_notes.secret}` });
    return { ok: true };
  });

  app.post<{ Params: { key: string } }>("/api/projects/:key/test-post", async (req, reply) => {
    const p = project(decodeURIComponent(req.params.key));
    if (!p?.cfg.release_notes) return bad(reply, "the project has no release_notes settings");
    if (!(await gh.workflowExists(p.key, p.cfg.release_notes.workflow))) return bad(reply, "the workflow isn't installed yet", 409);
    await gh.dispatchWorkflow(p.key, p.cfg.release_notes.workflow, p.defaultBranch, { tag: "test", note: "Test post from Night Shift.", test: "true" });
    return { ok: true };
  });

  app.post<{ Params: { key: string } }>("/api/projects/:key/labels", async (req, reply) => {
    const p = project(decodeURIComponent(req.params.key));
    if (!p) return bad(reply, "no such project", 404);
    const created: string[] = [];
    for (const r of p.cfg.repos) {
      const have = new Set((await gh.labelNames(r.repo)).map((l) => l.toLowerCase()));
      for (const [k, name] of Object.entries(labelsFor(p.cfg, r.repo))) {
        if (!name || k === "manual_review") continue; // people own the manual-review label
        if (have.has(name.toLowerCase())) continue;
        await gh.createLabel(r.repo, name, LABEL_COLORS[k] ?? "ededed", k.replace(/_/g, " "));
        created.push(`${r.short}:${name}`);
      }
    }
    return { created };
  });
}

/** Turns a stream-json event into a short line for the transcript view. */
export function summarizeEvent(ev: Record<string, unknown>): { kind: string; text: string } | null {
  const type = ev.type as string;
  if (type === "assistant" || type === "user") {
    const msg = ev.message as { content?: unknown } | undefined;
    const content = Array.isArray(msg?.content) ? (msg!.content as Record<string, unknown>[]) : [];
    const parts: string[] = [];
    for (const c of content) {
      if (c.type === "text") parts.push(String(c.text ?? ""));
      else if (c.type === "tool_use") parts.push(`→ ${c.name}: ${JSON.stringify(c.input ?? {}).slice(0, 300)}`);
      else if (c.type === "tool_result") {
        const t = typeof c.content === "string" ? c.content : JSON.stringify(c.content ?? "");
        parts.push(`← ${t.slice(0, 300)}`);
      }
    }
    if (!parts.length) return null;
    return { kind: type, text: parts.join("\n").slice(0, 4000) };
  }
  if (type === "result") return { kind: "result", text: String(ev.result ?? "").slice(0, 8000) };
  if (type === "system" && ev.subtype === "init") return { kind: "system", text: `Session started (${(ev.model as string) ?? "model"})` };
  if (type === "nightshift_exit") return { kind: "system", text: `Process exited with code ${ev.code}` };
  return null;
}
