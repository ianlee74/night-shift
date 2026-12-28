import { type ChildProcess, spawn, execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { DEFAULT_RUN_TOOLS } from "../providers/claude-code.js";
import type { RunSkill } from "../sdk/index.js";
import { type AskQuestion, READ_REPO_TOOLS } from "./engine-common.js";
import type { Step } from "./graph.js";
import { rulePath, runAccess, scratchAccess } from "./projects.js";
import type { Engine } from "./engine.js";

/** The owner's way into a build from its Ask me: chat with its session, preview it, open its folder or its session. One part of the engine (engine.ts), which it reaches as `e`. */
export class BuildAccess {
  private readonly previews = new Map<number, ChildProcess>();

  constructor(private readonly e: Engine) {}

  // ───────────────────────── Ask me: the build's session, preview, folder ─────────────────────────

  /** What an open Ask me shows: its checklist, preview command and the build it's about. */
  askDetails(needsId: number) {
    const n = this.e.store.needs(needsId);
    if (!n) throw new Error(`No question #${needsId}`);
    const { type, ref, branchId } = this.e.needsTarget(n);
    if (type !== "ask" || !branchId) return null;
    const d = this.e.state(n.work_id, ref).get<{ checklist: string[]; preview: { command: string; args: string[] } | null; session: string | null; questions?: AskQuestion[]; goOn?: string | null }>(`ask:${branchId}`);
    const src = this.e.store.needsSource(needsId);
    return d ? { ...d, step: ref, source: src ? { ref: this.e.store.work(n.work_id)?.origin_ref ?? "", url: src.url ?? null, error: src.error ?? null } : null } : null;
  }

  /** The Ask me step that's waiting on the item, if any. */
  private openAsk(id: number) {
    const n = this.e.store.listNeeds({ open: true, workId: id }).find((x) => x.worker.startsWith("ask:"));
    if (!n) throw new Error(`#${id} has no question waiting for you`);
    const d = this.askDetails(n.id);
    return { needs: n, details: d };
  }

  /** The build session an Ask me is about: its `session` step, else the item's latest agent build. */
  buildSession(id: number) {
    const w = this.e.mustWork(id);
    const g = this.e.graphOf(w);
    const asked = (() => {
      try {
        return this.openAsk(id).details?.session ?? null;
      } catch {
        return null;
      }
    })();
    const builds = (g?.steps ?? []).filter((s) => s.kind === "build" && s.mode === "agent" && (!asked || s.id === asked));
    for (const s of builds.reverse()) {
      const rec = this.e.state(id, s.id).get<{ sessionId: string; cwd: string }>("ai.run");
      if (!rec) continue;
      const row = this.e.d.db.prepare("SELECT provider FROM ai_calls WHERE work_id = ? AND session_id = ? ORDER BY id DESC LIMIT 1").get(id, rec.sessionId) as { provider: string } | undefined;
      if (row) return { session: rec.sessionId, provider: row.provider, cwd: rec.cwd, step: s };
    }
    return null;
  }

  workDir(id: number) {
    const s = this.buildSession(id);
    const dir = s?.cwd ?? path.join(this.e.d.home, "workspaces", String(id));
    if (!fs.existsSync(dir)) throw new Error(`The work's folder is gone: ${dir}`);
    return dir;
  }

  /** Folders a path in the item's text may be relative to: its work folder, then its `worktree` field. Missing ones are left out. */
  workDirs(id: number): string[] {
    const out: string[] = [];
    try {
      out.push(this.workDir(id));
    } catch {
      /* no folder */
    }
    for (const x of this.e.agents.extraTrees(id)) if (!out.includes(x.dir) && fs.existsSync(x.dir)) out.push(x.dir);
    const wt = this.e.itemFields(this.e.mustWork(id)).worktree;
    if (typeof wt === "string" && wt && !out.includes(wt) && fs.existsSync(wt)) out.push(wt);
    return out;
  }

  private mustAsk(id: number) {
    this.e.mustWork(id);
    if (this.e.held.has(id)) throw new Error("You have its session open in Claude Code; close that window first");
    if (this.e.chatting.has(id)) throw new Error("It's still answering your message; wait for the reply or stop it");
    return this.openAsk(id);
  }

  /**
   * The plugin skills an agent step may use, staged for its run (see plugins.ts). A pick that's no
   * longer installed fails the step rather than running without it.
   */
  stepSkills(step: Step): RunSkill[] {
    if (!step.skills?.length || step.kind !== "build" || step.mode !== "agent") return [];
    const { skills, missing } = this.e.plugins.resolve(step.skills);
    if (missing.length) throw new Error(`"${step.name}" uses skills that aren't installed (Settings → Plugins): ${missing.join(", ")}`);
    return this.e.plugins.stage(skills);
  }

  /** Sends a message into the build's own session while an Ask me waits. The reply streams on `run.event`. */
  askChat(id: number, text: string) {
    const msg = text?.trim();
    if (!msg) throw new Error("Write a message");
    const { needs } = this.mustAsk(id);
    const s = this.buildSession(id);
    if (!s) throw new Error("This work has no AI session to talk to");
    const w = this.e.mustWork(id);
    const skills = this.stepSkills(s.step);
    const ac = new AbortController();
    this.e.chatting.set(id, ac);
    this.e.store.event(id, "verify", `You asked: ${msg}`);
    this.e.publish("work.changed", { id, stage: w.stage, from: w.stage });
    // A chat with a step that reads the owner's checkout stays read only: it writes only in the step's scratch folder.
    const scratch = s.step.workspace?.type === "repo" ? path.join(this.e.d.home, "workspaces", String(id), s.step.id) : undefined;
    // Otherwise it reads and changes what the build may, without the project's shell commands.
    const project = this.e.projectOf(w.pipeline);
    const acc = scratch ? scratchAccess(project, s.step.tools ?? READ_REPO_TOOLS, scratch) : runAccess(project, s.step.tools ?? DEFAULT_RUN_TOOLS, true);
    // The other repos the work changed are part of what you're asking about.
    const more = scratch ? [] : this.e.agents.extraTrees(id).map((x) => x.dir).filter((d) => d !== s.cwd && fs.existsSync(d));
    const edits = acc.allowed.includes("Edit(./**)");
    const allowedTools = [...acc.allowed, ...(project?.workspace ? more.flatMap((d) => [`Read(${rulePath(d)}/**)`, ...(edits ? [`Edit(${rulePath(d)}/**)`] : [])]) : [])];
    const addDirs = [...acc.addDirs, ...more];
    const writeDirs = [...acc.writeDirs, ...(edits || !project?.workspace ? more : [])];
    const task = this.e.taskOf(s.step, "build");
    const reply = this.e.ai
      .run(
        this.e.routeOf(s.step, task),
        { prompt: msg, cwd: s.cwd, sessionId: s.session, resume: true, tools: acc.tools, allowedTools, ...(addDirs.length ? { addDirs, writeDirs } : {}), ...(scratch ? { scratchDir: scratch } : {}), ...(skills.length ? { skills } : {}), mcpServers: {}, transcriptPath: path.join(this.e.d.home, "transcripts", String(id), `${s.session}.jsonl`), dryRun: false, signal: ac.signal, onEvent: (e) => this.e.publish("run.event", { workId: id, sessionId: s.session, chat: true, ...e }) },
        { pipeline: w.pipeline, worker: s.step.id, stage: "ask", workId: id, task },
      )
      .then((r) => void this.e.store.event(id, "verify", `Reply: ${r.text.trim().slice(0, 4000) || "(no text)"}`))
      .catch((e) => {
        const stopped = (e as { code?: string }).code === "aborted";
        this.e.store.event(id, stopped ? "note" : "error", stopped ? "You stopped the reply." : `The reply failed: ${(e as Error).message}`);
      })
      .finally(() => {
        this.e.chatting.delete(id);
        this.e.publish("work.changed", { id, stage: w.stage, from: w.stage, needs: needs.id });
      });
    this.e.track(reply);
    return { session: s.session };
  }

  askChatStop(id: number) {
    const c = this.e.chatting.get(id);
    if (!c) return false;
    c.abort();
    return true;
  }
  isChatting(id: number) {
    return this.e.chatting.has(id);
  }

  startPreview(id: number) {
    const { details } = this.openAsk(id);
    const pv = details?.preview;
    if (!pv) throw new Error("This question has no preview command");
    const cwd = this.workDir(id);
    this.stopPreview(id);
    const child = spawn(pv.command, pv.args, { cwd, stdio: "ignore", windowsHide: true, shell: false });
    this.previews.set(id, child);
    child.on("error", (e) => this.e.store.event(id, "error", `The preview didn't start: ${e.message}`));
    child.on("exit", (code) => {
      if (this.previews.get(id) === child) this.previews.delete(id);
      this.e.store.event(id, "note", `The preview stopped${code !== null ? ` (exit ${code})` : ""}.`);
    });
    this.e.store.event(id, "verify", `Started the preview: ${[pv.command, ...pv.args].join(" ")}`);
    return { started: true, cwd };
  }

  stopPreview(id: number) {
    const c = this.previews.get(id);
    if (!c) return false;
    this.previews.delete(id);
    if (process.platform === "win32" && c.pid) execFile("taskkill", ["/pid", String(c.pid), "/t", "/f"], () => {});
    else c.kill();
    return true;
  }
  previewRunning(id: number) {
    return this.previews.has(id);
  }

  openFolder(id: number) {
    const dir = this.workDir(id);
    const opener = process.platform === "win32" ? "explorer.exe" : process.platform === "darwin" ? "open" : "xdg-open";
    execFile(opener, [dir], () => {});
    return { dir };
  }

  /** Opens the build's own session in Claude Code; the item is held by you until the window closes. */
  async openSession(id: number) {
    this.mustAsk(id);
    const s = this.buildSession(id);
    if (!s) throw new Error("This work has no AI session to open");
    const w = this.e.mustWork(id);
    this.e.held.add(id);
    this.e.store.event(id, "verify", "You opened its session to work on it by hand.");
    this.e.publish("work.changed", { id, stage: w.stage, from: w.stage });
    const done = this.e.ai
      .openSession(s.provider, s.session, s.cwd)
      .then(() => this.e.store.event(id, "verify", "You closed the session."))
      .catch((e) => {
        this.e.store.event(id, "error", `Couldn't open the session: ${(e as Error).message}`);
        throw e;
      })
      .finally(() => {
        this.e.held.delete(id);
        this.e.publish("work.changed", { id, stage: w.stage, from: w.stage });
      });
    this.e.track(done.catch(() => {}));
    return { session: s.session, cwd: s.cwd };
  }
  isHeld(id: number) {
    return this.e.held.has(id);
  }
}
