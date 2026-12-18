import { useCallback, useEffect, useState, useSyncExternalStore } from "react";

const INSPECTOR_DRAWER_BELOW = 1280;
const INSPECTOR_KEY = "lore.chat.inspectorOpen";
const listeners = new Set<() => void>();

const subscribePreference = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

const readPreference = (): boolean | undefined => {
  if (typeof window === "undefined") return undefined;
  try {
    const raw = window.localStorage.getItem(INSPECTOR_KEY);
    if (raw === "1") return true;
    if (raw === "0") return false;
  } catch {
    // Ignore storage errors.
  }
  return undefined;
};

const readServerPreference = (): boolean | undefined => undefined;

const writePreference = (value: boolean): void => {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(INSPECTOR_KEY, value ? "1" : "0");
  } catch {
    // Ignore storage errors.
  }
  for (const listener of listeners) {
    listener();
  }
};

/**
 * Visibility of Chat's right-hand inspector pane (#Q5578), following
 * `useFolioPanes`'s rules without focus mode: open by default from 1280 px,
 * an overlay drawer closed by default below 1280 px, with the desktop
 * preference persisted per browser.
 */
export const useChatInspector = () => {
  const [drawer, setDrawer] = useState(false);
  const desktopPreference = useSyncExternalStore(
    subscribePreference,
    readPreference,
    readServerPreference,
  );
  const [drawerOpen, setDrawerOpen] = useState(false);

  useEffect(() => {
    const query = window.matchMedia(
      `(max-width: ${INSPECTOR_DRAWER_BELOW - 1}px)`,
    );
    const sync = () => {
      setDrawer(query.matches);
      if (query.matches) setDrawerOpen(false);
    };
    sync();
    query.addEventListener("change", sync);
    return () => query.removeEventListener("change", sync);
  }, []);

  const open = drawer ? drawerOpen : (desktopPreference ?? true);

  const setOpen = useCallback(
    (next: boolean) => {
      if (drawer) {
        setDrawerOpen(next);
      } else {
        writePreference(next);
      }
    },
    [drawer],
  );

  const toggle = useCallback(() => {
    setOpen(!open);
  }, [open, setOpen]);

  return {
    open,
    drawer,
    setOpen,
    toggle,
  };
};
