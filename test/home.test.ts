import { describe, expect, it } from "vitest";
import { cliIsDev } from "../src/shared/home.js";

describe("cliIsDev", () => {
  it("treats only the CLI inside app.asar as the installed app", () => {
    expect(cliIsDev("file:///C:/Users/me/AppData/Local/Programs/Night%20Shift/resources/app.asar/out/main/cli.js")).toBe(false);
    expect(cliIsDev("file:///C:/Code/night-shift/out/main/cli.js")).toBe(true);
    expect(cliIsDev("file:///C:/Code/night-shift/src/cli/index.ts")).toBe(true);
    expect(cliIsDev("file:///opt/Night Shift/resources/app.asar.unpacked/x.js")).toBe(true);
  });
});
