/** A pipeline's id from its name: lower-case words joined by dashes, at most 50 characters, `pipeline` when nothing is left. */
export function slugId(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 50)
      .replace(/-+$/, "") || "pipeline"
  );
}
