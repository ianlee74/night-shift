/** The app's pages and the side menu's sections, shared by the window and the tests. */

export const PAGES = [
  { id: "overview", label: "Overview" },
  { id: "projects", label: "Projects" },
  { id: "work", label: "Work" },
  { id: "needs", label: "Needs you" },
  { id: "runs", label: "Runs" },
  { id: "usage", label: "Usage" },
  { id: "pipelines", label: "Pipelines" },
  { id: "settings", label: "Settings" },
  { id: "help", label: "Help" },
] as const;
export type PageId = (typeof PAGES)[number]["id"];

/**
 * The sections of the side menu. Each holds one or more views (the page ids above); a view
 * opened by id (a link, a notification) lands in its section.
 */
export const NAV_ICONS = ["home", "projects", "work", "pipelines", "spend", "settings", "help"] as const;
export type NavIcon = (typeof NAV_ICONS)[number];

export interface Section {
  id: string;
  label: string;
  /** Which icon the menu draws for it. */
  icon: NavIcon;
  /** Sits apart, at the bottom of the menu. */
  foot?: true;
  views: [{ id: PageId; label: string }, ...{ id: PageId; label: string }[]];
  /** Page ids that open in this section without a tab of their own. */
  also?: PageId[];
}
export const SECTIONS: [Section, ...Section[]] = [
  { id: "home", label: "Home", icon: "home", views: [{ id: "overview", label: "Overview" }] },
  { id: "projects", label: "Projects", icon: "projects", views: [{ id: "projects", label: "Projects" }] },
  {
    id: "work",
    label: "Work",
    icon: "work",
    views: [{ id: "work", label: "Work" }],
    also: ["needs"],
  },
  {
    id: "pipelines",
    label: "Pipelines",
    icon: "pipelines",
    views: [{ id: "pipelines", label: "Pipelines" }],
  },
  {
    id: "spend",
    label: "Spend",
    icon: "spend",
    views: [{ id: "usage", label: "Spend" }],
    also: ["runs"],
  },
  { id: "settings", label: "Settings", icon: "settings", foot: true, views: [{ id: "settings", label: "Settings" }] },
  { id: "help", label: "Help", icon: "help", foot: true, views: [{ id: "help", label: "Help" }] },
];

/** The menu's sections in two groups: the main ones under the project avatar, and the foot at the bottom. */
export function navGroups(): { main: Section[]; foot: Section[] } {
  return { main: SECTIONS.filter((s) => !s.foot), foot: SECTIONS.filter((s) => s.foot) };
}

/** The project avatar's letters: the first letters of its first two words, uppercase. */
export function projectInitials(name: string): string {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => [...w][0]!.toUpperCase())
    .join("");
}
export const sectionOf = (page: PageId) => SECTIONS.find((s) => s.views.some((v) => v.id === page) || s.also?.includes(page)) ?? SECTIONS[0];

/** Settings' tabs, in order. `/settings <tab>` and `/open` use the same list. */
export const SETTINGS_TABS = [
  { id: "connectors", label: "Connectors" },
  { id: "ai", label: "AI" },
  { id: "budgets", label: "Budgets" },
  { id: "modules", label: "Modules" },
  { id: "plugins", label: "Plugins" },
  { id: "app", label: "App" },
] as const;
