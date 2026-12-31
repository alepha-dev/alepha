import type { Page } from "@playwright/test";

/**
 * Wait until React has taken over a server-rendered page.
 *
 * To call before the first click or keystroke on a page: until then a typed
 * value is discarded, and a submitted form is posted by the browser itself.
 */
export const waitForHydration = async (
  page: Page,
  options: { timeout?: number } = {},
): Promise<void> => {
  // Not "visible", the default: `<html>` has no height when everything in the
  // page is positioned, as on the home page of a new app.
  await page.waitForSelector("html[data-alepha-hydrated='true']", {
    ...options,
    state: "attached",
  });
};
