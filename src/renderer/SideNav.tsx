import { useEffect, useRef, useState } from "react";
import { cls, type Nav, type ProjectScope, type Section } from "./lib";
import { navGroups, projectInitials } from "../shared/nav";
import { AllProjectsIcon, CheckIcon, NAV_ICON_VIEWS } from "./icons";
import { LimitsMeter } from "./LimitsMeter";

const PROJECT_TITLE = "Show one project everywhere: Home, Work, Pipelines and Spend follow it.";

/** The rail down the left: the project avatar, a tile per section, Settings and Help at the bottom. */
export function SideNav({ section, needCount, project, nav }: { section: Section; needCount: number; project: ProjectScope; nav: Nav }) {
  const { main, foot } = navGroups();
  const tile = (s: Section) => {
    const Icon = NAV_ICON_VIEWS[s.icon];
    const on = s.id === section.id;
    const badge = s.id === "work" && needCount > 0;
    return (
      <button key={s.id} className={cls("nav", on && "on")} aria-current={on ? "page" : undefined} onClick={() => nav.go(s.views[0].id)}>
        <span className="nav-icon">
          <Icon size={22} />
          {badge && (
            <span className="badge amber nav-bubble" title={`${needCount} waiting for you`}>
              {needCount}
            </span>
          )}
        </span>
        <span className="nav-label">{s.label}</span>
      </button>
    );
  };
  return (
    <nav className="side rail" aria-label="Sections">
      <ProjectPicker project={project} nav={nav} />
      {main.map(tile)}
      <div className="side-foot">
        <LimitsMeter />
        {foot.map(tile)}
      </div>
    </nav>
  );
}

/** What the Project avatar shows: the project's icon, else its initials, else the All projects star. */
export function projectAvatarFace(project: ProjectScope) {
  if (project.id && project.icons[project.id]) return <img className="proj-avatar-img" src={project.icons[project.id]} alt="" />;
  if (project.name) return <>{projectInitials(project.name)}</>;
  return <AllProjectsIcon size={20} />;
}

function ProjectPicker({ project, nav }: { project: ProjectScope; nav: Nav }) {
  const [open, setOpen] = useState(false);
  const [cur, setCur] = useState(0);
  const wrap = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const opts = useRef<(HTMLButtonElement | null)[]>([]);
  // "" is All projects, "+" is Manage/Add.
  const values = ["", ...project.projects.map((x) => x.id), "+"];
  const name = project.name ?? "All projects";

  const close = (refocus = true) => {
    setOpen(false);
    if (refocus) trigger.current?.focus();
  };
  const openAt = () => {
    setCur(Math.max(0, values.indexOf(project.id ?? "")));
    setOpen(true);
  };
  const pick = (v: string) => {
    close();
    if (v === "+") nav.go("projects", project.projects.length ? undefined : { add: "1" });
    else project.set(v || null);
  };
  useEffect(() => {
    if (open) opts.current[cur]?.focus();
  }, [open, cur]);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => {
      if (wrap.current && !wrap.current.contains(e.target as Node)) close(false);
    };
    window.addEventListener("mousedown", away);
    return () => window.removeEventListener("mousedown", away);
  }, [open]);

  const onTrigger = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown" || e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      if (!open) openAt();
    }
  };
  const onList = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      close();
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      setCur((c) => (c + 1) % values.length);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setCur((c) => (c - 1 + values.length) % values.length);
    } else if (e.key === "Home") {
      e.preventDefault();
      setCur(0);
    } else if (e.key === "End") {
      e.preventDefault();
      setCur(values.length - 1);
    } else if (e.key === "Tab") close(false);
  };

  const item = (i: number, v: string, label: string, testid: string) => {
    const selected = v !== "+" && (project.id ?? "") === v;
    return (
      <button
        key={v || "all"}
        ref={(el) => {
          opts.current[i] = el;
        }}
        role="option"
        aria-selected={selected}
        tabIndex={i === cur ? 0 : -1}
        className={cls("proj-opt", selected && "on")}
        data-testid={testid}
        onClick={() => pick(v)}
        onMouseMove={() => i !== cur && setCur(i)}
      >
        <span className="proj-check">{selected && <CheckIcon size={14} />}</span>
        {v && v !== "+" && project.icons[v] && <img className="proj-opt-icon" src={project.icons[v]} alt="" />}
        {v === "" && (
          <span className="proj-opt-icon proj-opt-glyph">
            <AllProjectsIcon size={16} />
          </span>
        )}
        {label}
      </button>
    );
  };

  return (
    <div className="proj-wrap" ref={wrap}>
      <button
        ref={trigger}
        className={cls("proj-avatar", project.id && "has")}
        data-testid="project-switch"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={`Project: ${name}`}
        title={`Project: ${name}. ${PROJECT_TITLE}`}
        onClick={() => (open ? close() : openAt())}
        onKeyDown={onTrigger}
      >
        {projectAvatarFace(project)}
      </button>
      {open && (
        <div className="proj-pop" role="listbox" aria-label="Project" onKeyDown={onList}>
          <div className="proj-head small dim">Project</div>
          {item(0, "", "All projects", "project-option-all")}
          {project.projects.map((x, i) => item(i + 1, x.id, x.name, `project-option-${x.id}`))}
          <div className="proj-sep" role="separator" />
          {item(values.length - 1, "+", project.projects.length ? "Manage projects…" : "Add a project…", "project-option-manage")}
        </div>
      )}
    </div>
  );
}
