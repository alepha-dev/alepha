import { expect, test } from "./_fixtures.ts";
import { registerAndVerify } from "./_helpers.ts";

/**
 * A guest's Lore (#Q4775, #Q4776): every new account is a guest, which
 * creates no project. Its Home says it waits for an invitation, no "Create
 * project" entry is offered, the create page says the same as Home, and the
 * server refuses the create anyway.
 */
test.describe("A guest", () => {
  test("signs up, sees the waiting Home, and cannot create a project", async ({
    page,
  }) => {
    const email = `guest-${Date.now()}@example.com`;
    await registerAndVerify(page, email, "GoodPassw0rd", { guest: true });

    await expect(page.getByTestId("home-waiting")).toBeVisible();
    await expect(page.getByText("Waiting for an invitation")).toBeVisible();
    await expect(
      page.getByRole("link", { name: /start your first project/i }),
    ).toHaveCount(0);
    await expect(page.getByTestId("home-new-project")).toHaveCount(0);

    // Its URL shows the same page, never the wizard.
    await page.goto("/new-project");
    await expect(page.getByTestId("home-waiting")).toBeVisible();
    await expect(
      page.getByRole("textbox", { name: /project name|title/i }),
    ).toHaveCount(0);

    // And the server refuses it, whatever the page shows.
    const refused = await page.request.post("/api/createProject", {
      data: { title: "Not mine to make" },
    });
    expect(refused.status()).toBe(403);
  });
});
