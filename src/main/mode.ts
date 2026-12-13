/** How a launch asked Night Shift to start: `--headless` (no window) and `--hidden` (the login item: minimized). */
export function parseMode(argv: readonly string[]): { headless: boolean; hidden: boolean } {
  return { headless: argv.includes("--headless"), hidden: argv.includes("--hidden") };
}
