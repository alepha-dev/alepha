export const SIDEBAR_MIN = 200;
export const SIDEBAR_MAX = 500;
export const SIDEBAR_DEFAULT = 280;
export const SIDEBAR_WIDTH_KEY = "alepha-docs-sidebar-width";

/**
 * The CSS variable the boot script sets on `<html>` to the stored width, and
 * the sidebar's width until React has read that width itself.
 */
export const SIDEBAR_WIDTH_VAR = "--docs-sidebar-width";

/** The width the reader last dragged the sidebar to, or the default. */
export const getInitialSidebarWidth = (): number => {
  if (typeof window !== "undefined") {
    const stored = localStorage.getItem(SIDEBAR_WIDTH_KEY);
    if (stored) {
      const width = Number.parseInt(stored, 10);
      if (width >= SIDEBAR_MIN && width <= SIDEBAR_MAX) {
        return width;
      }
    }
  }
  return SIDEBAR_DEFAULT;
};

/**
 * The same decision as {@link getInitialSidebarWidth}, as a string for
 * `<head>`, run before the first paint.
 *
 * The prerendered page cannot know a width kept in `localStorage`, and React
 * only reads it after hydration: a reader who once dragged the sidebar got a
 * page painted at the default width, then the content pushed sideways by the
 * difference, a layout shift on every load. This puts the stored width in
 * {@link SIDEBAR_WIDTH_VAR} first, the sidebar is drawn from that variable,
 * and the state React seeds at mount is the same number. It writes on
 * `<html>`, outside the tree React hydrates, as the theme's boot script does.
 *
 * ⚠️ Keep it in step with {@link getInitialSidebarWidth}.
 */
export const DOCS_SIDEBAR_BOOT_SCRIPT = `
  try {
    var width = parseInt(localStorage.getItem('${SIDEBAR_WIDTH_KEY}') || '', 10);
    if (width >= ${SIDEBAR_MIN} && width <= ${SIDEBAR_MAX}) {
      document.documentElement.style.setProperty('${SIDEBAR_WIDTH_VAR}', width + 'px');
    }
  } catch (e) {}
`.trim();
