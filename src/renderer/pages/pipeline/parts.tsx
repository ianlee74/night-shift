import { call } from "../../lib";

/** Puts pipelines just made (imported, designed) in a project. */
export async function putInProject(project: string, made: { pipelines?: string[] }): Promise<void> {
  for (const id of made.pipelines ?? []) {
    const config = await call<{ project?: string }>("pipeline.show", { id });
    if (config.project !== project) await call("pipeline.put", { config: { ...config, project } });
  }
}
