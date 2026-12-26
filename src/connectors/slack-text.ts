/**
 * Slack reads marks in angle brackets out of a message's text: `<!channel>` pings everyone there, and
 * `<https://elsewhere|Sign in>` is a link that hides where it goes. Messages often carry text a stranger
 * wrote (an issue's title, a web page's summary), so only the marks the owner allows are left working.
 */

/** Which mentions in a message ping: `none`, `people` (one person by member ID) or `all` (groups, @here, @channel, @everyone and Slack's other marks too). */
export type SlackMentions = "none" | "people" | "all";

export const slackMentions = (z: any) =>
  z
    .enum(["none", "people", "all"])
    .default("people")
    .describe("Messages often repeat text other people wrote, such as an issue's title. Choose which mentions in them notify anyone. With the first two, a link always shows the address it goes to.")
    .meta({ title: "Mentions that notify", options: { people: "One person (<@U…>)", none: "Nobody", all: "Everyone and groups too (<!channel>, <!here>)" } });

/** `text` with the marks that aren't allowed shown as they were typed, and links with their address. */
export function slackText(text: string, mentions: SlackMentions = "people"): string {
  if (mentions === "all") return text;
  return text.replace(/<([^<>\n]*)>|</g, (whole: string, mark?: string) => {
    if (mark === undefined) return "&lt;";
    if (/^#[CG][A-Z0-9]+(\|[^|]*)?$/.test(mark)) return `<${mark.split("|")[0]}>`;
    if (mentions === "people" && /^@[UW][A-Z0-9]+(\|[^|]*)?$/.test(mark)) return `<${mark.split("|")[0]}>`;
    const link = /^((?:https?:\/\/|mailto:)[^\s|]+)(?:\|(.*))?$/i.exec(mark);
    if (link) return link[2]?.trim() ? `${link[2]} (${link[1]})` : `<${link[1]}>`;
    return `&lt;${mark}&gt;`;
  });
}
