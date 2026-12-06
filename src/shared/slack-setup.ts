/** Plain-language checks for the Slack setup guide (renderer/pages/settings/SlackWizard.tsx). */

/** What's wrong with a pasted code, in words someone new to Slack apps can act on. */
export function tokenProblem(kind: "bot" | "app", raw: string): string | null {
  const v = raw.trim();
  if (!v) return null;
  if (kind === "bot") {
    if (v.startsWith("xoxb-")) return null;
    if (v.startsWith("xoxp-")) return "That's the User OAuth Token. Copy the one labelled Bot User OAuth Token instead: it starts with xoxb-.";
    if (v.startsWith("xapp-")) return "That's the app-level token, which comes later. For this step, copy the Bot User OAuth Token: it starts with xoxb-.";
    return "That doesn't look like the Bot User OAuth Token. It's a long code that starts with xoxb-, on Slack's Install App page.";
  }
  if (v.startsWith("xapp-")) return null;
  if (v.startsWith("xoxb-")) return "That's the bot token from the last step. Here, copy the app-level token you just made: it starts with xapp-.";
  return "That doesn't look like an app-level token. It's a long code that starts with xapp-, shown right after you click Generate.";
}

/** A connection check's answer, said plainly. */
export function explainSlackError(detail: string): string {
  if (/appToken/.test(detail)) {
    if (/invalid_auth|not_authed/.test(detail)) return "Slack didn't accept the app-level token. Copy it again with the Copy button next to it in Slack, so nothing gets cut off.";
    return `The app-level token didn't work. ${detail.replace(/^.*didn't work: /, "Slack said: ")}`;
  }
  if (/invalid_auth|not_authed/.test(detail)) return "Slack didn't accept that token. Copy it again with the Copy button next to it in Slack, so nothing gets cut off.";
  if (/token_revoked|account_inactive|app_uninstalled/.test(detail)) return "That token has been turned off in Slack (the app may have been removed). Install the app again and copy the new token.";
  if (/fetch failed|ENOTFOUND|ECONNREFUSED|ETIMEDOUT|timeout/i.test(detail)) return "Couldn't reach Slack. Check the internet connection and try again.";
  return `Slack said: ${detail}`;
}
