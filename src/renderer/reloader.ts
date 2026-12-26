/**
 * Paces the reloads of one query. A push asks for a reload `delay` ms later; more pushes in that
 * time change nothing (they don't put it off, so a busy engine can't stop the screen updating), and
 * a push during a load asks for one more after it.
 */
export function reloader(load: () => Promise<unknown>, delay: number) {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let loading = false;
  let again = false;
  let stopped = false;
  const run = async () => {
    timer = null;
    loading = true;
    try {
      await load();
    } finally {
      loading = false;
      if (again && !stopped) {
        again = false;
        soon();
      }
    }
  };
  const soon = () => {
    if (stopped || timer) return;
    if (loading) again = true;
    else timer = setTimeout(() => void run(), delay);
  };
  return {
    now: () => void run(),
    soon,
    stop() {
      stopped = true;
      if (timer) clearTimeout(timer);
      timer = null;
    },
  };
}
