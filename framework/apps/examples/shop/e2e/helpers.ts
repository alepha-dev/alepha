import type { Page } from "./fixtures.ts";
import { expect } from "./fixtures.ts";

/**
 * Walk the funnel up to the PSP redirect and finish the payment there.
 *
 * Shared because six specs need an order and none of them is *about* the
 * funnel. Written against visible text rather than test ids on purpose: if the
 * button a customer must find stops saying "Payer", these tests should fail.
 *
 * Returns the confirmation URL and the payment intent id - the latter is what
 * `settlePayment` needs when the payment was deferred.
 */
export const buy = async (
  page: Page,
  slug: string,
  options: {
    country?: string;
    postalCode?: string;
    locality?: string;
    shippingCode?: string;
    email?: string;
    /**
     * `"now"` confirms the payment on the PSP page, the way a card does.
     * `"later"` returns to the shop with the intent still open - a bank
     * redirect or a transfer - so the order lands on the confirmation page
     * `pending` and is settled afterwards through `settlePayment`.
     */
    settle?: "now" | "later";
  } = {},
) => {
  const {
    country = "FR",
    postalCode = "75001",
    locality = "Paris",
    shippingCode,
    email = "camille@example.test",
    settle = "now",
  } = options;

  await page.goto(`/produit/${slug}`);
  await page.getByRole("button", { name: "Ajouter au panier" }).click();
  // The toast is the signal the server accepted it — waiting on a timeout here is
  // what made the first exploratory pass flaky.
  await expect(page.getByText(/dans votre panier/)).toBeVisible();

  await page.goto("/commande");
  /*
   * Filled by `name`, not by label.
   *
   * `getByLabel("Adresse", { exact: true })` found nothing and took eight specs
   * down with it: a required field's `<label>` contains the asterisk, so its
   * accessible name is "Adresse *" and an exact match never lands. Non-exact
   * matching would work but is worse — "Adresse" is a prefix of other address
   * labels, so it would break the day a "Adresse de facturation" field appears.
   *
   * The `name` attribute is the field's identity and the controls set it. The
   * labels are still asserted, in the spec that is about the copy.
   */
  await page.locator('input[name="email"]').fill(email);
  await page.locator('input[name="fullName"]').fill("Camille Dupont");
  await page.locator('input[name="line1"]').fill("12 rue des Orfèvres");
  await page.locator('input[name="postalCode"]').fill(postalCode);
  await page.locator('input[name="locality"]').fill(locality);
  if (country !== "FR") {
    await selectCountry(page, country);
  }
  await page.getByRole("button", { name: "Continuer" }).click();

  // Step 2 — delivery.
  await expect(page.getByText("Comment livrons-nous ?")).toBeVisible();
  if (shippingCode) {
    await page.locator(`input[value="${shippingCode}"]`).check();
  }
  await page.getByRole("button", { name: "Continuer" }).click();

  // Step 3 — pay, which redirects to the mock PSP.
  await page.getByRole("button", { name: "Payer" }).click();
  await page.waitForURL(/\/payments\/mock-checkout\//);

  /*
   * The intent id is read off the PSP's own URL before leaving it: it is what
   * a webhook is keyed on, so it is what `settlePayment` needs to capture an
   * intent the buyer left open.
   */
  const intentId = page.url().match(/mock-checkout\/([0-9a-f-]{36})/)?.[1];

  if (settle === "later") {
    // Deliberately not named "Pay …": the confirm button below is matched by a
    // loose regex, and a second button with "Pay" in it would make it
    // ambiguous.
    await page
      .getByRole("button", { name: "Settle later (bank transfer)" })
      .click();
  } else {
    await page.getByRole("button", { name: /Pay|Confirm|Payer/ }).click();
  }

  await page.waitForURL(/\/commande\/[0-9a-f-]{36}/);
  return { url: page.url(), intentId: intentId as string };
};

/**
 * Capture a payment out of band, the way a PSP webhook does.
 *
 * Through `page.request` rather than a second tab: the point is that the
 * confirmation page finds out on its own, so nothing may touch the tab that is
 * showing it. `maxRedirects: 0` because the endpoint answers a browser with a
 * 302 back to the shop, which is of no use here.
 */
export const settlePayment = async (page: Page, intentId: string) => {
  const response = await page.request.post(
    `/payments/mock-checkout/${intentId}/confirm`,
    { form: { returnUrl: "/" }, maxRedirects: 0 },
  );
  expect(response.status()).toBe(302);
};

/**
 * The country picker is a combobox, so it needs opening before selecting.
 */
export const selectCountry = async (page: Page, code: string) => {
  const labels: Record<string, string> = {
    BE: "Belgique",
    DE: "Allemagne",
    NL: "Pays-Bas",
    IT: "Italie",
    ES: "Espagne",
  };
  await page.getByLabel("Pays").click();
  await page.getByRole("option", { name: labels[code] ?? code }).click();
};
