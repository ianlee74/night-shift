import type { ReactNode } from "react";

/**
 * A small line icon for each AI provider type, drawn in currentColor like ConnectorIcon. Icons say
 * what kind of provider it is (a terminal program, an API, a shield…) rather than copying brand logos.
 * Unknown types (folder modules) get a spark.
 */

const spark = <path d="M12 3v4M12 17v4M3 12h4M17 12h4M6 6l2.5 2.5M15.5 15.5 18 18M6 18l2.5-2.5M15.5 8.5 18 6" />;

const paths: Record<string, ReactNode> = {
  // Claude Code: a program run in a terminal.
  "claude-code": (
    <>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path d="m7 9 3 3-3 3M13 15h4" />
      <path d="M17.5 6.5v2M16.5 7.5h2" />
    </>
  ),
  // Anthropic API: a request to a service.
  anthropic: (
    <>
      <path d="M8 6 3 12l5 6M16 6l5 6-5 6" />
      <path d="M12 8v8M8.5 10l7 4M15.5 10l-7 4" />
    </>
  ),
  // OpenAI: a model, a network of nodes.
  openai: (
    <>
      <circle cx="12" cy="5" r="2" />
      <circle cx="5" cy="17" r="2" />
      <circle cx="19" cy="17" r="2" />
      <circle cx="12" cy="12" r="2" />
      <path d="M12 7v3M10.3 13.2 6.6 15.8M13.7 13.2l3.7 2.6M7 17h10" />
    </>
  ),
  // TypeSafe.ai: a checked, guarded answer.
  typesafe: (
    <>
      <path d="M12 3 4 6v6c0 4.5 3.4 8 8 9 4.6-1 8-4.5 8-9V6Z" />
      <path d="m8.5 12 2.5 2.5 4.5-5" />
    </>
  ),
};

export function ProviderIcon({ type, size = 18 }: { type: string; size?: number }) {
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
      {paths[type] ?? spark}
    </svg>
  );
}
