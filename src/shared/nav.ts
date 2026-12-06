/** The app's pages and the side menu's sections, shared by the window and the tests. */

export const PAGES = [
  { id: "overview", label: "Overview" },
  { id: "flow", label: "Flow" },
  { id: "lanes", label: "Lanes" },
  { id: "work", label: "Work" },
  { id: "needs", label: "Needs you" },
  { id: "verify", label: "Verify" },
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
export interface Section {
  id: string;
  label: string;
  views: [{ id: PageId; label: string }, ...{ id: PageId; label: string }[]];
  /** Page ids that open in this section without a tab of their own. */
  also?: PageId[];
}
export const SECTIONS: [Section, ...Section[]] = [
  { id: "home", label: "Home", views: [{ id: "overview", label: "Overview" }] },
  {
    id: "work",
    label: "Work",
    views: [{ id: "work", label: "Work" }],
    also: ["needs", "verify"],
  },
  {
    id: "pipelines",
    label: "Pipelines",
    views: [
      { id: "pipelines", label: "Design" },
      { id: "flow", label: "Live flow" },
      { id: "lanes", label: "Lanes" },
    ],
  },
  {
    id: "spend",
    label: "Spend",
    views: [{ id: "usage", label: "Spend" }],
    also: ["runs"],
  },
  { id: "settings", label: "Settings", views: [{ id: "settings", label: "Settings" }] },
  { id: "help", label: "Help", views: [{ id: "help", label: "Help" }] },
];
export const sectionOf = (page: PageId) => SECTIONS.find((s) => s.views.some((v) => v.id === page) || s.also?.includes(page)) ?? SECTIONS[0];

/** Settings' tabs, in order. `/settings <tab>` and `/open` use the same list. */
export const SETTINGS_TABS = [
  { id: "connectors", label: "Connectors" },
  { id: "workers", label: "Workers" },
  { id: "providers", label: "Providers" },
  { id: "models", label: "Models" },
  { id: "budgets", label: "Budgets" },
  { id: "projects", label: "Projects" },
  { id: "modules", label: "Modules" },
  { id: "app", label: "App" },
] as const;
