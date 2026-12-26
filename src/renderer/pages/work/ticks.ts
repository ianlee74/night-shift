/**
 * Which approvals of a group are ticked. Kept outside the screen, by approval, so nothing that
 * redraws the list (one arriving or leaving, another filter, another page) ticks one again.
 */
export interface Ticks {
  /** Every approval of this group seen so far. */
  known: ReadonlySet<number>;
  on: ReadonlySet<number>;
  /** Came in after the group was first shown, and not ticked or unticked since. */
  fresh: ReadonlySet<number>;
}

/**
 * The ticks for the approvals there are now. All start ticked the first time a group is shown; one
 * that arrives later comes in unticked and marked new, since it was never looked at.
 */
export function followTicks(t: Ticks | undefined, ids: readonly number[]): Ticks {
  if (!t) return { known: new Set(ids), on: new Set(ids), fresh: new Set() };
  const added = ids.filter((id) => !t.known.has(id));
  return added.length ? { ...t, known: new Set([...t.known, ...added]), fresh: new Set([...t.fresh, ...added]) } : t;
}

export function setTicks(t: Ticks, ids: readonly number[], on: boolean): Ticks {
  const next = new Set(t.on);
  const fresh = new Set(t.fresh);
  for (const id of ids) {
    if (on) next.add(id);
    else next.delete(id);
    fresh.delete(id);
  }
  return { ...t, on: next, fresh };
}

/** By group, for as long as the app is open. */
const groups = new Map<string, Ticks>();
export function ticksFor(group: string, ids: readonly number[]): Ticks {
  const t = followTicks(groups.get(group), ids);
  groups.set(group, t);
  return t;
}
export const keepTicks = (group: string, t: Ticks) => void groups.set(group, t);
