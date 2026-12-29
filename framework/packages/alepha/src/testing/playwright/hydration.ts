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
  await page.waitForSelector("html[data-alepha-hydrated='true']", options);
};
