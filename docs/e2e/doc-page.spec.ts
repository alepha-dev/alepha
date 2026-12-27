import { expect, test } from "@playwright/test";

/**
 * What a doc page offers beside its text: the neighbours, the headings and
 * the copy buttons (#Q6418).
 */
test.describe("Doc page", () => {
  test("Prev and Next lead to the neighbours of the page, not of its namesake", async ({
    page,
  }) => {
    // Two of the pages whose file is named `core.md`.
    const seen = new Set<string>();
    for (const slug of ["packages-alepha-core", "packages-alepha-orm-core"]) {
      const response = await page.goto(`/docs/${slug}`);
      expect(response?.status()).toBe(200);
      await page.waitForLoadState("networkidle");
      const next = page.getByRole("button", { name: /Go to next page/ });
      await next.click();
      await expect(page).not.toHaveURL(new RegExp(`/docs/${slug}$`));
      seen.add(page.url());
      await page.waitForLoadState("networkidle");
      await page.getByRole("button", { name: /Go to previous page/ }).click();
      await expect(page).toHaveURL(new RegExp(`/docs/${slug}$`));
    }
    expect(seen.size).toBe(2);
  });

  test("a heading and its outline entry show a component's name", async ({
    page,
  }) => {
    await page.goto("/docs/guides-frontend-routing");
    await expect(
      page.getByRole("heading", { name: "<Link> component" }),
    ).toBeVisible();
    await expect(
      page.getByRole("link", { name: "<Link> component", exact: true }),
    ).toHaveCount(1);
  });

  test("llms in the command palette opens the file", async ({ page }) => {
    await page.goto("/docs/guides-introduction");
    await page.waitForLoadState("networkidle");
    await page.keyboard.press("Control+k");
    const dialog = page.getByRole("dialog", { name: "Search documentation" });
    await dialog.getByRole("combobox").fill("llms");
    await dialog.getByRole("option", { name: /^llms/ }).first().click();
    await expect(page).toHaveURL(/\/llms\.txt$/);
    await expect(page.locator("body")).toContainText("Alepha");
  });
});
