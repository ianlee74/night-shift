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

/** Whether any pipeline takes work in from this connection (a trigger watches it). */
export const watchesConnector = (pipelines: { triggers?: { connector?: string }[] }[], id: string) => pipelines.some((p) => p.triggers?.some((t) => t.connector === id));
