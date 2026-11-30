/**
 * `@alepha/lore/playwright/fixtures`: sign a Playwright test in as one of
 * the project's personas (#Q4602), through a sign-in URL Lore mints for the
 * copy under test. It replaces the per-role `signIn` helpers an app writes
 * by hand, and needs no password, on a protected copy too.
 *
 * ```ts
 * import { expect, test } from "@alepha/lore/playwright/fixtures";
 *
 * test("C1 lists the code @U7", async ({ page, loginAs }) => {
 *   await loginAs("A3"); // or "Léa", or nothing: the actor of @U7
 *   await page.goto("/promotions");
 * });
 * ```
 *
 * Reads `LORE_URL`, `LORE_API_KEY` (an ordinary API key, never an agent
 * job's), `LORE_PROJECT`, `LORE_APP` and `LORE_ENV`, like the reporter.
 * `saveStorageState` signs a persona in once in a setup project and saves
 * the browser state, for tests that start signed in.
 *
 * A module of its own: the reporter (`@alepha/lore/playwright`) imports
 * `@playwright/test` for its types alone, and a fixture is built with
 * `test.extend`, which imports it at run time.
 *
 * @module
 */
import { type Browser, test as base } from "@playwright/test";

import { LorePersonaSignIn } from "./LorePersonaSignIn.ts";

export { expect } from "@playwright/test";
export {
  LorePersonaSignIn,
  type LorePersonaSignInOptions,
} from "./LorePersonaSignIn.ts";

/**
 * Signs the test's page in as a persona: its number (`"A3"`), its name, or
 * nothing for the first actor of the use case the test is tagged with
 * (`@U7`). Lands on `redirect` (default `/`).
 */
export type LoginAs = (
  persona?: string | number,
  options?: { redirect?: string },
) => Promise<void>;

export const test = base.extend<{ loginAs: LoginAs }>({
  loginAs: async ({ page }, provide, testInfo) => {
    const signIn = new LorePersonaSignIn();
    await provide(async (persona, options = {}) => {
      const who = persona ?? testInfo.tags.find((tag) => /^@U\d+$/i.test(tag));
      if (who === undefined) {
        throw new Error(
          "[lore] loginAs() names no persona and the test is tagged with no use case (@U7).",
        );
      }
      await page.goto(await signIn.signInUrl(who, options));
    });
  },
});

/**
 * Sign `persona` in once and save the browser's state at `path`, for a
 * setup project whose tests start signed in (`use: { storageState: path }`).
 */
export const saveStorageState = async (
  browser: Browser,
  persona: string | number,
  path: string,
  options: { redirect?: string } = {},
): Promise<void> => {
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    await page.goto(await new LorePersonaSignIn().signInUrl(persona, options));
    await context.storageState({ path });
  } finally {
    await context.close();
  }
};
