import { expect, test } from "./_fixtures.ts";
import {
  apiPath,
  confirmDialog,
  createProjectViaWizard,
  registerAndVerify,
} from "./_helpers.ts";

/**
 * Settings > Hosts > Accounts, end to end (#Q4962, epic #E206): the old
 * agent accounts link lands on Accounts; the owner adds a Claude
 * subscription, sees the terminal command that does the same without the
 * secret, finds the row with its masked hint and Active status, and the API
 * never answers the secret; then revokes it. A Cloudflare account needs a
 * live Cloudflare check, so its flows are the jsdom spec's and
 * `apps/lore/test` against a fake Cloudflare.
 */
test.describe("Accounts", () => {
  test("the owner adds a Claude account, reads it back without its secret, and revokes it", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await registerAndVerify(
      page,
      `accounts-owner-${crypto.randomUUID()}@example.com`,
      "GoodPassw0rd",
    );
    const { id: projectId, slug } = await createProjectViaWizard(
      page,
      "Accounts",
    );

    // A saved link to the old page lands on Accounts.
    await page.goto(`/${slug}/settings/agent-accounts`);
    await expect(page).toHaveURL(new RegExp(`/${slug}/settings/accounts$`));

    await page.getByRole("button", { name: "Add an account" }).click();
    const dialog = page.getByTestId("account-add-dialog");
    await expect(dialog).toBeVisible();
    await dialog.getByRole("radio", { name: "Claude", exact: true }).click();
    await page.getByTestId("account-add-name").fill("team-max");
    const secret = `sk-ant-oat01-${crypto.randomUUID().replaceAll("-", "")}`;
    await page.getByTestId("account-add-secret").fill(secret);
    // The terminal command names the account, never the secret.
    const command = page.getByTestId("account-add-command");
    await expect(command).toContainText("lore account create");
    await expect(command).toContainText("team-max");
    await expect(command).not.toContainText(secret);
    await page.getByTestId("account-add-submit").click();
    await expect(dialog).toBeHidden({ timeout: 15_000 });

    const row = page.locator("tbody tr").filter({ hasText: "team-max" });
    await expect(row).toBeVisible();
    await expect(row.getByTestId("account-status")).toContainText("Active");
    await expect(row.getByTestId("account-hint")).toContainText(
      secret.slice(-4),
    );
    await expect(row).not.toContainText(secret);

    // No read answers the secret.
    const listed = await page.evaluate(
      async (url) => {
        const response = await fetch(url, { credentials: "include" });
        return response.text();
      },
      (await apiPath(page, "listAccounts")).replace(
        ":projectId",
        String(projectId),
      ),
    );
    expect(listed).toContain("team-max");
    expect(listed).not.toContain(secret);

    await row.getByRole("button", { name: /row actions/i }).click();
    await page.getByRole("menuitem", { name: "Revoke" }).click();
    await confirmDialog(page, "Revoke");
    await expect(row.getByTestId("account-status")).toContainText("Revoked", {
      timeout: 15_000,
    });
  });
});
