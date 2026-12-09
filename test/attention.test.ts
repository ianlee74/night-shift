import { describe, expect, it } from "vitest";
import { Attention } from "../src/main/attention.js";

function setup(focused = false) {
  const calls: boolean[] = [];
  const st = { focused };
  const a = new Attention((on) => calls.push(on), () => st.focused);
  return { a, calls, st };
}

describe("taskbar attention", () => {
  it("holds the flash until the window has been shown", () => {
    const { a, calls } = setup();
    a.set(1, true);
    expect(calls).toEqual([]);
    a.windowShown();
    expect(calls).toEqual([true]);
  });

  it("stops when the window is focused or nothing is waiting", () => {
    const { a, calls } = setup();
    a.windowShown();
    a.set(2, true);
    a.focused();
    expect(calls).toEqual([true, false]);
    a.set(1, true);
    a.set(0, true);
    expect(calls).toEqual([true, false, true, false]);
  });

  it("does not flash a focused window or when the setting is off", () => {
    const f = setup(true);
    f.a.windowShown();
    f.a.set(1, true);
    expect(f.calls).toEqual([]);
    const o = setup();
    o.a.windowShown();
    o.a.set(1, false);
    expect(o.calls).toEqual([]);
  });
});
