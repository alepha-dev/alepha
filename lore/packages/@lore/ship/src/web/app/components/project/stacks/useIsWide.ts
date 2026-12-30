import { useSyncExternalStore } from "react";

const QUERY = "(min-width: 1024px)";

const match = () =>
  typeof window === "undefined" ? undefined : window.matchMedia?.(QUERY);

const subscribe = (onChange: () => void) => {
  const query = match();
  if (!query) {
    return () => {};
  }
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
};

/**
 * Whether the window reaches Tailwind's `lg`, where a panel fits beside a
 * table. The server renders the wide page, as `useIsMobile` does.
 */
export const useIsWide = () =>
  useSyncExternalStore(
    subscribe,
    () => match()?.matches ?? true,
    () => true,
  );
