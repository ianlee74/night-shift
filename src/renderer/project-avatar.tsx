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
