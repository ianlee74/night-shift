import type { CallResult } from "../shared/protocol";
import type { CheckResult, UpdateNowResult, UpdateState } from "../shared/update";

export type { UpdateState };

declare global {
  interface Window {
    nightShift: {
      call<T = unknown>(cmd: string, args?: unknown): Promise<CallResult<T>>;
      on(topic: string, fn: (data: unknown) => void): () => void;
      window(op: "minimize" | "maximize" | "close" | "state"): Promise<{ maximized: boolean; fullScreen: boolean } | null>;
      update?(op: "state" | "install"): Promise<UpdateState | null>;
      update?(op: "check"): Promise<CheckResult | null>;
      update?(op: "update-now"): Promise<UpdateNowResult | null>;
      platform: string;
    };
  }
}

export {};
