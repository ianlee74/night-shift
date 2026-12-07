/**
 * Making a GitHub App for Night Shift by hand, with GitHub's own form filled in: the address that
 * opens "Register new GitHub App" with the name, the permissions the connector needs and no
 * webhook already set (GitHub's URL parameters for a new app), and where to find it afterwards.
 * Used by the GitHub connector's setup walkthrough.
 */

/** What the app is given: Issues, Pull requests and Contents (read and write); Metadata comes with them. */
export const APP_PERMISSIONS = { issues: "write", pull_requests: "write", contents: "write", metadata: "read" } as const;

/** The GitHub website for an API address: github.com, or a GitHub Enterprise server's own. */
export function githubWebBase(apiBase?: string): string {
  if (!apiBase?.trim()) return "https://github.com";
  const u = new URL(apiBase.trim());
  if (u.hostname === "api.github.com") return "https://github.com";
  return `${u.protocol}//${u.host}${u.pathname.replace(/\/api\/v3\/?$/, "").replace(/\/+$/, "")}`;
}

/** Where an account's GitHub Apps live: your own (no org) or an organization's. */
export function appsSettingsUrl(o: { org?: string; apiBase?: string }): string {
  const web = githubWebBase(o.apiBase);
  const org = o.org?.trim();
  return org ? `${web}/organizations/${encodeURIComponent(org)}/settings/apps` : `${web}/settings/apps`;
}

/** GitHub's "Register new GitHub App" page with everything Night Shift needs already filled in. */
export function newAppUrl(o: { name: string; org?: string; apiBase?: string }): string {
  const params = new URLSearchParams({
    name: o.name.trim() || "Night Shift",
    description: "Night Shift works on issues and pull requests in the repos it is installed on.",
    url: githubWebBase(o.apiBase),
    public: "false",
    webhook_active: "false",
    ...APP_PERMISSIONS,
  });
  return `${appsSettingsUrl(o)}/new?${params}`;
}

/** Whether pasted text looks like a GitHub App private key. */
export const looksLikePem = (text: string) => /-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(text);
