import type { Page } from "@playwright/test";
import { waitForEmail, waitForHydration } from "alepha/testing/playwright";

import { expect, test } from "./_fixtures.ts";
import { signInAsAdmin } from "./_helpers.ts";

// No wipe of the dev-mail directory here: spec files run in parallel
// workers, and deleting every `.eml.json` used to race another file's
// registration between "submit" and "find the verification mail". Every
// lookup filters on its own unique address, so nothing needs clearing.

/**
 * The email, Continue, then the code read off disk: the register page of an
 * instance that sends mail is the email-first flow (#E199), and the code
 * makes the account.
 */
const sendCode = async (page: Page, email: string): Promise<string> => {
  const field = page.getByRole("textbox", { name: "Email", exact: true });
  const otp = page.locator("input[data-input-otp]");
  const sentAfter = Date.now();
  // Each action times out on its own: the code may be sent while the next try
  // waits for a button that is gone (#Q5998).
  await waitForHydration(page);
  await expect(async () => {
    if (!(await otp.isVisible())) {
      await field.fill(email, { timeout: 2_000 });
      await expect(field).toHaveValue(email, { timeout: 2_000 });
      await page
        .getByRole("button", { name: /^continue$/i })
        .click({ timeout: 2_000 });
    }
    await expect(otp).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 30_000 });

  const { code } = await waitForEmail(email, {
    since: sentAfter,
    timeout: 15_000,
  });
  expect(code).toHaveLength(6);
  return code!;
};

/**
 * {@link sendCode}, then the code typed in: the sixth digit submits it.
 */
const sendAndEnterCode = async (page: Page, email: string) => {
  const code = await sendCode(page, email);
  await page.locator("input[data-input-otp]").fill(code);
};

/**
 * The passkey offer after sign-up, when the browser can make one: the screen
 * after the code where the realm asks no names, as here by default.
 */
const declinePasskey = async (page: Page) => {
  const later = page.getByRole("button", { name: /^not now$/i });
  if (
    await later.waitFor({ timeout: 15_000 }).then(
      () => true,
      () => false,
    )
  ) {
    await later.click();
  }
};

test.describe("Register", () => {
  test("asks the email alone under Create your account, with the captcha out of sight", async ({
    page,
  }) => {
    await page.goto("/auth/register");
    // `networkidle` never settles once Turnstile is loaded: its widget polls.
    await page.waitForLoadState("domcontentloaded");

    await expect(page.getByText("Create your account")).toBeVisible();
    await expect(
      page.getByRole("textbox", { name: "Email", exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("textbox", { name: "Password", exact: true }),
    ).toHaveCount(0);
    // The test site key (`1x...AA`) passes without a challenge, so the
    // widget is mounted and takes no room.
    await expect(page.getByTestId("captcha")).toHaveAttribute(
      "data-shown",
      "false",
    );
  });

  test("registers by code and lands signed in on home", async ({ page }) => {
    test.setTimeout(60_000);
    const email = `usr${Date.now()}@example.com`;

    await page.goto("/auth/register");
    await page.waitForLoadState("domcontentloaded");
    await sendAndEnterCode(page, email);
    await declinePasskey(page);

    await page.waitForURL(/^http:\/\/[^/]+\/$/, { timeout: 15_000 });
  });

  test("a wrong code is refused on the page, which then takes the right one (#Q6523)", async ({
    page,
  }) => {
    test.setTimeout(60_000);
    const email = `wrongcode${Date.now()}@example.com`;
    const otp = page.locator("input[data-input-otp]");
    await page.goto("/auth/register");
    await page.waitForLoadState("domcontentloaded");
    const code = await sendCode(page, email);

    await otp.fill(code === "000000" ? "111111" : "000000");
    await expect(
      page.getByText(
        "That code did not work. Check it, or use Resend to get a new one.",
      ),
    ).toBeVisible({ timeout: 10_000 });
    await expect(page).toHaveURL(/\/auth\/register$/);

    await otp.fill(code);
    await declinePasskey(page);
    await page.waitForURL(/^http:\/\/[^/]+\/$/, { timeout: 15_000 });
  });

  test("asks the names after one email and one code where they are optional (#Q6523)", async ({
    page,
    browser,
    baseURL,
  }) => {
    test.setTimeout(90_000);
    const email = `named${Date.now()}@example.com`;

    const admin = await browser.newContext({ baseURL });
    const adminPage = await admin.newPage();
    await signInAsAdmin(adminPage);
    const parameterUrl = "/api/parameters/api.realms.users";
    const currentResponse = await adminPage.request.get(parameterUrl);
    expect(currentResponse.ok()).toBe(true);
    const { currentValue } = (await currentResponse.json()) as {
      currentValue: Record<string, unknown>;
    };
    const save = async (content: Record<string, unknown>) => {
      const response = await adminPage.request.post(parameterUrl, {
        data: { content, changeDescription: "Names for the register e2e" },
      });
      expect(response.ok()).toBe(true);
    };
    await save({ ...currentValue, firstNameLastName: "optional" });

    try {
      const sends: string[] = [];
      page.on("request", (request) => {
        const path = new URL(request.url()).pathname;
        if (/^\/_auth\/(start|code|code\/resend)$/.test(path)) sends.push(path);
      });
      await page.goto("/auth/register");
      await page.waitForLoadState("domcontentloaded");
      const code = await sendCode(page, email);
      // From here on: `sendCode` may press Continue again under load.
      sends.length = 0;
      await page.locator("input[data-input-otp]").fill(code);

      // The first code leads straight to the names, never back to the email.
      await expect(page.getByText("What should we call you?")).toBeVisible({
        timeout: 15_000,
      });
      await expect(page.getByTestId("auth-identifier")).toHaveText(email);
      expect(sends).toHaveLength(0);

      await page.getByRole("textbox", { name: "First name" }).fill("Ada");
      await page.getByRole("textbox", { name: "Last name" }).fill("Lovelace");
      await page.getByRole("button", { name: /^continue$/i }).click();
      await declinePasskey(page);
      await page.waitForURL(/^http:\/\/[^/]+\/$/, { timeout: 15_000 });
      expect(sends).toHaveLength(0);
    } finally {
      await save(currentValue);
      await admin.close();
    }
  });

  test("?intent=createProject shows banner and lands on /new-project after signup", async ({
    page,
  }) => {
    test.setTimeout(60_000);
    const email = `intent${Date.now()}@example.com`;

    await page.goto("/auth/register?intent=createProject");
    await page.waitForLoadState("domcontentloaded");

    await expect(page.getByText(/create an account to continue/i)).toBeVisible({
      timeout: 5_000,
    });

    await sendAndEnterCode(page, email);
    await declinePasskey(page);

    // Post-register redirect via ?r= → / ?action=createProject → Home pushes to projectCreate.
    await page.waitForURL(/\/new-project(\?|$)/, { timeout: 15_000 });
  });
});
