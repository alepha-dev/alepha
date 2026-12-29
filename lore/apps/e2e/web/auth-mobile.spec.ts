import type { Page } from "@playwright/test";
import { waitForHydration } from "alepha/testing/playwright";

import { expect, test } from "./_fixtures.ts";
import { registerAndVerify } from "./_helpers.ts";

/**
 * Sign-in and register on a phone (#Q6085): every control is at least 44px
 * tall, and the desktop keeps the kit's own sizes.
 *
 * An e2e because the claim is a height: jsdom has no layout.
 */

/**
 * The visible controls of the page shorter than a thumb, as "name height".
 */
const tooShort = (page: Page) =>
  page.evaluate(() =>
    [
      ...document.querySelectorAll<HTMLElement>(
        "button, a, input, [data-slot=input-otp-slot]",
      ),
    ]
      .filter((el) => el.checkVisibility({ visibilityProperty: true }))
      .map((el) => ({
        name: el.getAttribute("aria-label") ?? el.textContent ?? el.tagName,
        rect: el.getBoundingClientRect(),
      }))
      .filter((it) => it.rect.width > 1 && it.rect.height < 44)
      .map((it) => `${it.name.trim()} ${it.rect.height}`),
  );

const openAuth = async (page: Page, path: string) => {
  await page.goto(path);
  await expect(
    page.getByRole("button", { name: "Continue", exact: true }),
  ).toBeVisible({ timeout: 15_000 });
};

test.describe("Sign-in and register on a phone", () => {
  test("every control is a thumb tall, and the desktop's are unchanged", async ({
    page,
    browser,
    baseURL,
  }) => {
    test.setTimeout(120_000);
    const email = `authm${Date.now()}@example.com`;
    await registerAndVerify(page, email, "GoodPassw0rd");

    const phone = await browser.newContext({
      baseURL,
      viewport: { width: 390, height: 844 },
      hasTouch: true,
    });
    const visitor = await phone.newPage();
    try {
      await openAuth(visitor, "/auth/register");
      expect(await tooShort(visitor)).toEqual([]);

      await openAuth(visitor, "/auth/login");
      expect(await tooShort(visitor)).toEqual([]);

      // Each action times out on its own: the password step may arrive while
      // the next try waits for a field that is gone (#Q5998).
      await waitForHydration(visitor);
      const password = visitor.locator("input[type=password]");
      await expect(async () => {
        if (!(await password.isVisible())) {
          await visitor
            .locator("form input")
            .first()
            .fill(email, { timeout: 2_000 });
          await visitor
            .getByRole("button", { name: "Continue", exact: true })
            .click({ timeout: 2_000 });
        }
        await expect(password).toBeVisible({ timeout: 5_000 });
      }).toPass({ timeout: 30_000 });
      expect(await tooShort(visitor)).toEqual([]);

      await visitor.setViewportSize({ width: 1280, height: 800 });
      const signIn = visitor
        .locator("form")
        .getByRole("button", { name: "Sign in", exact: true });
      // Polled: a button animates to its new height.
      await expect
        .poll(async () => (await signIn.boundingBox())?.height)
        .toBe(32);
    } finally {
      await phone.close();
    }
  });
});
