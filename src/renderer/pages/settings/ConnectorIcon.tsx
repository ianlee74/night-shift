import type { ReactNode } from "react";

/**
 * A small line icon for each connector type, drawn in currentColor so it follows the theme.
 * Icons say what the connector is for (chat, mail, folder, tickets…) rather than copying brand logos.
 * Unknown types (folder modules, MCP servers someone adds later) get a plug.
 */

const paths: Record<string, ReactNode> = {
  // Slack: channels.
  slack: (
    <>
      <path d="M9 4 7 20M17 4l-2 16M4 9h16M3.5 15h16" />
    </>
  ),
  // Discord: a conversation.
  discord: (
    <>
      <path d="M4 5h11a2 2 0 0 1 2 2v6a2 2 0 0 1-2 2H9l-4 3v-3H4a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2Z" />
      <path d="M19 9h1a2 2 0 0 1 2 2v6a2 2 0 0 1-2 2h-1v3l-4-3h-4" />
    </>
  ),
  email: (
    <>
      <rect x="3" y="5" width="18" height="14" rx="2" />
      <path d="m3 7 9 6 9-6" />
    </>
  ),
  folder: <path d="M3 6a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z" />,
  // Freshdesk: support tickets.
  freshdesk: (
    <>
      <path d="M3 7a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v2a3 3 0 0 0 0 6v2a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-2a3 3 0 0 0 0-6Z" />
      <path d="M14 5v2M14 11v2M14 17v2" />
    </>
  ),
  // GitHub: branches and pull requests.
  github: (
    <>
      <circle cx="6" cy="5" r="2" />
      <circle cx="6" cy="19" r="2" />
      <circle cx="18" cy="7" r="2" />
      <path d="M6 7v10M18 9c0 5-6 4-11.5 8.5" />
    </>
  ),
  // Azure DevOps: a board of work items beside a branch.
  "azure-devops": (
    <>
      <rect x="3" y="4" width="8" height="16" rx="1.5" />
      <path d="M5.5 8h3M5.5 12h3M5.5 16h3" />
      <circle cx="16" cy="6" r="2" />
      <circle cx="16" cy="18" r="2" />
      <path d="M16 8v8M16 12h4" />
    </>
  ),
  mcp: (
    <>
      <path d="M9 3v5M15 3v5M6 8h12v3a6 6 0 0 1-12 0Z" />
      <path d="M12 17v4" />
    </>
  ),
  script: (
    <>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path d="m7 9 3 3-3 3M13 15h4" />
    </>
  ),
  "web-search": (
    <>
      <circle cx="11" cy="11" r="7" />
      <path d="M4 11h14M11 4c2 2 3 4.5 3 7s-1 5-3 7c-2-2-3-4.5-3-7s1-5 3-7ZM16 16l5 5" />
    </>
  ),
  // Webhook: a link that posts outward.
  webhook: (
    <>
      <path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1" />
      <path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1" />
    </>
  ),
};

export function ConnectorIcon({ type, size = 18 }: { type: string; size?: number }) {
  return (
    <svg
      className="connector-icon"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      data-type={type}
    >
      {paths[type] ?? paths.mcp}
    </svg>
  );
}
