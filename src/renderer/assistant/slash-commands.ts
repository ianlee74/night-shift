import GUIDE from "../../../docs/USER-GUIDE.md?raw";
import type { PageId, Params, ProjectScope, Viewing } from "../lib";
import { headings } from "../Markdown";
import { SETTINGS_TABS as SETTINGS_TAB_LIST } from "../../shared/nav";
import { sourceLabel } from "../cancel-choices";
import type { Action, EngineCommand, NewEntry, Pending, PlanLink, Skill, SkillList, WorkItem } from "./entries";
import { exec } from "./exec";
import { cancelBlocked, cancelTarget, COMMANDS, matchNamed, parseRun, parseWorkFilter, workId, type Named, type SlashCommand } from "./slash";

const SETTINGS_TABS = SETTINGS_TAB_LIST.map((t) => t.id as string);

const SCREENS: { name: string; page: PageId; params?: Params }[] = [
  { name: "Home", page: "overview" },
  { name: "Projects", page: "projects" },
  { name: "Work", page: "work" },
  { name: "Needs you", page: "needs" },
  { name: "Pipelines", page: "pipelines" },
  { name: "Spend", page: "usage" },
  { name: "AI calls", page: "runs" },
  { name: "Settings", page: "settings" },
  { name: "Help", page: "help" },
];

/** What runs a /command: no AI, unless the name is a skill's. */
export function slashCommands({
  project, viewing, paused, commands, loadCommands, skills, loadSkills, pipelines, onePipeline, go, openWork, add, note, setPending, startNew, runEngine, runSkill,
}: {
  project: ProjectScope;
  viewing: Viewing | null;
  skills: SkillList | null;
  loadSkills(): Promise<SkillList>;
  pipelines(): Promise<Named[]>;
  onePipeline(q: string, usage: string): Promise<Named | null>;
  go(page: PageId, params?: Params): void;
  paused: boolean;
  commands: EngineCommand[];
  loadCommands(): Promise<EngineCommand[]>;
  openWork(id: number): Action;
  add(e: NewEntry): unknown;
  note(text: string, tone?: "bad" | "ok", actions?: Action[]): void;
  setPending(p: Pending): void;
  startNew(): void;
  runEngine(cmd: string, args: Record<string, unknown>): Promise<void>;
  runSkill(s: Skill, rest: string): Promise<unknown>;
}) {
  const help = async (rest: string) => {
    const list = await loadSkills().catch(() => skills);
    const all = list?.skills ?? [];
    const q = rest.replace(/^\//, "").toLowerCase();
    if (!q) return void add({ kind: "help", skills: all });
    const c: SlashCommand | undefined = COMMANDS.find((x) => x.name === q);
    if (c) return void add({ kind: "help", skills: all, one: { usage: c.usage, summary: c.summary, detail: c.detail, ai: false } });
    const s = all.find((x) => x.name === q);
    if (s) {
      const detail = [
        s.kind === "ai"
          ? "Uses AI: one call, listed with its cost in AI calls."
          : s.kind === "design"
            ? "Carries on this conversation as a pipeline design: each message you send then is one call to the designer's AI, listed with its cost in AI calls."
            : s.kind === "report"
              ? "Carries on this conversation as an issue report: each message is one AI call; nothing is posted until you click File issue."
              : "Opens a screen in the app; nothing is asked until you send a message there.",
        s.data.length ? `Attaches: ${s.data.map((d) => d.cmd).join(", ")}.` : "",
        s.file ? `Your skill, from ${s.file}.` : "",
        s.problem ? `It can't run as written: ${s.problem}` : "",
      ]
        .filter(Boolean)
        .join(" ");
      return void add({ kind: "help", skills: all, one: { usage: s.usage, summary: s.summary, detail, ai: s.kind !== "opens" } });
    }
    const engine = (commands.length ? commands : await loadCommands()).find((x) => x.name.toLowerCase() === q);
    if (engine) return void add({ kind: "help", skills: all, one: { usage: `/run ${engine.name} [json]`, summary: engine.summary, detail: engine.access === "write" ? "It changes something, so /run asks you to confirm first." : "It only reads, so /run runs it straight away.", ai: false } });
    note(`Nothing is called "${rest}". /help lists the commands and skills.`, "bad");
  };

  const openByName = async (q: string) => {
    if (!q) return note("Open what? /open <name or work id>", "bad");
    const id = workId(q);
    if (id) {
      go("work", { id: String(id) });
      return note(`Opened work item #${id}.`);
    }
    const ok = <T,>(r: PromiseSettledResult<T[]>) => (r.status === "fulfilled" ? r.value : []);
    const [p, c, wk, pj] = await Promise.allSettled([pipelines(), exec<Named[]>("connector.list"), exec<WorkItem[]>("work.list", { limit: 300 }), exec<Named[]>("project.list")]);
    const things: (Named & { what: string; to: { page: PageId; params?: Params } })[] = [
      ...SCREENS.map((s) => ({ id: s.name, name: s.name, what: "screen", to: { page: s.page, params: s.params } })),
      ...SETTINGS_TABS.map((t) => ({ id: t, name: `Settings: ${t}`, what: "settings", to: { page: "settings" as const, params: { tab: t } } })),
      ...ok(pj).map((x) => ({ id: x.id, name: x.name, what: "project", to: { page: "projects" as const, params: { id: x.id } } })),
      ...ok(p).map((x) => ({ id: x.id, name: x.name, what: "pipeline", to: { page: "pipelines" as const, params: { id: x.id } } })),
      ...ok(c).map((x) => ({ id: x.id, name: x.name, what: "connector", to: { page: "settings" as const, params: { tab: "connectors", id: x.id } } })),
      ...ok(wk).map((x) => ({ id: `#${x.id}`, name: x.title, what: `work · ${x.stage}`, to: { page: "work" as const, params: { id: String(x.id) } } })),
    ];
    const hits = matchNamed(things, q);
    if (hits.length === 1) {
      go(hits[0]!.to.page, hits[0]!.to.params);
      return note(`Opened ${hits[0]!.name} (${hits[0]!.what}).`);
    }
    if (!hits.length) return note(`Nothing matches "${q}".`, "bad");
    note(
      `${hits.length} things match "${q}"${hits.length > 12 ? "; here are the first 12" : ""}:`,
      undefined,
      hits.slice(0, 12).map((h) => ({ label: `${h.name} (${h.what})`, go: h.to })),
    );
  };

  const work = async (rest: string) => {
    if (!rest) {
      go("work");
      return note("Opened Work.");
    }
    const id = workId(rest);
    if (id) {
      go("work", { id: String(id) });
      return note(`Opened work item #${id}.`);
    }
    const f = parseWorkFilter(rest);
    let pipeline: Named | null = null;
    if (f.pipeline) {
      pipeline = await onePipeline(f.pipeline, "/work [stage] [active] [pipeline]");
      if (!pipeline) return;
    }
    // A pipeline named outright is listed whatever its project; otherwise the chosen project's work only.
    const scoped = !!project.id && !pipeline;
    const found = await exec<WorkItem[]>("work.list", { stage: f.stage, active: f.active, pipeline: pipeline?.id, limit: scoped ? 500 : 50 });
    const items = scoped ? found.filter((w) => project.has(w.pipeline)).slice(0, 50) : found;
    const what = [f.active ? "active" : "", f.stage ?? "", pipeline ? `in ${pipeline.name}` : scoped ? `in ${project.name}` : ""].filter(Boolean).join(" ");
    add({
      kind: "work",
      title: `${items.length === 50 ? "The newest 50" : items.length} work item${items.length === 1 ? "" : "s"}${what ? `: ${what}` : ""}`,
      items,
      actions: [{ label: "Open in Work", go: { page: "work", params: { stage: f.stage, pipeline: pipeline?.id, active: f.active ? "1" : undefined } } }],
    });
  };

  const status = async () => {
    const [app, all, problems, needs] = await Promise.all([
      exec<{ version: string; paused: boolean; uptimeSec: number }>("app.status"),
      exec<{ active: { pipeline: string; stage: string; n: number }[]; needsYou: number; paused: boolean }>("engine.summary"),
      exec<{ key: string; text: string }[]>("engine.attention"),
      // The summary's "needs you" is one figure for the whole app; a project's is counted from the list.
      project.id ? exec<{ pipeline?: string }[]>("needs.list") : null,
    ]);
    const summary = needs ? { ...all, active: all.active.filter((r) => project.has(r.pipeline)), needsYou: needs.filter((n) => project.has(n.pipeline)).length } : all;
    // An intake's trouble belongs to its pipeline; the rest (providers, models, budgets) is shared.
    const attention = project.id ? problems.filter((a) => !a.key.startsWith("intake:") || project.has(a.key.split(":")[1])) : problems;
    const active = summary.active.reduce((n, r) => n + r.n, 0);
    add({
      kind: "result",
      title: "Status",
      value: {
        ...(project.id ? { project: project.name } : {}),
        state: summary.paused ? "Paused: no new work starts" : "Running",
        "active work": active,
        "needs you": summary.needsYou,
        problems: attention.length ? attention.map((a) => a.text) : "none",
        version: app.version,
      },
      actions: [...(summary.needsYou ? [{ label: "Open Needs you", go: { page: "needs" as PageId } }] : []), ...(active ? [{ label: "List active work", type: "/work active" }] : [])],
    });
    if (summary.active.length) add({ kind: "result", title: `Active work by pipeline and stage${project.id ? ` in ${project.name}` : ""}`, value: summary.active, columns: ["pipeline", "stage", "n"] });
  };

  return async (name: string, rest: string) => {
    switch (name) {
      case "":
      case "help":
        return help(name ? rest : "");
      case "home":
        go("overview");
        return note("Opened Home.");
      case "work":
        return work(rest);
      case "pipelines": {
        if (!rest) {
          go("pipelines");
          return note("Opened Pipelines.");
        }
        const p = await onePipeline(rest, "/pipelines [name]");
        if (!p) return;
        go("pipelines", { id: p.id });
        return note(`Opened the pipeline ${p.name}.`);
      }
      case "projects": {
        if (!rest) {
          go("projects");
          return note("Opened Projects.");
        }
        const all = await exec<Named[]>("project.list");
        const hits = matchNamed(all, rest);
        if (hits.length !== 1) return note(hits.length ? `"${rest}" matches ${hits.map((p) => p.name).join(", ")}. Be more specific.` : all.length ? `No project matches "${rest}". There ${all.length === 1 ? "is" : "are"}: ${all.map((p) => p.name).join(", ")}.` : "There are no projects yet.", "bad");
        go("projects", { id: hits[0]!.id });
        return note(`Opened the project ${hits[0]!.name}.`);
      }
      case "spend":
        go("usage");
        return note("Opened Spend.");
      case "guide": {
        if (!rest) {
          go("help");
          return note("Opened Help.");
        }
        const t = rest.toLowerCase();
        const all = headings(GUIDE).filter((h) => h.level > 1);
        const h = all.find((x) => x.text.toLowerCase() === t) ?? all.find((x) => x.text.toLowerCase().startsWith(t)) ?? all.find((x) => x.text.toLowerCase().includes(t));
        if (!h) {
          go("help");
          return note(`The guide has no heading about "${rest}"; opened Help, where you can search it.`);
        }
        go("help", { section: h.id });
        return note(`Opened Help at "${h.text}".`);
      }
      case "settings": {
        if (/^projects?$/i.test(rest)) {
          go("projects");
          return note("Projects has its own page now; opened it.");
        }
        // The old AI Providers and Models tabs are views of the AI tab now (Settings maps them).
        const old = /^providers?$/i.test(rest) ? "providers" : /^models?$/i.test(rest) ? "models" : undefined;
        const tab = old ? "ai" : rest ? SETTINGS_TABS.find((t) => t.startsWith(rest.toLowerCase())) : undefined;
        if (rest && !tab) return note(`Settings has no "${rest}" tab. Its tabs: ${SETTINGS_TABS.join(", ")}.`, "bad");
        go("settings", old ? { tab: old } : tab ? { tab } : undefined);
        return note(tab ? `Opened Settings: ${tab}.` : "Opened Settings.");
      }
      case "open":
        return openByName(rest);
      case "status":
        return status();
      case "needs": {
        const value = (await exec<{ pipeline?: string }[]>("needs.list")).filter((n) => project.has(n.pipeline));
        const where = project.id ? ` in ${project.name}` : "";
        return void add({ kind: "result", title: value.length ? `${value.length} waiting for you${where}` : `Nothing is waiting for you${where}`, value, columns: ["id", "work_id", "workTitle", "pipeline", "kind", "question"], actions: value.length ? [{ label: "Open Needs you", go: { page: "needs" } }] : undefined });
      }
      case "commands": {
        const q = rest.toLowerCase();
        const all = (await loadCommands()).filter((c) => !q || `${c.name} ${c.summary}`.toLowerCase().includes(q));
        return void add({ kind: "result", title: `${all.length} engine command${all.length === 1 ? "" : "s"}${q ? ` matching "${rest}"` : ""} (run one with /run <command> [json])`, value: all.map((c) => ({ command: c.name, changes: c.access === "write" ? "yes" : "", summary: c.summary })) });
      }
      case "pause":
      case "resume":
        if (rest.trim()) {
          const p = await onePipeline(rest, `/${name} [pipeline]`);
          if (!p) return;
          const open = [{ label: `Open ${p.name}`, go: { page: "pipelines" as const, params: { id: p.id } } }];
          if (name === "pause") {
            await exec("pipeline.pause", { id: p.id });
            return note(`Paused ${p.name}: it takes in nothing new; items already in it run through to the end. /resume ${p.name} lifts it. To hold its items too, /stop ${p.name}.`, "ok", open);
          }
          await exec("pipeline.resume", { id: p.id });
          return note(`Resumed ${p.name}.`, "ok", open);
        }
        if (name === "resume") {
          if (!paused) return note("Nothing is paused.");
          await exec("app.resume");
          return note("Resumed.", "ok");
        }
        if (paused) return note("Everything is already paused.");
        await exec("app.pause");
        return note("Paused: no new work starts anywhere. Running steps finish. /resume lifts it.", "ok");
      case "start":
      case "stop": {
        const p = await onePipeline(rest, `/${name} <pipeline>`);
        if (!p) return;
        const res = await exec<{ resumed?: boolean }>(name === "start" ? "pipeline.start" : "pipeline.stop", { id: p.id });
        const st = name === "start" ? await exec<{ pausedPipelines?: string[]; focus?: string[] | null }>("app.status") : null;
        const own = st?.pausedPipelines?.includes(p.id);
        const focusHeld = !!st?.focus && !st.focus.includes(p.id);
        return note(name === "start" ? `Started ${p.name}: it now takes in and works by itself.${paused ? " Everything is paused, though, so nothing starts until you /resume." : own ? ` It's paused, though: it takes nothing in until you /resume ${p.name}.` : focusHeld ? " It's held, though: Night Shift is running only some pipelines (ns run --only). Run all (the banner) or `ns pipeline focus --clear` lifts it." : ""}` : `Stopped ${p.name}: nothing new starts in it. Steps already running finish.${res?.resumed ? " Its pause is lifted too, so Start runs it." : ""}`, "ok", [{ label: `Open ${p.name}`, go: { page: "pipelines", params: { id: p.id } } }]);
      }
      case "check": {
        const p = await onePipeline(rest, "/check <pipeline>");
        if (!p) return;
        const r = await exec<{ new: number }>("pipeline.check-now", { id: p.id });
        return note(`Checked ${p.name}: ${r.new ? `${r.new} new item${r.new === 1 ? "" : "s"}` : "nothing new"}.`, "ok", r.new ? [{ label: "List its work", type: `/work ${p.id}` }] : undefined);
      }
      case "retry": {
        const [first = "", step] = rest.trim().split(/\s+/);
        const id = workId(first);
        if (!id) return note("Which work item? /retry <work id> [step]", "bad");
        if (step) {
          const r = await exec<{ version: number }>("work.retry-from", { id, step });
          return note(`Running #${id} again from ${step} on version ${r.version}.`, "ok", [openWork(id)]);
        }
        await exec("work.retry", { id });
        return note(`Retrying #${id}.`, "ok", [openWork(id)]);
      }
      case "cancel": {
        const t = cancelTarget(rest, viewing?.work ?? null);
        if ("error" in t) return note(t.error, "bad");
        const { id } = t;
        const [w, plan] = await Promise.all([
          exec<{ title?: string; stage: string; pipeline: string; origin?: { ref: string; data?: unknown } }>("work.show", { id }),
          exec<{ undo: PlanLink[]; manual: PlanLink[]; whenCancelled?: { name: string; steps: { name: string }[] } | null; pipelineGone?: boolean }>("work.undo-plan", { id }),
        ]);
        const blocked = cancelBlocked(w.stage);
        if (blocked) return note(`#${id} ${blocked}`, undefined, [openWork(id), { label: "Run it again", type: `/run work.run-again id=${id}` }]);
        return setPending({ type: "cancel", id, title: w.title ?? "", stage: w.stage, pipeline: w.pipeline, source: sourceLabel(w.origin), after: "retry", plan: { undo: plan?.undo ?? [], manual: plan?.manual ?? [], whenCancelled: plan?.whenCancelled ?? null, pipelineGone: !!plan?.pipelineGone } });
      }
      case "run": {
        const r = parseRun(rest);
        if ("error" in r) return note(r.error, "bad");
        const known = (commands.length ? commands : await loadCommands()).find((c) => c.name === r.cmd);
        if (!known) return note(`There is no command "${r.cmd}". /commands lists them.`, "bad");
        // Only a command known to read runs without asking.
        if (known.access === "read") return runEngine(r.cmd, r.args);
        return setPending({ type: "run", cmd: r.cmd, args: r.args, summary: known.summary });
      }
      case "skills":
        return void add({ kind: "skills", list: await loadSkills() });
      case "clear":
        return startNew();
      default: {
        // Read again, so a skill file saved a moment ago is found.
        const s = (await loadSkills().catch(() => skills))?.skills.find((x) => x.name === name);
        if (s) return runSkill(s, rest);
        return note(`There is no /${name}. /help lists the commands and skills.`, "bad");
      }
    }
  };
}
