import { projectInitials } from "../shared/nav.js";
import { AllProjectsIcon } from "./icons.js";

/** The parts of the project scope the avatar needs. */
export interface AvatarProject {
  id: string | null;
  name: string | null | undefined;
  icons: Record<string, string>;
}

/** What the Project avatar shows: the project's icon, else its initials, else the All projects star. */
export function projectAvatarFace(project: AvatarProject) {
  if (project.id && project.icons[project.id]) return <img className="proj-avatar-img" src={project.icons[project.id]} alt="" />;
  if (project.name) return <>{projectInitials(project.name)}</>;
  return <AllProjectsIcon size={20} />;
}

/**
 * A project's icon (its uploaded image, else the initials of its name or id) for its heading on the
 * pipeline list. Hidden from screen readers: the heading says the name. Never the All projects star.
 */
export function projectGroupIcon(project: { id: string; name: string }, icons: Record<string, string>) {
  return (
    <span className="proj-icon" aria-hidden="true">
      {projectAvatarFace({ id: project.id, name: project.name.trim() || project.id, icons })}
    </span>
  );
}

/**
 * The project a pipeline belongs to, for its canvas's top bar: icon and name, "No project", or the id
 * of a project that isn't there. Null while the projects aren't known, so a raw id never flashes up.
 */
export function pipelineProjectLabel(projectId: string | undefined, projects: { id: string; name: string }[], icons: Record<string, string>) {
  if (!projectId)
    return (
      <span className="pc-project dim" data-testid="canvas-project" title="This pipeline isn't in a project">
        <span className="pc-project-name">No project</span>
      </span>
    );
  if (!projects.length) return null;
  const project = projects.find((x) => x.id === projectId);
  if (!project)
    return (
      <span className="pc-project dim" data-testid="canvas-project" title={`Project not found: ${projectId}`}>
        <span className="pc-project-name">{projectId}</span>
      </span>
    );
  const name = project.name.trim() || project.id;
  return (
    <span className="pc-project" data-testid="canvas-project" title={`Project: ${name}`}>
      {projectGroupIcon(project, icons)}
      <span className="pc-project-name">{name}</span>
    </span>
  );
}
