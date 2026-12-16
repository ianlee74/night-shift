/** The result of a check started from Settings. */
export type CheckResult =
  | { result: "up-to-date"; current: string }
  | { result: "available"; version: string }
  | { result: "error"; message: string }
  | { result: "unavailable" }; // development build, headless, or no updater

/** The result of Update now in Settings: a check, then the install when a newer version is found. */
export type UpdateNowResult =
  | CheckResult
  | { result: "updating"; version: string } // downloading (shown in the title bar), then installs and restarts
  | { result: "cancelled"; version: string }; // steps were running and the owner chose not to update

/** Where an app update stands. Main tracks it and pushes it to the window as the `update.state` topic. */
export type UpdateState =
  | { phase: "none" }
  | { phase: "available"; version: string }
  | { phase: "downloading"; version: string; percent: number; installAfter: boolean }
  | { phase: "ready"; version: string }
  | { phase: "installing"; version: string }
  | { phase: "error"; version: string; message: string; downloaded: boolean };
