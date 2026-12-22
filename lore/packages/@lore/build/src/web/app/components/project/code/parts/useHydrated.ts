import { useSyncExternalStore } from "react";

/**
 * Whether the page runs in the reader's browser: false on the server and for
 * the hydration pass, so what depends on the reader's clock or timezone
 * renders the same on both.
 */
export const useHydrated = (): boolean =>
  useSyncExternalStore(
    subscribe,
    () => true,
    () => false,
  );

const subscribe = () => () => {};
