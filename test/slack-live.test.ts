import { describe, expect, it } from "vitest";
import { z } from "zod";
import slack from "../src/connectors/slack.js";

/**
 * The Slack connector against a real workspace. It posts a few messages in one channel, checks them
 * and deletes them. The app must be in the channel (in Slack: /invite @its name).
 *   SLACK_LIVE=#channel SLACK_LIVE_TOKEN=xoxb-… npx vitest run test/slack-live.test.ts
 * With SLACK_LIVE_APP_TOKEN=xapp-… it also opens Socket Mode.
 */

const channel = process.env.SLACK_LIVE ?? "";
const secrets: Record<string, string | undefined> = { botToken: process.env.SLACK_LIVE_TOKEN, appToken: process.env.SLACK_LIVE_APP_TOKEN };

describe.skipIf(!channel || !secrets.botToken)("Slack, live", () => {
  it("posts, replies, reacts, uploads, reads back and deletes", async () => {
    const c = await slack.create({ id: "s", name: "Slack", config: slack.configSchema!(z).parse({ socketMode: !!secrets.appToken }), secret: async (n) => secrets[n], log: (m) => console.log("log:", m), z });
    const call = (tool: string, input: unknown): Promise<any> => c.call(tool, input as never, {} as never);
    const posted: { channel: string; ts: string }[] = [];
    try {
      const st = await c.status!();
      console.log("status:", st);
      expect(st.ok).toBe(true);
      const first = await call("post_message", { channel, text: "Night Shift live test: <b>text</b> & `code`. This is deleted in a moment." });
      posted.push(first);
      const reply = await call("reply_in_thread", { channel: first.channel, threadTs: first.ts, text: "A reply." });
      posted.push({ channel: first.channel, ts: reply.ts });
      for (let i = 0; i < 2; i++) await call("add_reaction", { channel: first.channel, ts: first.ts, name: "eyes" });
      for (let i = 0; i < 2; i++) await call("remove_reaction", { channel: first.channel, ts: first.ts, name: "eyes" });
      const thread = JSON.stringify(await call("read_thread", { channel: first.channel, threadTs: first.ts }));
      expect(thread).toContain("Night Shift live test: <b>text</b> & `code`");
      expect(thread).toContain("A reply.");
      expect(JSON.stringify(await call("read_channel", { channel }))).toContain("Night Shift live test");
      // The bot's own messages never start work.
      const { items } = await c.intake!.poll(slack.intakeQuery!(z).parse({ channels: [channel] }), null);
      expect(items.filter((x) => JSON.stringify(x).includes("Night Shift live test"))).toEqual([]);
      const file = await call("upload_file", { channel: first.channel, threadTs: first.ts, filename: "live-test.md", content: "# Live test\n" });
      console.log("file:", file);
      await expect(call("post_message", { channel: "#no-such-channel-live-test", text: "x" })).rejects.toThrow();
    } finally {
      for (const m of posted.reverse()) await call("delete_message", m).catch((e) => console.log("couldn't delete:", (e as Error).message));
      await c.close?.();
    }
  }, 120_000);
});
