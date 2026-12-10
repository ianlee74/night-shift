/** Where an app update stands. Main tracks it and pushes it to the window as the `update.state` topic. */
export type UpdateState =
  | { phase: "none" }
  | { phase: "available"; version: string }
  | { phase: "downloading"; version: string; percent: number; installAfter: boolean }
  | { phase: "ready"; version: string }
  | { phase: "installing"; version: string }
  | { phase: "error"; version: string; message: string; downloaded: boolean };
