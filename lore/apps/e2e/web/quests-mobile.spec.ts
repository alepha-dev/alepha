import { expect, test } from "./_fixtures.ts";
import { createProjectViaWizard, registerAndVerify } from "./_helpers.ts";

/**
 * The Quests page on a phone (#Q6086): the list only, whatever view was
 * chosen, and that choice is found again on a wider screen.
 */
test.describe("Quests on a phone", () => {
  test("shows the list with no switch, and keeps the Board choice for the desktop", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const t = Date.now();
    await registerAndVerify(page, `qm${t}@example.com`, "GoodPassw0rd");
    const { slug } = await createProjectViaWizard(page, `QM${t}`.slice(0, 20));

    const views = page.getByTestId("quests-view-switch");
    const addCard = page.getByText("Add a card").first();
    const refresh = page.getByRole("button", { name: /refresh/i }).first();

    await page.goto(`/${slug}/quests`);
    await views.getByRole("radio", { name: "Board" }).click();
    await expect(addCard).toBeVisible({ timeout: 15_000 });

    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload();
    await expect(refresh).toBeVisible({ timeout: 15_000 });
    await expect(views).toBeHidden();
    await expect(addCard).toBeHidden();

    await page.setViewportSize({ width: 1280, height: 800 });
    await page.reload();
    await expect(views).toBeVisible({ timeout: 15_000 });
    await expect(addCard).toBeVisible();
  });
});
