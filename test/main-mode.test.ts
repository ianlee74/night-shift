import { describe, expect, it } from "vitest";
import { parseMode } from "../src/main/mode.js";

describe("parseMode", () => {
  it("reads --headless and --hidden", () => {
    expect(parseMode(["app.exe", "--headless"])).toEqual({ headless: true, hidden: false });
    expect(parseMode(["app.exe", "--hidden"])).toEqual({ headless: false, hidden: true });
    expect(parseMode(["app.exe", "--hidden", "--headless"])).toEqual({ headless: true, hidden: true });
    expect(parseMode(["app.exe"])).toEqual({ headless: false, hidden: false });
  });
});
