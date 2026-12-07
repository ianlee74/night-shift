import type { CallResult } from "../shared/protocol";

declare global {
  interface Window {
    nightShift: {
      call<T = unknown>(cmd: string, args?: unknown): Promise<CallResult<T>>;
      on(topic: string, fn: (data: unknown) => void): () => void;
      window(op: "minimize" | "maximize" | "close" | "state"): Promise<{ maximized: boolean; fullScreen: boolean } | null>;
      platform: string;
    };
  }
}

export {};
