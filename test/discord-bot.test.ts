import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import discord, { discordEmoji } from "../src/connectors/discord.js";
import type { ConnectorImpl } from "../src/sdk/index.js";
import { discordChannelOffers } from "../src/renderer/pages/settings/slack-channels.js";
import { BOT, CHANNEL, FakeDiscord, GUILD, ROLE, idFor } from "./helpers/fake-discord.js";

/** The Discord connector's bot half, over a local server that answers like Discord's API. */

const open_: FakeDiscord[] = [];
afterEach(async () => void (await Promise.all(open_.splice(0).map((d) => d.close()))));

async function setup(config: object = {}, secrets: Record<string, string> = { botToken: "tok" }) {
  const d = await FakeDiscord.start();
  open_.push(d);
  const make = async () => (await discord.create({ id: "d", name: "D", config: discord.configSchema!(z).parse({ baseUrl: d.url, ...config }), secret: async (n) => secrets[n], log: () => {}, z })) as ConnectorImpl;
  return { d, make, c: await make() };
}
/** A bot with live updates that has made its first check, and is signed in unless `on` is false. */
async function live(o: { on?: boolean; set?: (d: FakeDiscord) => void; config?: object } = {}) {
  const d = await FakeDiscord.start();
  open_.push(d);
  d.gateway = true;
  o.set?.(d);
  const log: string[] = [];
  const woke = { n: 0 };
  const c = (await discord.create({ id: "d", name: "D", config: discord.configSchema!(z).parse({ baseUrl: d.url, ...o.config }), secret: async (n) => (n === "botToken" ? "tok" : undefined), log: (m) => void log.push(m), changed: () => void woke.n++, z })) as ConnectorImpl;
  bots.push(c);
  await poll(c);
  if (o.on !== false) {
    await until(() => c.intake!.live!());
    woke.n = 0;
  }
  return { d, c, log, woke };
}
const bots: ConnectorImpl[] = [];
afterEach(() => bots.splice(0).forEach((c) => void c.close?.()));
const until = (f: () => unknown) => vi.waitFor(() => expect(f()).toBeTruthy(), { timeout: 5000, interval: 10 });
const quiet = () => new Promise((r) => setTimeout(r, 150));
const poll = async (c: ConnectorImpl, q: object = {}) => (await c.intake!.poll(discord.intakeQuery!(z).parse({ channels: ["#night-shift"], ...q }), null)).items;

describe("the Discord bot", () => {
  it("takes in messages that mention it, found by channel name, and nothing else", async () => {
    const { d, c } = await setup();
    d.say("just chatting");
    const asked = d.say(`<@${BOT.id}> how is <@7> doing on #12?\nThanks`, { mentions: [BOT, { id: "7", username: "sam", global_name: "Sam" }] });
    d.say(`<@${BOT.id}> hi from a bot`, { mentions: [BOT], author: { id: "8", username: "other", bot: true } });
    d.say(`<@${BOT.id}> from a webhook`, { mentions: [BOT], webhook_id: "9" });
    d.say(`<@${BOT.id}> pinned`, { mentions: [BOT], type: 6 });
    const items = await poll(c);
    expect(items).toEqual([
      {
        ref: `${CHANNEL}:${asked.id}`,
        url: `https://discord.com/channels/500000000000000001/${CHANNEL}/${asked.id}`,
        title: "how is @Sam doing on #12?",
        body: "how is @Sam doing on #12?\nThanks",
        data: { channel: CHANNEL, messageId: asked.id, user: "600000000000000001", userName: "Ann" },
      },
    ]);
    expect(d.headers.at(-1)).toMatchObject({ authorization: "Bot tok", "user-agent": expect.stringMatching(/^DiscordBot \(https:/) });
  });

  it("takes in messages that mention its own role, and no other role of that name", async () => {
    const { d, c } = await setup();
    d.say(`<@&${ROLE}> what's next?`, { mention_roles: [ROLE] });
    d.say("<@&500000000000000003> hello", { mention_roles: ["500000000000000003"] });
    // Text withheld by Discord: skipped, not taken for an empty question.
    d.say("", { mention_roles: [ROLE] });
    expect((await poll(c)).map((i) => [i.title, i.body])).toEqual([["what's next?", "what's next?"]]);
  });

  it("marks what it has replied to as answered, also for a new instance, and keeps the conversation", async () => {
    const { d, c, make } = await setup();
    const q = d.say(`<@${BOT.id}> what's next?`, { mentions: [BOT] });
    const [it1] = await poll(c);
    expect(it1!.answered).toBeUndefined();
    const r = (await c.reply!(it1!, "Two things. @everyone")) as { ref: string; undo: { tool: string; input: object } };
    expect(d.posts.at(-1)).toEqual({ content: "Two things. @everyone", message_reference: { message_id: q.id, fail_if_not_exists: false }, allowed_mentions: { parse: [], replied_user: true }, flags: 4 });
    expect((await poll(c)).map((i) => i.answered)).toEqual([true]);
    expect((await poll(await make())).map((i) => i.answered)).toEqual([true]);
    // Answering the bot's reply, with the ping on, is a new question that carries the last answer.
    d.say("and after that?", { mentions: [BOT], type: 19, reply: r.ref.split(":")[1] });
    const items = await poll(c);
    expect(items.map((i) => !!i.answered)).toEqual([true, false]);
    expect((items[1]!.data as any).conversation).toMatchObject([
      { from: "bot", bot: true, text: "Two things. @everyone" },
      { from: "Ann", bot: false, text: "and after that?" },
    ]);
    // Undo deletes the reply, and doing it twice is harmless.
    await c.call(r.undo.tool, r.undo.input);
    await c.call(r.undo.tool, r.undo.input);
    expect(d.messages.some((m) => m.content.startsWith("Two things"))).toBe(false);
  });

  it("reads back over several pages at first, then only what's new, and not past its look back", async () => {
    const { d, c } = await setup({ lookbackHours: 2 });
    d.say(`<@${BOT.id}> too old`, { mentions: [BOT], id: idFor(Date.now() - 3 * 3600_000) });
    d.say(`<@${BOT.id}> first`, { mentions: [BOT], id: idFor(Date.now() - 3600_000) });
    for (let i = 0; i < 150; i++) d.say("noise", { id: idFor(Date.now() - 1800_000 + i * 1000) });
    expect((await poll(c)).map((i) => i.body)).toEqual(["first"]);
    expect(d.reads).toBe(2);
    d.say(`<@${BOT.id}> second`, { mentions: [BOT] });
    expect((await poll(c)).map((i) => i.body)).toEqual(["first", "second"]);
    expect(d.reads).toBe(3);
  });

  it("takes only the people allowed", async () => {
    const { d, c } = await setup();
    d.say(`<@${BOT.id}> x`, { mentions: [BOT] });
    expect(await poll(c, { allowedUsers: ["600000000000000009"] })).toEqual([]);
    expect(await poll(c, { allowedUsers: ["600000000000000001"] })).toHaveLength(1);
  });

  it("puts an emoji on the message that asked and takes it away, each as often as asked", async () => {
    const { d, c } = await setup();
    const q = d.say(`<@${BOT.id}> hi`, { mentions: [BOT] });
    const [item] = await poll(c);
    const r = (await c.react!(item!, "eyes")) as { ref: string; undo: { tool: string; input: object } };
    await c.react!(item!, "👀");
    expect([...d.reactions]).toEqual([`${q.id} 👀`]);
    expect(r.ref).toBe(`${CHANNEL}:${q.id}#👀`);
    // The reaction doesn't start work, or count as an answer.
    expect((await poll(c)).map((i) => !!i.answered)).toEqual([false]);
    await c.react!(item!, "eyes", { remove: true });
    await c.react!(item!, "eyes", { remove: true });
    await c.call(r.undo.tool, r.undo.input);
    expect(d.reactions.size).toBe(0);
    d.noReactions = true;
    await expect(c.react!(item!, "eyes")).rejects.toThrow(/Give it Add Reactions/);
    await expect(c.react!(item!, "no_such_name")).rejects.toMatchObject({ retry: false, message: expect.stringMatching(/Use the emoji itself/) });
    expect(["white_check_mark", ":+1:", "❤️", "1️⃣", "🇺🇸", "<:party:1100000000000000004>", "party:1100000000000000004"].map(discordEmoji)).toEqual(["✅", "👍", "❤️", "1️⃣", "🇺🇸", "party:1100000000000000004", "party:1100000000000000004"]);
  });

  it("cuts a reply to what Discord takes, and waits out a short rate limit", async () => {
    const { d, c } = await setup();
    d.limitNext = 1;
    await c.call("reply", { channel: CHANNEL, messageId: "700000000000000001", text: "x".repeat(3000) });
    expect(d.posts).toHaveLength(1);
    expect(d.posts[0].content).toHaveLength(2000);
  });

  it("posts a notice as the bot to the channel chosen, by name or ID, pinging nobody, and says how to undo it", async () => {
    const { d, c } = await setup();
    for (const channel of ["#night-shift", CHANNEL]) {
      const r = (await c.call("send", { channel, title: "Out now", text: "@everyone v2" })) as any;
      expect(d.posts.at(-1)).toEqual({ content: "**Out now**\n@everyone v2", allowed_mentions: { parse: [] } });
      expect(r).toMatchObject({ sent: true, channel: CHANNEL, undo: { tool: "delete_message", input: { channel: CHANNEL, messageId: r.messageId } } });
      expect(d.messages).toHaveLength(1);
      await c.call(r.undo.tool, r.undo.input);
      expect(d.messages).toHaveLength(0);
    }
  });

  it("uses the bot for a chosen channel and the webhook for none, and no retry when what it needs is missing", async () => {
    const hook = "https://discord.com/api/webhooks/1/abc";
    const { d, c } = await setup({}, { botToken: "tok", url: hook });
    const real = globalThis.fetch;
    const hooked: string[] = [];
    vi.stubGlobal("fetch", async (u: any, init?: RequestInit) => {
      if (String(u) !== hook) return real(u, init);
      hooked.push(init?.method ?? "GET");
      return init?.method === "POST" ? new Response(null, { status: 204 }) : Response.json({ name: "Hook", guild_id: GUILD, channel_id: "300000000000000002" });
    });
    try {
      await c.call("send", { channel: CHANNEL, text: "x" });
      expect([d.posts.length, hooked.length]).toEqual([1, 0]);
      expect(await c.call("send", { text: "x" })).toEqual({ sent: true });
      expect([d.posts.length, hooked.length]).toEqual([1, 1]);
      // Test names the webhook's channel when the bot can see it, and links to it when it can't.
      expect((await c.status!()).detail).toContain(`posts to the channel https://discord.com/channels/${GUILD}/300000000000000002.`);
      d.more = [{ id: "300000000000000002", name: "releases", type: 0 }];
      expect((await c.status!()).detail).toContain("which posts to #releases.");
    } finally {
      vi.unstubAllGlobals();
    }
    await expect(c.call("send", { channel: "#nope", text: "x" })).rejects.toMatchObject({ retry: false, message: expect.stringMatching(/named #nope/) });
    const bot = await setup();
    await expect(bot.c.call("send", { text: "x" })).rejects.toMatchObject({ retry: false, message: expect.stringMatching(/Choose a Channel/) });
    const webhook = await setup({}, { url: hook });
    await expect(webhook.c.call("send", { channel: "#night-shift", text: "x" })).rejects.toMatchObject({ retry: false, message: expect.stringMatching(/botToken/) });
  });

  it("lists the text channels it can see, and says which it can't read the messages of", async () => {
    const { d, c } = await setup();
    const history = String(1n << 16n);
    d.more = [
      { id: "300000000000000002", name: "staff", type: 0, permission_overwrites: [{ id: GUILD, allow: "0", deny: history }] },
      { id: "300000000000000003", name: "bots", type: 0, permission_overwrites: [{ id: GUILD, allow: "0", deny: history }, { id: ROLE, allow: history, deny: "0" }] },
      { id: "300000000000000004", name: "news", type: 5 },
      { id: "300000000000000005", name: "muted", type: 0, permission_overwrites: [{ id: ROLE, allow: history, deny: "0" }, { id: BOT.id, allow: "0", deny: history }] },
      { id: "300000000000000006", name: "a category", type: 4 },
    ];
    const list = (await c.call("list_channels", {})) as any[];
    expect(list.map((x) => [x.name, x.server, x.readable])).toEqual([["night-shift", "Acme", true], ["staff", "Acme", false], ["bots", "Acme", true], ["news", "Acme", true], ["muted", "Acme", false]]);
    expect(discordChannelOffers(list).map((x) => x.label)).toEqual(["#bots", "#news", "#night-shift", "#muted (the bot can't read it)", "#staff (the bot can't read it)"]);
    expect(discordChannelOffers([...list, { id: "1", name: "bots", server: "Other", readable: true, writable: true }]).slice(0, 2).map((x) => x.label)).toEqual(["#bots in Acme", "#bots in Other"]);
    // Posting is its own permission.
    d.more = [{ id: "300000000000000007", name: "read-only", type: 0, permission_overwrites: [{ id: GUILD, allow: "0", deny: String(1n << 11n) }] }];
    const post = (await c.call("list_channels", {})) as any[];
    expect(discordChannelOffers(post, "post").map((x) => x.label)).toEqual(["#night-shift", "#read-only (the bot can't post in it)"]);
    expect(discordChannelOffers(post).map((x) => x.label)).toEqual(["#night-shift", "#read-only"]);
    // An administrator reads everything.
    d.guilds[0]!.permissions = "8";
    expect(((await c.call("list_channels", {})) as any[]).every((x) => x.readable)).toBe(true);
    const schema = z.toJSONSchema(discord.intakeQuery!(z), { io: "input", unrepresentable: "any" }) as any;
    expect(schema.properties.channels.items.suggest).toBe("discordChannel");
  });

  it("still checks the other channels when it can't read one, and says which", async () => {
    const { d, c } = await setup();
    const BOTS = "300000000000000003";
    const check = (...channels: string[]) => c.intake!.poll({ channels }, null);
    d.more = [{ id: BOTS, name: "bots", type: 0 }];
    d.say(`<@${BOT.id}> what's next?`, { mentions: [BOT] });
    const all = await check(BOTS, "#night-shift");
    expect(all.items).toHaveLength(1);
    expect(all.problem).toBeUndefined();
    d.closed.add(BOTS);
    const some = await check(BOTS, "#nope", "300000000000000008", "#night-shift");
    expect(some.items).toHaveLength(1);
    expect(some.problem).toMatch(/^#bots can't be read: Discord answered 403: .* in that channel\. D can't find a Discord channel named #nope\. .*\. The channel with ID 300000000000000008 can't be read: Discord answered 404: 404: Not Found\. The other channels are still checked\.$/);
    // None left to read, or trouble that isn't one channel's: the check fails.
    await expect(check(BOTS, "#nope")).rejects.toThrow(/#bots can't be read.*named #nope/);
    d.limitNext = 100;
    await expect(check("#night-shift", BOTS)).rejects.toThrow(/rate limit/);
  });

  it("says what's wrong: no token, a token Discord refuses, an unknown channel, no server", async () => {
    const none = await setup({}, {});
    await expect(poll(none.c)).rejects.toThrow(/needs its botToken secret/);
    const { d, c } = await setup();
    expect(await c.status!()).toEqual({ ok: true, detail: "Signed in as the bot NightShift, in 1 server. People mention it as @NightShift, unless it has a nickname in the server." });
    await expect(c.intake!.poll({ channels: ["#nope"] }, null)).rejects.toThrow(/can't find a Discord channel named #nope/);
    d.guilds = [];
    expect((await c.status!()).detail).toMatch(/isn't in any server yet/);
    const bad = await setup({}, { botToken: "wrong" });
    const s = await bad.c.status!();
    expect(s.ok).toBe(false);
    expect(s.detail).toMatch(/doesn't accept the bot token/);
    expect(s.detail).not.toContain("wrong");
  });
});

describe("the Discord bot's live updates", () => {
  it("brings the next check forward for a message to the bot, and for nothing else", async () => {
    const { d, c, woke } = await live();
    // Only the messages of servers: nothing that has to be turned on for the bot.
    expect(d.signIns).toMatchObject([{ token: "tok", intents: 512 }]);
    expect(c.intake!.onePass!()).toBe(false);
    d.say("just chatting");
    d.say(`<@${BOT.id}> from a bot`, { mentions: [BOT], author: { id: "8", username: "other", bot: true } });
    d.tell({ op: 0, s: 3, t: "MESSAGE_CREATE", d: { id: "1", type: 0, channel_id: "300000000000000777", content: "x", author: { id: "7" }, mentions: [BOT] } });
    await quiet();
    expect(woke.n).toBe(0);
    d.say(`<@${BOT.id}> what's next?`, { mentions: [BOT] });
    await until(() => woke.n === 1);
    expect((await poll(c)).map((i) => i.body)).toEqual(["what's next?"]);
    d.say(`<@&${ROLE}> and then?`, { mention_roles: [ROLE] });
    await until(() => woke.n === 2);
    expect((await c.status!()).detail).toMatch(/Live updates are on\.$/);
    expect(d.signIns).toHaveLength(1);
  });

  it("signs in again after a drop or when Discord asks, and looks for what it missed", async () => {
    const { d, c, woke, log } = await live();
    for (const [i, end] of [() => d.lines.forEach((l) => l.cut()), () => d.tell({ op: 7, d: null })].entries()) {
      end();
      await until(() => !c.intake!.live!());
      woke.n = 0;
      // Checks go on meanwhile, and don't hurry the next try.
      expect(await poll(c)).toEqual([]);
      expect(d.signIns).toHaveLength(i + 1);
      await until(() => c.intake!.live!());
      expect(woke.n).toBe(1);
      expect(d.signIns).toHaveLength(i + 2);
    }
    expect(log.filter((m) => m.startsWith("no live updates"))).toHaveLength(1);
    expect(log).toContain("live updates from Discord are back");
  }, 15_000);

  it("keeps the connection alive, and leaves one that went quiet", async () => {
    const { d, c, log } = await live({ set: (d) => (d.heartbeatMs = 60) });
    await until(() => d.beats > 3);
    expect(d.signIns).toHaveLength(1);
    d.deaf = true;
    await until(() => !c.intake!.live!());
    expect(log.join()).toMatch(/went quiet/);
  });

  it("stops trying when Discord refuses the sign-in, says so, and still takes messages in", async () => {
    const { d, c, log } = await live({ on: false, set: (d) => (d.refuse = 4004) });
    await until(() => log.length);
    expect(log[0]).toMatch(/doesn't accept the bot token/);
    d.say(`<@${BOT.id}> hi`, { mentions: [BOT] });
    expect(await poll(c)).toHaveLength(1);
    await quiet();
    expect(d.signIns).toHaveLength(1);
    expect(c.intake!.live!()).toBe(false);
    expect(await c.status!()).toMatchObject({ ok: true, detail: expect.stringMatching(/Live updates aren't working/) });
  });

  it("doesn't use up the bot's last sign-ins of the day, and makes none when turned off or closed", async () => {
    const few = await live({ on: false, set: (d) => (d.startsLeft = 20) });
    await until(() => few.log.length);
    expect(few.log[0]).toMatch(/connected too often today/);
    const off = await live({ on: false, config: { live: false } });
    const gone = await live();
    gone.c.close!();
    await until(() => !gone.d.lines.size);
    await poll(gone.c);
    await quiet();
    expect([few.d, off.d, gone.d].map((d) => d.signIns.length)).toEqual([0, 0, 1]);
  });
});
