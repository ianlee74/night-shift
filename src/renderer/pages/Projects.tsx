import { useState } from "react";
import { Err, Tabs } from "../components";
import { useCall, useNav, useProject } from "../lib";
import { leaving } from "../unsaved";
import { Log } from "./projects/Log";
import { Summary } from "./projects/Summary";
import { ProjectCards } from "./settings/ProjectCards";
import type { Project } from "./settings/project-model";
import { ProjectSettings } from "./settings/Projects";
import "./settings/settings.css";
import "./projects/projects.css";

/**
 * Projects: every project as a card; the chosen one shows its Summary (what was done, over a range),
 * its Log (what its pipelines wrote) and its Settings (name, pipelines, boundary, backup).
 */

const TABS = [
  { id: "summary", label: "Summary" },
  { id: "log", label: "Log" },
  { id: "settings", label: "Settings" },
] as const;
type Tab = (typeof TABS)[number]["id"];
const CONFIG = ["config.changed", "app.ready"];

export function Projects() {
  const nav = useNav();
  const scope = useProject();
  const projects = useCall<Project[]>("project.list", {}, CONFIG);
  const pipelines = useCall<{ id: string; name: string; project?: string }[]>("pipeline.list", {}, CONFIG);
  const status = useCall<{ pausedProjects?: string[] }>("app.status", {}, ["app.status", "app.ready"]);
  const list = projects.data ?? [];
  const [picked, setPicked] = useState<string | null>(nav.params.id ?? scope.id ?? null);
  const [tab, setTab] = useState<Tab>(TABS.some((t) => t.id === nav.params.tab) ? (nav.params.tab as Tab) : "summary");
  const current = list.find((p) => p.id === picked) ?? list[0];

  return (
    <div className="stack" data-testid="projects">
      <Err error={projects.error} />
      <ProjectCards
        projects={list}
        pipelines={pipelines.data ?? []}
        paused={status.data?.pausedProjects ?? []}
        current={current?.id}
        startAdding={nav.params.add === "1"}
        onPick={(id) => id !== current?.id && leaving(() => setPicked(id))}
        onMade={(id) =>
          leaving(() => {
            setPicked(id);
            setTab("settings");
          })
        }
      />
      {current ? (
        <>
          <Tabs tabs={TABS} value={tab} onChange={(v) => leaving(() => setTab(v as Tab))} label={current.name} />
          {tab === "summary" && <Summary key={current.id} id={current.id} />}
          {tab === "log" && <Log key={current.id} id={current.id} />}
          {tab === "settings" && <ProjectSettings key={current.id} p={current} onRemoved={() => setPicked(null)} />}
        </>
      ) : (
        <p className="quiet dim">No projects yet. Everything is shown together until you add one.</p>
      )}
    </div>
  );
}
