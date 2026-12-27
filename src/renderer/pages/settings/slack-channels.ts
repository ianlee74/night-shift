export interface SlackChannel {
  id: string;
  name: string;
  member: boolean;
  private: boolean;
}

/** A Slack connector's channels as suggestions: members first, then by name; saved as the id. */
export function slackChannelOffers(list: SlackChannel[]): { value: string; label: string }[] {
  return [...list]
    .sort((a, b) => Number(b.member) - Number(a.member) || a.name.localeCompare(b.name))
    .map((c) => ({ value: c.id, label: `${c.private ? "🔒 " : "#"}${c.name}${c.member ? "" : " (invite the bot to read it)"}` }));
}

export interface DiscordChannel {
  id: string;
  name: string;
  server: string;
  readable: boolean;
}

/** A Discord connector's channels as suggestions: those the bot can read first, then by name; the server is named when there are several. */
export function discordChannelOffers(list: DiscordChannel[]): { value: string; label: string }[] {
  const several = new Set(list.map((c) => c.server)).size > 1;
  return [...list]
    .sort((a, b) => Number(b.readable) - Number(a.readable) || a.name.localeCompare(b.name) || a.server.localeCompare(b.server))
    .map((c) => ({ value: c.id, label: `#${c.name}${several ? ` in ${c.server}` : ""}${c.readable ? "" : " (the bot can't read it)"}` }));
}

/** Whether any pipeline takes work in from this connection (a trigger watches it). */
export const watchesConnector = (pipelines: { triggers?: { connector?: string }[] }[], id: string) => pipelines.some((p) => p.triggers?.some((t) => t.connector === id));
