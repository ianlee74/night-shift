import { describe, expect, it } from "vitest";
import { z } from "zod";
import slack from "../src/connectors/slack.js";
import { slackChannelOffers } from "../src/renderer/pages/settings/slack-channels.js";

describe("Slack channel suggestions", () => {
  it("lists channels the bot is in first, then the rest, each A-Z, saved as ids", () => {
    const offers = slackChannelOffers([
      { id: "C3", name: "zeta", member: true, private: false },
      { id: "C2", name: "beta", member: false, private: false },
      { id: "G1", name: "alpha", member: true, private: true },
      { id: "C4", name: "alpha2", member: false, private: true },
    ]);
    expect(offers).toEqual([
      { value: "G1", label: "🔒 alpha" },
      { value: "C3", label: "#zeta" },
      { value: "C4", label: "🔒 alpha2 (invite the bot to read it)" },
      { value: "C2", label: "#beta (invite the bot to read it)" },
    ]);
  });

  it("gives nothing for no channels", () => {
    expect(slackChannelOffers([])).toEqual([]);
  });

  it("keeps the suggest meta on the trigger's channels, so the drop-down is drawn", () => {
    const schema = z.toJSONSchema(slack.intakeQuery!(z), { io: "input", unrepresentable: "any" }) as any;
    expect(schema.properties.channels.items.suggest).toBe("slackChannel");
  });
});
