import { describe, expect, it } from "vitest";
import { atEnd, mustWait, oneAtATime, Stopped } from "../src/renderer/assistant/turn.js";

describe("the Assistant's turn with the AI", () => {
  it("lets one question run at a time, from before anything is read for it", () => {
    const t = oneAtATime<string>();
    const a = t.begin("a")!;
    expect(a.session).toBe("a");
    expect(t.begin("b")).toBeNull();
    t.end(a);
    expect(t.begin("b")!.id).not.toBe(a.id);
  });
  it("Stop ends the wait at once, and every later one", async () => {
    const t = oneAtATime<string>();
    const a = t.begin("a")!;
    const never = a.until(new Promise(() => {}));
    expect(t.stop()).toBe(a.id);
    await expect(never).rejects.toBeInstanceOf(Stopped);
    // Stopped while its context was read: the call after it isn't made.
    await expect(a.until(Promise.resolve(1))).rejects.toBeInstanceOf(Stopped);
  });
  it("a turn that ended can't end or stop the next one", () => {
    const t = oneAtATime<string>();
    const a = t.begin("a")!;
    t.end(a);
    const b = t.begin("b")!;
    t.end(a);
    expect(t.begin("c")).toBeNull();
    expect(t.stop()).toBe(b.id);
    t.end(b);
    expect(t.stop()).toBeNull();
  });
  it("keeps what's typed in the box while it has to wait", () => {
    const ai = ["analyze"];
    expect(mustWait({ kind: "question" }, true, ai)).toBe(true);
    expect(mustWait({ kind: "slash", name: "analyze" }, true, ai)).toBe(true);
    expect(mustWait({ kind: "slash", name: "status" }, true, ai)).toBe(false);
    expect(mustWait({ kind: "question" }, false, ai)).toBe(false);
  });
  it("follows new entries only from the end", () => {
    expect(atEnd({ scrollHeight: 1000, scrollTop: 590, clientHeight: 400 })).toBe(true);
    expect(atEnd({ scrollHeight: 1000, scrollTop: 300, clientHeight: 400 })).toBe(false);
  });
});
