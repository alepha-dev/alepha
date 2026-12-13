import { expect, test } from "./_fixtures.ts";
import { createProjectViaWizard, registerAndVerify } from "./_helpers.ts";

/**
 * Settings > Hosts > Machines, end to end (#Q4951, epic #E205): the owner
 * enrols a machine, reads the one command to run on it, with its one-time
 * token, and finds the row waiting for enrolment; then deletes it.
 */
test.describe("Machines", () => {
  test("the owner enrols a machine, reads its install command once, and deletes it", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await registerAndVerify(
      page,
      `machines-owner-${crypto.randomUUID()}@example.com`,
      "GoodPassw0rd",
    );
    const { slug } = await createProjectViaWizard(page, "Machines");

    await page.goto(`/${slug}/settings/machines`);
    await page.getByRole("button", { name: "Add a machine" }).click();
    await page.getByRole("textbox").last().fill("ovh-2");
    await page.getByRole("button", { name: "Add", exact: true }).click();

    const install = page.getByText(/LORE_TOKEN=mch_enr_/);
    await expect(install).toBeVisible({ timeout: 15_000 });
    await expect(install).toContainText("https://alepha.dev/bay/install.sh");
    await expect(install).toContainText(
      `LORE_URL=${new URL(page.url()).origin}`,
    );

    const row = page.locator("tbody tr").filter({ hasText: "ovh-2" });
    await expect(row.getByTestId("machine-state")).toContainText(
      "Waiting for enrolment",
    );

    await page.getByRole("button", { name: "I ran it" }).click();
    await expect(install).toBeHidden();

    await row.getByRole("button", { name: /row actions/i }).click();
    await page.getByRole("menuitem", { name: "Delete" }).click();
    await page.getByRole("button", { name: "Delete", exact: true }).click();
    await expect(row).toBeHidden({ timeout: 15_000 });
  });
});
