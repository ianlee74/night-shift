/** Pipeline rows in name order (A to Z), shared by the host and the page so they agree. */
interface Named {
  id: string;
  name?: string;
}

const key = (p: Named): string => p.name?.trim() || p.id;

/** Compares by name (case and accents ignored, numbers in natural order); the id breaks ties so the order is total. */
export function byPipelineName(a: Named, b: Named): number {
  const c = key(a).localeCompare(key(b), undefined, { sensitivity: "base", numeric: true });
  return c || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}
