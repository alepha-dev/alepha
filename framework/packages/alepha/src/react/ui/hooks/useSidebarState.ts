import { useAlepha } from "alepha/react";

import { uiAtom, type UiState } from "../atoms/uiAtom.ts";
import { useUiState } from "./useUiState.ts";

/**
 * Read and update the sidebar collapsed state. The value is persisted via the
 * `alepha-ui` cookie so it survives reloads.
 *
 * ## The server never reads it
 *
 * The server render and the hydration pass both see the default (expanded),
 * whatever the visitor's cookie says (see `useUiState`). The shell's markup
 * is therefore the same for every visitor, which keeps its pages shareable
 * by the page cache and keeps prerendered pages free of hydration
 * mismatches. The preference arrives on the first commit after
 * hydration.
 *
 * Until then, the boot script `UiPersistence` injects has already put
 * `data-sidebar="collapsed"` on `<html>` from the cookie, and `@alepha/ui`'s
 * stylesheet holds an expanded sidebar at its collapsed width under that
 * attribute: no flash of the wide sidebar. Updating the preference keeps the
 * attribute in step.
 *
 * @example
 * const { collapsed, setCollapsed, toggle } = useSidebarState();
 */
export const useSidebarState = () => {
  const alepha = useAlepha();
  const [state, set] = useUiState();
  const collapsed = state.sidebar.collapsed;
  // The store's value now, not this render's: a resize that unfolds the
  // sidebar keeps its width and opens it in one handler, and the second
  // write must not undo the first.
  const latest = (): UiState =>
    alepha.store.get(uiAtom) ?? uiAtom.options.default!;

  const setCollapsed = (next: boolean) => {
    const now = latest();
    set({ ...now, sidebar: { ...now.sidebar, collapsed: next } });
    if (typeof document !== "undefined") {
      document.documentElement.setAttribute(
        "data-sidebar",
        next ? "collapsed" : "expanded",
      );
    }
  };

  /**
   * Keeps the expanded width a resizable shell's edge was dragged to, and
   * puts it on `<html>` as `--alepha-sidebar-width`, the variable the boot
   * script paints from the cookie before hydration.
   */
  const setWidth = (next: number | undefined) => {
    const now = latest();
    const { width: _width, ...sidebar } = now.sidebar;
    set({
      ...now,
      sidebar: next === undefined ? sidebar : { ...sidebar, width: next },
    });
    if (typeof document !== "undefined") {
      if (next === undefined) {
        document.documentElement.style.removeProperty("--alepha-sidebar-width");
      } else {
        document.documentElement.style.setProperty(
          "--alepha-sidebar-width",
          `${next}px`,
        );
      }
    }
  };

  return {
    collapsed,
    setCollapsed,
    width: state.sidebar.width,
    setWidth,
    toggle: () => setCollapsed(!collapsed),
  };
};
