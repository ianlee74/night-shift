/** An issue's priority: a lower rank is more urgent. */
export interface Priority {
  name: string;
  rank: number;
}

const TABLE: Record<string, number> = {
  urgent: 0,
  critical: 0,
  p0: 0,
  high: 1,
  p1: 1,
  medium: 2,
  normal: 2,
  p2: 2,
  low: 3,
  p3: 3,
};

/** Rank used for a priority name Night Shift doesn't know. */
export const UNKNOWN_RANK = 50;

/** The rank of a priority by name (Urgent/Critical/P0 = 0 … Low/P3 = 3, anything else 50), or by its option position when GitHub gives one. */
export function priorityOf(name: string, position?: number): Priority {
  return { name, rank: position ?? TABLE[name.trim().toLowerCase()] ?? UNKNOWN_RANK };
}
