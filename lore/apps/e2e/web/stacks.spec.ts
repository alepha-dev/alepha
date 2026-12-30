import type { Page } from "@playwright/test";

import { expect, test } from "./_fixtures.ts";
import {
  createProjectViaWizard,
  registerAndVerify,
  setCapability,
} from "./_helpers.ts";

/**
 * The stack console (#E79, #Q2696): the Stacks list, a stack environment's
 * tabs, services and their panel, variables, revisions with their diff, and settings. No
 * machine is involved: what a page shows before anything is deployed, and
 * every write that is Lore's own.
 */
const compose = (redisTag: string) =>
  [
    "services:",
    "  db:",
    "    image: postgres:17-alpine",
    "    environment:",
    "      POSTGRES_PASSWORD: ${DB_PASSWORD}",
    "  cache:",
    `    image: redis:${redisTag}`,
    "    x-lore:",
    '      routes: ["@"]',
    "volumes: {}",
    "",
  ].join("\n");

const api = async <T>(
  page: Page,
  method: string,
  url: string,
  body?: unknown,
): Promise<T> =>
  await page.evaluate(
    async ({ method, url, body }) => {
      const init: RequestInit =
        body === undefined
          ? { method, credentials: "include" }
          : {
              method,
              credentials: "include",
              headers: { "content-type": "application/json" },
              body: JSON.stringify(body),
            };
      const res = await fetch(url, init);
      if (!res.ok)
        throw new Error(`${method} ${url}: ${res.status} ${await res.text()}`);
      return (await res.json()) as T;
    },
    { method, url, body },
  );

test.describe("the stack console", () => {
  test("creates a stack, an environment, and walks its tabs", async ({
    page,
  }) => {
    test.setTimeout(180_000);
    const ts = Date.now();
    await registerAndVerify(page, `stk${ts}@example.com`, "GoodPassw0rd");
    const { slug, id: projectId } = await createProjectViaWizard(
      page,
      `Stack${ts}`.slice(0, 20),
      {
        capabilities: ["ship"],
      },
    );
    await setCapability(page, projectId, "ship", {
      options: { deploy: true, stacks: true },
    });

    await test.step("the Stacks page lists nothing, then a stack and its environment created from its dialog", async () => {
      await page.goto(`/${slug}/stacks`);
      await expect(page.getByTestId("project-stacks")).toBeVisible();
      await expect(page.getByText("No stack yet")).toBeVisible();
      await page.getByRole("button", { name: "New stack" }).first().click();
      const dialog = page.getByTestId("stack-create-dialog");
      // A combobox over the stacks there are, as an app's name is.
      await dialog
        .getByTestId("stack-create-name")
        .getByRole("combobox")
        .click();
      await page.locator("input[role=combobox]").fill("shop");
      await page.getByRole("option", { name: 'Create "shop"' }).click();
      await expect(
        dialog.getByTestId("stack-create-env").locator("input"),
      ).toHaveValue("production");
      await dialog.getByTestId("stack-create-submit").click();
      await expect(dialog).toHaveCount(0);
      // Creating it opens it.
      await expect(page).toHaveURL(/\/stacks\/shop\/production\/services$/);
    });

    await test.step("a revision, from the row's menu, then the row opens the stack", async () => {
      await page.goto(`/${slug}/stacks`);
      const row = page.locator("tbody tr", {
        has: page.getByTestId("stack-row-shop-production"),
      });
      await row.getByRole("button", { name: "Open row actions" }).click();
      await page.getByRole("menuitem", { name: "Upload compose" }).click();
      const revision = page.getByTestId("stack-revision-dialog");
      await revision
        .getByTestId("stack-revision-file")
        .locator('input[type="file"]')
        .setInputFiles({
          name: "compose.yml",
          mimeType: "application/octet-stream",
          buffer: Buffer.from(compose("7-alpine")),
        });
      await revision.getByTestId("stack-revision-upload").click();
      await expect(revision).toHaveCount(0);
      // Anywhere on the row, away from its name.
      await row.getByText("never deployed").click();
      await expect(page).toHaveURL(/\/stacks\/shop\/production\/services$/);
    });

    await test.step("the environment page names it, and says why it cannot deploy yet", async () => {
      await expect(page.getByTestId("stack-environment-page")).toBeVisible();
      // The bare URL lands on the Services tab, a route of its own (#Q4808).
      await expect(page).toHaveURL(/\/stacks\/shop\/production\/services$/);
      await expect(
        page.getByTestId("stack-environment-page").locator("h1"),
      ).toHaveText("shop-production");
      // Never deployed: the services are the newest revision's.
      await expect(page.getByTestId("stack-service-cache")).toBeVisible();
      await expect(page.getByTestId("stack-deploy")).toBeDisabled();
      await expect(page.getByTestId("stack-deploy-blocked")).toContainText(
        "No machine",
      );
    });

    await test.step("variables: the missing one is named, then set, and never shown", async () => {
      await page
        .getByTestId("stack-tabs")
        .getByRole("link", { name: "Variables", exact: true })
        .click();
      const missing = page.getByTestId("stack-variable-missing");
      await expect(missing).toHaveText("DB_PASSWORD");
      // A tab is a URL: a reload stays on it.
      await expect(page).toHaveURL(/\/stacks\/shop\/production\/variables$/);
      await page.reload();
      await missing.click();
      await expect(page).toHaveURL(/\/variables\?variable=DB_PASSWORD$/);
      const panel = page.getByTestId("stack-variable-panel");
      await expect(panel).toContainText("Required");
      await panel
        .getByTestId("stack-variable-value")
        .locator("textarea")
        .fill("a-database-password-nobody-sees");
      await panel.getByTestId("stack-variable-save").click();
      await expect(page.getByTestId("stack-variable-row")).toHaveText(
        "DB_PASSWORD",
      );
      await expect(missing).toHaveCount(0);
      await expect(
        page.getByText("a-database-password-nobody-sees"),
      ).toHaveCount(0);
    });

    await test.step("a .env import keeps the case of its names, and says what it replaces", async () => {
      await page.getByTestId("stack-variables-import").click();
      const dialog = page.getByRole("dialog", { name: "Import a .env" });
      await dialog
        .locator('[data-testid="stack-variables-import-text"]')
        .fill("DB_PASSWORD=another\nsmtp_url=smtp://mail.example.test\n");
      const preview = dialog.getByTestId("stack-variables-import-preview");
      await expect(preview).toContainText("ReplacedDB_PASSWORD");
      await expect(preview).toContainText("Newsmtp_url");
      await dialog.getByTestId("stack-variables-import-submit").click();
      await expect(dialog).toHaveCount(0);
      await expect(page.getByTestId("stack-variable-row")).toHaveText([
        "DB_PASSWORD",
        "smtp_url",
      ]);
    });

    await test.step("a service's panel: a domain added, then removed, and its variable leads to its tab", async () => {
      await page
        .getByTestId("stack-tabs")
        // Its count of services is part of its name.
        .getByRole("link", { name: /^Services/ })
        .click();
      await page.getByTestId("stack-service-cache").click();
      const panel = page.getByTestId("stack-service-panel");
      await expect(panel).toBeVisible();
      await expect(page).toHaveURL(/\/services\?service=cache$/);
      // The panel is in the address: a reload reopens it.
      await page.reload();
      await expect(panel).toContainText("Not deployed");
      await panel
        .getByTestId("stack-route-domain")
        .locator("input")
        .fill("shop.example.test");
      await panel.getByTestId("stack-route-save").click();
      await expect(panel.getByTestId("stack-route-row")).toContainText(
        "shop.example.test",
      );
      await panel
        .getByTestId("stack-route-row")
        .getByRole("button", { name: "Remove shop.example.test" })
        .click();
      await expect(panel.getByTestId("stack-route-row")).toHaveCount(0);

      await page.getByTestId("stack-service-db").click();
      await panel.getByRole("link", { name: "DB_PASSWORD" }).click();
      await expect(page).toHaveURL(/\/variables\?variable=DB_PASSWORD$/);
    });

    await test.step("the addresses of the tabs Services took in open it", async () => {
      for (const tab of ["routes", "volumes", "backups"]) {
        await page.goto(`/${slug}/stacks/shop/production/${tab}`);
        await expect(page).toHaveURL(/\/stacks\/shop\/production\/services$/);
      }
      await expect(page.getByTestId("stack-service-cache")).toBeVisible();
    });

    await test.step("deploys: a revision never deployed, compared line by line with the one before", async () => {
      const { items } = await api<{ items: Array<{ id: string }> }>(
        page,
        "GET",
        `/api/projects/${projectId}/stacks`,
      );
      await page.evaluate(
        async ({ url, text }) => {
          const form = new FormData();
          form.append("file", new Blob([text]), "compose.yml");
          const res = await fetch(url, {
            method: "POST",
            credentials: "include",
            body: form,
          });
          if (!res.ok) throw new Error(await res.text());
        },
        {
          url: `/api/projects/${projectId}/stacks/${items[0].id}/revisions`,
          text: compose("8-alpine"),
        },
      );
      // The Revisions tab's address opens Deploys, which took it in.
      await page.goto(`/${slug}/stacks/shop/production/revisions`);
      await expect(page).toHaveURL(/\/stacks\/shop\/production\/deploys$/);
      await expect(page.getByTestId("stack-revision-row")).toHaveCount(2);
      await page.getByText("Revision 2", { exact: true }).click();
      await expect(page).toHaveURL(/\/deploys\?revision=2$/);
      const panel = page.getByTestId("stack-deploy-panel");
      const diff = panel.getByTestId("stack-revision-diff");
      await expect(diff).toContainText("redis:7-alpine");
      await expect(diff).toContainText("redis:8-alpine");
      // No machine: there is nowhere to send it.
      await expect(panel.getByTestId("stack-panel-deploy")).toBeDisabled();
    });

    await test.step("settings: the base domain is saved, and Delete asks, then goes back to the list", async () => {
      await page
        .getByTestId("stack-tabs")
        .getByRole("link", { name: "Settings", exact: true })
        .click();
      const save = page.getByTestId("stack-settings-domain-save");
      await expect(save).toBeDisabled();
      await page
        .getByTestId("stack-settings-domain")
        .locator("input")
        .fill("shop.example.test");
      await save.click();
      await expect(save).toBeDisabled();
      // Disabled while it saves too: a reload then cancels the request.
      await expect(save).not.toHaveAttribute("aria-busy");
      await page.reload();
      await expect(
        page.getByTestId("stack-settings-domain").locator("input"),
      ).toHaveValue("shop.example.test");

      await page.getByTestId("stack-environment-delete").click();
      const dialog = page.getByRole("alertdialog");
      await expect(dialog).toContainText("Delete shop-production?");
      // Its last environment: the stack goes with it.
      await expect(dialog).toContainText("revisions go too");
      await dialog.getByRole("button", { name: "Delete" }).click();
      await expect(page).toHaveURL(/\/stacks$/);
      await expect(page.getByText("shop-production")).toHaveCount(0);
    });
  });
});
