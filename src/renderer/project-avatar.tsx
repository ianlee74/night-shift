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
