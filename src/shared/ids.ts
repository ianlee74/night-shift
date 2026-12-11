/** Ids made from names: lower-case words joined by dashes. */
export function slug(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40) || "new"
  );
}

/** A fresh id that isn't taken yet: the base, then base-2, base-3 and so on. */
export function freeId(base: string, taken: string[]): string {
  let id = slug(base);
  for (let i = 2; taken.includes(id); i++) id = `${slug(base)}-${i}`;
  return id;
}
