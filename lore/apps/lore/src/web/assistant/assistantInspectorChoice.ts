const STORAGE_KEY = "lore.assistant.inspectorOpen";

/**
 * Reads the persisted right-inspector open/closed preference for this browser
 * (#Q5421). Defaults to `true` on desktop when unset. Closed below `lg`
 * whatever was chosen: the inspector is a sheet there, and an open one would
 * cover the conversation the reader came for.
 */
export const readInspectorOpen = (): boolean => {
  try {
    if (window.matchMedia("(max-width: 1023px)").matches) return false;
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw === null) return true;
    return raw === "1";
  } catch {
    return true;
  }
};

/**
 * Persists the right-inspector open/closed preference for this browser (#Q5421).
 */
export const writeInspectorOpen = (open: boolean): void => {
  try {
    window.localStorage.setItem(STORAGE_KEY, open ? "1" : "0");
  } catch {
    // Ignore storage quota or private-browsing errors.
  }
};
