// Live media-query match (docs/plans/ui-overhaul.md §5.3, §8 contract): useMedia(query) -> boolean.
// Reads synchronously on the first render, so the shell picks aside or drawer without a flash.
import { useCallback, useSyncExternalStore } from "react";

function mql(query: string): MediaQueryList | null {
  try { return typeof window !== "undefined" && typeof window.matchMedia === "function" ? window.matchMedia(query) : null; } catch { return null; }
}

export function useMedia(query: string): boolean {
  const subscribe = useCallback((onChange: () => void) => {
    const m = mql(query);
    if (!m) return () => {};
    m.addEventListener("change", onChange);
    return () => m.removeEventListener("change", onChange);
  }, [query]);
  const get = useCallback(() => mql(query)?.matches ?? false, [query]);
  return useSyncExternalStore(subscribe, get, () => false);
}
