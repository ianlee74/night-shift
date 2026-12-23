/** A time as the app shows it, e.g. "Dec 23, 04:38 PM". Apart from lib.ts so components with tests can use it (lib.ts needs the browser's types). */
export const when = (t: number) => new Date(t).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
