import { useRef, useState } from "react";

/** Handlers that stay the same objects between renders, for memoised children, and always run the latest version. */
export function useStable<T extends object>(handlers: T): T {
  const latest = useRef(handlers);
  latest.current = handlers;
  const [stable] = useState(
    () => Object.fromEntries(Object.keys(handlers).map((k) => [k, (...args: unknown[]) => (latest.current as Record<string, (...a: unknown[]) => unknown>)[k]!(...args)])) as T,
  );
  return stable;
}
