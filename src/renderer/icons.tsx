import type { JSX, ReactNode } from "react";
import type { NavIcon } from "../shared/nav.js";

/** Hand-drawn outline icons for the menu: 24×24, drawn with the text colour, never read out. */
function Svg({ size = 18, children }: { size?: number; children: ReactNode }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      {children}
    </svg>
  );
}
type P = { size?: number };

/** The Assistant: a speech bubble with a sparkle. Filled softly while the Assistant is open. */
export const AssistantIcon = ({ size, filled }: { size?: number; filled?: boolean }) => (
  <Svg size={size}>
    <path d="M5 4.5h14a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-7.5L7 21v-3.5H5a2 2 0 0 1-2-2v-9a2 2 0 0 1 2-2z" fill={filled ? "currentColor" : "none"} fillOpacity={filled ? 0.18 : undefined} />
    <path d="M12 7.5l1.1 2.4 2.4 1.1-2.4 1.1L12 14.5l-1.1-2.4L8.5 11l2.4-1.1z" fill={filled ? "currentColor" : "none"} />
  </Svg>
);

/** Report a bug or request a feature: a bug seen from above. */
export const BugIcon = (p: P) => (
  <Svg {...p}>
    <path d="M7 12.5a5 5 0 0 1 10 0v3a5 5 0 0 1-10 0z" />
    <path d="M9 8.5a3 3 0 0 1 6 0" />
    <path d="M12 7.5v13" />
    <path d="M9.8 5.8 8 3.5M14.2 5.8 16 3.5" />
    <path d="M7.2 11 3.5 8.5M7 14.5H3M7.6 17.5 4 20M16.8 11l3.7-2.5M17 14.5h4M16.4 17.5 20 20" />
  </Svg>
);

/** A customization note on a step: a sheet with a folded corner and lines of writing. */
export const NoteIcon = (p: P) => (
  <Svg {...p}>
    <path d="M4 4h16v10.5L14.5 20H4z" />
    <path d="M20 14.5h-5.5V20" />
    <path d="M8 8.5h8M8 12h5" />
  </Svg>
);

export const HomeIcon = (p: P) => (
  <Svg {...p}>
    <path d="M3.5 11 12 4l8.5 7" />
    <path d="M5.5 9.5V20h13V9.5" />
    <path d="M10 20v-5.5h4V20" />
  </Svg>
);
export const WorkIcon = (p: P) => (
  <Svg {...p}>
    <path d="M3.5 13.5 6.5 5h11l3 8.5" />
    <path d="M3.5 13.5V19h17v-5.5h-5a3.5 3.5 0 0 1-7 0z" />
  </Svg>
);
export const PipelinesIcon = (p: P) => (
  <Svg {...p}>
    <circle cx="5.5" cy="6" r="2.5" />
    <circle cx="18.5" cy="12" r="2.5" />
    <circle cx="5.5" cy="18" r="2.5" />
    <path d="M8 6h4a4 4 0 0 1 4 4v.5M8 18h4a4 4 0 0 0 4-4v-.5" />
  </Svg>
);
export const SpendIcon = (p: P) => (
  <Svg {...p}>
    <circle cx="12" cy="12" r="9" />
    <path d="M8.5 15v-2.5M12 15V8.5M15.5 15v-4" />
  </Svg>
);
export const SettingsIcon = (p: P) => (
  <Svg {...p}>
    <circle cx="12" cy="12" r="3" />
    <path d="M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3M5.3 5.3l2.1 2.1M16.6 16.6l2.1 2.1M18.7 5.3l-2.1 2.1M7.4 16.6l-2.1 2.1" />
    <circle cx="12" cy="12" r="6.5" />
  </Svg>
);
export const HelpIcon = (p: P) => (
  <Svg {...p}>
    <circle cx="12" cy="12" r="9" />
    <path d="M9.5 9.5a2.5 2.5 0 1 1 3.6 2.2c-.7.4-1.1.9-1.1 1.8" />
    <path d="M12 16.8v.2" />
  </Svg>
);
/** Start from a sample: a gallery of ready-made pipelines. */
export const SampleIcon = (p: P) => (
  <Svg {...p}>
    <rect x="4" y="4" width="7" height="7" rx="1.5" />
    <rect x="13" y="4" width="7" height="7" rx="1.5" />
    <rect x="4" y="13" width="7" height="7" rx="1.5" />
    <rect x="13" y="13" width="7" height="7" rx="1.5" />
  </Svg>
);
/** Start empty: a blank page with a plus. */
export const BlankIcon = (p: P) => (
  <Svg {...p}>
    <path d="M6 3h8l5 5v11a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z" />
    <path d="M14 3v5h5" />
    <path d="M12 11v6M9 14h6" />
  </Svg>
);
/** Copy a pipeline: two overlapping rounded rectangles. */
export const CopyIcon = (p: P) => (
  <Svg {...p}>
    <rect x="8" y="8" width="12" height="12" rx="2" />
    <path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2" />
  </Svg>
);
/** Import a file: a down arrow into a tray. */
export const ImportIcon = (p: P) => (
  <Svg {...p}>
    <path d="M4 14v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4" />
    <path d="M12 3v12M7.5 10.5 12 15l4.5-4.5" />
  </Svg>
);
export const FolderIcon = (p: P) => (
  <Svg {...p}>
    <path d="M3 7a2 2 0 0 1 2-2h4l2 2.5h8a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
  </Svg>
);
/** Projects: folders stacked. */
export const FoldersIcon = (p: P) => (
  <Svg {...p}>
    <path d="M6 5.5h3.5l1.5 2h7a1.5 1.5 0 0 1 1.5 1.5v5" />
    <path d="M3.5 10a1.5 1.5 0 0 1 1.5-1.5h3l1.5 2H17a1.5 1.5 0 0 1 1.5 1.5v6.5A1.5 1.5 0 0 1 17 20H5a1.5 1.5 0 0 1-1.5-1.5z" />
  </Svg>
);
/** All projects (the Project avatar when no project is chosen): an outline star. */
export const AllProjectsIcon = (p: P) => (
  <Svg {...p}>
    <path d="M12 3.5l2.6 5.3 5.9.9-4.3 4.1 1 5.8L12 16.9l-5.2 2.7 1-5.8-4.3-4.1 5.9-.9z" />
  </Svg>
);
export const CheckIcon = (p: P) => (
  <Svg {...p}>
    <path d="m5 12.5 4.5 4.5L19 7.5" />
  </Svg>
);

export const NAV_ICON_VIEWS: Record<NavIcon, (p: P) => JSX.Element> = {
  home: HomeIcon,
  projects: FoldersIcon,
  work: WorkIcon,
  pipelines: PipelinesIcon,
  spend: SpendIcon,
  settings: SettingsIcon,
  help: HelpIcon,
};
