/** Seconds from a Retry-After header (seconds or an HTTP date); `fallback` when it is missing. */
export function retryAfter(h: string | null, fallback: number) {
  if (h === null || h.trim() === "") return fallback;
  const n = Number(h);
  if (Number.isFinite(n)) return Math.max(0, n);
  const t = Date.parse(h);
  return Number.isFinite(t) ? Math.max(0, Math.ceil((t - Date.now()) / 1000)) : fallback;
}
