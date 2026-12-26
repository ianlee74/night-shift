/**
 * Hides secret values in text and in JSON (a run's transcript, its live events, a setup command's
 * output). A value is looked for in each form it is likely to appear in: as it is, escaped for JSON,
 * URL-encoded, in base64, and line by line (a PEM key printed with its lines indented). Overlapping
 * finds are merged before anything is replaced, so one secret inside another leaves no tail.
 */

export const HIDDEN = "[secret]";
/** Shorter values aren't hidden: replacing them would garble ordinary text. */
const MIN = 4;
/** Lines of a many-line secret, and its encoded forms, need more length to tell them from ordinary text. */
const MIN_PART = 8;

const escaped = (s: string) => JSON.stringify(s).slice(1, -1);

function formsOf(value: string): string[] {
  const out = new Set<string>([value]);
  const unix = value.replace(/\r\n/g, "\n");
  out.add(unix);
  out.add(unix.replace(/\n/g, "\r\n"));
  if (unix.includes("\n")) for (const l of unix.split("\n")) if (l.trim().length >= MIN_PART) out.add(l.trim());
  // Escaped once (JSON in a text) and twice (JSON inside a JSON text).
  for (const f of [...out]) (out.add(escaped(f)), out.add(escaped(escaped(f))));
  if (value.length >= MIN_PART) {
    const b64 = Buffer.from(value, "utf8").toString("base64");
    out.add(b64.replace(/=+$/, ""));
    out.add(Buffer.from(value, "utf8").toString("base64url"));
    try {
      out.add(encodeURIComponent(value));
    } catch {
      // half of a surrogate pair: no such form
    }
  }
  return [...out].filter((f) => f.length >= MIN);
}

export interface Mask {
  /** The text with every secret replaced. `from`: leave out what comes before this position, and never start inside a secret. */
  text(s: string, from?: number): string;
  /** One line of JSON (or plain text, when it doesn't parse) with every secret replaced; unchanged lines come back as they were. */
  line(s: string): string;
  /** The length of the longest form, for callers that cut text. */
  longest: number;
}

export function maskOf(values: string[] | undefined): Mask {
  const forms = [...new Set((values ?? []).filter((v) => v.length >= MIN).flatMap(formsOf))].sort((a, b) => b.length - a.length);

  const text = (s: string, from = 0): string => {
    const hits: [number, number][] = [];
    for (const f of forms) for (let i = s.indexOf(f); i >= 0; i = s.indexOf(f, i + 1)) hits.push([i, i + f.length]);
    if (!hits.length) return from ? s.slice(from) : s;
    hits.sort((a, b) => a[0] - b[0]);
    let out = "";
    let at = from;
    let [start, end] = hits[0]!;
    const put = () => {
      if (end <= from) return;
      out += s.slice(at, Math.max(at, start)) + HIDDEN;
      at = end;
    };
    for (const [a, b] of hits.slice(1)) {
      if (a < end) end = Math.max(end, b);
      else {
        put();
        [start, end] = [a, b];
      }
    }
    put();
    return out + s.slice(at);
  };

  const walk = (v: unknown): unknown => {
    if (typeof v === "string") return text(v);
    // A number that is a whole secret (an account number, say).
    if (typeof v === "number") return String(v).length >= MIN_PART && forms.includes(String(v)) ? HIDDEN : v;
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [text(k), walk(x)]));
    return v;
  };

  return {
    text,
    line(s) {
      if (!forms.length) return s;
      let v: unknown;
      try {
        v = JSON.parse(s);
      } catch {
        return text(s);
      }
      const before = JSON.stringify(v);
      const after = JSON.stringify(walk(v));
      return after === before ? s : after;
    },
    longest: forms[0]?.length ?? 0,
  };
}
