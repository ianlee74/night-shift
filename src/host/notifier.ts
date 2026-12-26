import type { Store } from "../core/store.js";

/**
 * Desktop notifications for things that need the owner: new questions and approvals, a provider
 * that needs a sign-in, and failed work. The first notice goes out at once; anything else that arrives within the next minute is
 * combined into one notice when the minute ends. Quiet hours hold notices until they end (then one
 * summary). Settings: `notify.enabled` (default on) and `notify.quiet` ({from, to} as "HH:MM").
 */

export interface Notice {
  title: string;
  body: string;
  /** The page to open when it's clicked. */
  page: "needs" | "work" | "overview";
  /** The item it's about, when it's about one. */
  work?: number;
}

export interface NotifySettings {
  enabled: boolean;
  quiet: { from: string; to: string } | null;
  /** Flash the taskbar button while something needs you. */
  flash: boolean;
}

export interface Attention {
  /** How many needs are open. */
  count: number;
  flash: boolean;
}

const BATCH_MS = 60_000;

const minutes = (hhmm: string) => {
  const [h, m] = hhmm.split(":").map(Number);
  return (h ?? 0) * 60 + (m ?? 0);
};

export function inQuiet(q: NotifySettings["quiet"], at: Date): boolean {
  if (!q) return false;
  const now = at.getHours() * 60 + at.getMinutes();
  const from = minutes(q.from);
  const to = minutes(q.to);
  return from <= to ? now >= from && now < to : now >= from || now < to;
}

export class Notifier {
  private seenNeeds = new Set<number>();
  /** The items the pending notices are about. */
  private about = new Set<number>();
  private pending: { needs: string[]; failed: string[]; signIn: string[]; backups: string[] } = { needs: [], failed: [], signIn: [], backups: [] };
  private lastSent = -Infinity;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly store: Store,
    private readonly send: (n: Notice) => void,
    private readonly clock: () => number = Date.now,
    private readonly attend: (a: Attention) => void = () => {},
  ) {
    for (const n of store.listNeeds({ open: true })) this.seenNeeds.add(n.id);
  }

  settings(): NotifySettings {
    return { enabled: this.store.setting("notify.enabled", true), quiet: this.store.setting<NotifySettings["quiet"]>("notify.quiet", null), flash: this.store.setting("notify.flash", true) };
  }

  setSettings(s: Partial<NotifySettings>) {
    if (s.enabled !== undefined) this.store.setSetting("notify.enabled", !!s.enabled);
    if (s.flash !== undefined) {
      this.store.setSetting("notify.flash", !!s.flash);
      this.refreshAttention();
    }
    if (s.quiet !== undefined) {
      if (s.quiet && !(/^\d{1,2}:\d{2}$/.test(s.quiet.from) && /^\d{1,2}:\d{2}$/.test(s.quiet.to))) throw new Error('Quiet hours are {"from":"HH:MM","to":"HH:MM"}');
      this.store.setSetting("notify.quiet", s.quiet);
    }
    return this.settings();
  }

  private lastAttention = "";

  /** Tells the window how many needs are open, when that or the flash setting has changed. */
  refreshAttention() {
    const a: Attention = { count: this.store.listNeeds({ open: true }).length, flash: this.settings().flash };
    const key = `${a.count}/${a.flash}`;
    if (key === this.lastAttention) return;
    this.lastAttention = key;
    this.attend(a);
  }

  /** Call on every published topic. */
  onTopic(topic: string, data: any) {
    if (topic === "needs.changed") {
      this.refreshAttention();
      for (const n of this.store.listNeeds({ open: true })) {
        if (this.seenNeeds.has(n.id)) continue;
        this.seenNeeds.add(n.id);
        const title = this.store.work(n.work_id)?.title ?? `Work ${n.work_id}`;
        this.pending.needs.push(`${title}: ${n.question}`);
        this.about.add(n.work_id);
      }
    } else if (topic === "work.changed" && data?.stage === "verifying" && data?.from !== "verifying") {
      const w = this.store.work(Number(data.id));
      this.pending.needs.push(`${w?.title ?? `Work ${data.id}`}: ready for you to check`);
      this.about.add(Number(data.id));
    } else if (topic === "provider.signed-out") {
      this.pending.signIn.push(String(data?.name ?? data?.id ?? "An AI provider"));
    } else if (topic === "work.changed" && data?.stage === "failed") {
      const w = this.store.work(Number(data.id));
      this.pending.failed.push(w ? `${w.title}${w.reason ? `: ${w.reason}` : ""}` : `Work ${data.id}`);
      this.about.add(Number(data.id));
    } else if (topic === "backup.changed" && data?.ok === false) {
      const name = this.store.getConfig("project", String(data.project))?.name ?? String(data.project);
      this.pending.backups.push(`Backup of ${name} failed: ${String(data.error ?? "unknown error")}`);
    } else return;
    this.flush();
  }

  /** Sends what's pending, or waits for the batch window or quiet hours to end. */
  flush() {
    if (!this.pending.needs.length && !this.pending.failed.length && !this.pending.signIn.length && !this.pending.backups.length) return;
    const s = this.settings();
    if (!s.enabled) {
      this.pending = { needs: [], failed: [], signIn: [], backups: [] };
      this.about.clear();
      return;
    }
    const now = this.clock();
    const wait = inQuiet(s.quiet, new Date(now)) ? BATCH_MS : Math.max(0, this.lastSent + BATCH_MS - now);
    if (wait > 0) {
      if (!this.timer) this.timer = setTimeout(() => ((this.timer = null), this.flush()), wait);
      this.timer.unref?.();
      return;
    }
    const { needs, failed, signIn, backups } = this.pending;
    this.pending = { needs: [], failed: [], signIn: [], backups: [] };
    // One item, one notice about it and nothing else: a click opens that item.
    const work = this.about.size === 1 && !signIn.length && !backups.length ? [...this.about][0] : undefined;
    this.about.clear();
    this.lastSent = now;
    const parts: string[] = [];
    if (signIn.length) parts.push(`Sign in to ${[...new Set(signIn)].join(", ")}: its work waits until you do.`);
    if (needs.length) parts.push(needs.length === 1 ? needs[0]! : `${needs.length} things need you`);
    if (failed.length) parts.push(failed.length === 1 ? `Failed: ${failed[0]}` : `${failed.length} items failed`);
    if (backups.length) parts.push(backups.length === 1 ? backups[0]! : `${backups.length} backups failed`);
    const page = signIn.length ? "overview" : needs.length ? "needs" : failed.length ? "work" : backups.length ? "overview" : "work";
    this.send({ title: needs.length || signIn.length ? "Night Shift needs you" : failed.length ? "Night Shift: work failed" : "Night Shift: backup failed", body: parts.join("\n").slice(0, 300), page, ...(work ? { work } : {}) });
  }

  stop() {
    if (this.timer) clearTimeout(this.timer);
  }
}
