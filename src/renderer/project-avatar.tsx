import { projectInitials } from "../shared/nav.js";
import { AllProjectsIcon } from "./icons.js";

/** The parts of `ProjectScope` (lib.ts) a row icon needs; declared here so tests needn't load the renderer's lib. */
export interface RowIconScope {
  id: string | null;
  projects: { id: string; name: string }[];
  icons: Record<string, string>;
  of(pipeline: string | null | undefined): { id: string; name: string } | null;
}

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
 * The small project icon on a pipeline row, while all projects are shown. Null when one project is
 * chosen, there are no projects, the pipeline is in none, or its project has no name and no icon
 * (so the All projects star never shows on a row).
 */
export function projectRowIcon(scope: RowIconScope, pipeline: string | null | undefined) {
  if (scope.id !== null || scope.projects.length === 0) return null;
  const p = scope.of(pipeline);
  if (!p) return null;
  if (!p.name.trim() && !scope.icons[p.id]) return null;
  return (
    <span className="proj-icon" role="img" aria-label={`Project: ${p.name}`} title={`Project: ${p.name}`} data-testid="project-icon" data-project={p.id}>
      {projectAvatarFace({ id: p.id, name: p.name, icons: scope.icons })}
    </span>
  );
}
