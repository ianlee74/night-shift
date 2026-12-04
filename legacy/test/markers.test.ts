import { describe, expect, it } from "vitest";
import { claimsFrom, formatMarker, parseMarkers, winningClaim } from "../src/markers.js";

describe("markers", () => {
  it("round-trips every kind", () => {
    const cases = [
      ["claim", { job: "triage", run: "r1", instance: "ian@box" }],
      ["run", { id: "r2", ticket: "game#142", job: "implement", instance: "ian@box", player_facing: "true" }],
      ["ready", { head: "abc1234", at: "2026-11-28T10:00:00Z" }],
      ["conflict", { head: "abc1234", base: "def5678", at: "2026-11-28T10:00:00Z" }],
      ["release-note", { tag: "v0.1.9", run: "r3" }],
      ["spec", { run: "r4" }],
    ] as const;
    for (const [kind, fields] of cases) {
      const parsed = parseMarkers(`hello\n${formatMarker(kind, fields)}\nbye`);
      expect(parsed).toHaveLength(1);
      expect(parsed[0]!.kind).toBe(kind);
      expect(parsed[0]!.fields).toEqual(fields);
    }
  });

  it("ignores near-misses and unknown keys", () => {
    expect(parseMarkers("<!-- nightshift:claim job=triage run=r1 -->")).toEqual([]); // missing instance
    expect(parseMarkers("<!-- nightshift:claim job=deploy run=r1 instance=a -->")).toEqual([]); // bad job
    expect(parseMarkers("<!-- nightshift:claim job=triage run=r1 instance=a extra=1 -->")).toEqual([]);
    expect(parseMarkers("<!-- nightshift:claim job=triage job=merge run=r1 instance=a -->")).toEqual([]);
    expect(parseMarkers("<!-- nightshift:bogus run=r1 -->")).toEqual([]);
    expect(parseMarkers("<!-- nightshift:run id=r ticket=game#1 job=implement instance=a player_facing=maybe -->")).toEqual([]);
    expect(parseMarkers("<!-- nightshift:ready head=zzz at=2026-11-28T10:00:00Z -->")).toEqual([]);
  });

  it("refuses unsafe values when formatting", () => {
    expect(() => formatMarker("spec", { run: "r1 --> <b>" })).toThrow();
    expect(() => formatMarker("spec", { run: "r1", other: "x" })).toThrow();
    expect(() => formatMarker("claim", { job: "triage", run: "r1" })).toThrow();
  });

  it("picks the earliest live claim", () => {
    const c = (id: number, at: string, body: string) => ({ id, created_at: at, body });
    const comments = [
      c(1, "2026-11-28T09:00:00Z", "<!-- nightshift:claim job=triage run=old instance=a -->\nReleased."),
      c(2, "2026-11-28T09:30:00Z", "<!-- nightshift:claim job=triage run=b1 instance=b -->"),
      c(3, "2026-11-28T09:31:00Z", "<!-- nightshift:claim job=triage run=c1 instance=c -->"),
      c(4, "2026-11-28T09:29:00Z", "<!-- nightshift:claim job=merge run=m1 instance=d -->"),
    ];
    const claims = claimsFrom(comments);
    expect(claims.find((x) => x.run === "old")!.released).toBe(true);
    const now = new Date("2026-11-28T10:00:00Z");
    expect(winningClaim(claims, "triage", 2 * 3600_000, now)!.run).toBe("b1");
    // With a 29.5 min lifetime b1 (30 min old) has expired and c1 (29 min old) is live.
    expect(winningClaim(claims, "triage", 29.5 * 60_000, now)!.run).toBe("c1");
    expect(winningClaim(claims, "merge", 15 * 60_000, now)).toBeUndefined();
  });
});
