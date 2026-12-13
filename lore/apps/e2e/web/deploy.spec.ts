import type { Page } from "@playwright/test";

import { expect, test } from "./_fixtures.ts";
import { createProjectViaWizard, registerAndVerify } from "./_helpers.ts";

/**
 * The deploy surface, from the switch that turns it on to the tabs it puts on
 * a copy.
 *
 * ## What this file is actually guarding
 *
 * Epic #36 defined `ship.deploy`, backfilled it `false` everywhere and
 * rendered it **disabled with a Soon badge**. Epic #1 built what it gates and
 * removed the badge. A switch that is present but inert looks exactly like a
 * switch that works until somebody clicks it, so the first step here asserts
 * the click has an effect rather than asserting the badge is absent.
 *
 * ## Two gates, one above the other
 *
 * The project's `ship.deploy` option decides whether this project has the
 * surface at all; the copy's own deploy target decides whether THIS copy has
 * anywhere to send anything. Both tabs need both, and each half is asserted on
 * its own so a pass cannot come from the other one.
 *
 * ⚠️ Neither is the security boundary: `$ownsProject`'s `capability` option
 * refuses server-side, and a hidden tab refuses nothing.
 */

/**
 * Two API calls the UI has its own screens for, driven directly because this
 * file is about the tabs and not about those screens - the same reasoning as
 * `createInstance` in `apps.spec.ts`.
 *
 * ⚠️ `page.evaluate`, so the session cookie travels. Playwright's `request`
 * fixture has its own empty jar and would arrive unauthenticated.
 */
const createInstance = async (
  page: Page,
  projectId: number,
  app: string,
  env: string,
): Promise<void> => {
  const ok = await page.evaluate(
    async ({ projectId, app, env }) => {
      const r = await fetch(`/api/projects/${projectId}/apps`, {
        method: "POST",
        credentials: "include",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ app, env }),
      });
      return r.ok;
    },
    { projectId, app, env },
  );
  expect(ok).toBe(true);
};

/**
 * Create a machine in this project, then point the copy at it.
 *
 * A machine because it takes nothing but a slug: an account needs a
 * provider and a credential, and what is under test is the tab appearing,
 * which only reads that the copy has a target.
 */
const giveAMachine = async (
  page: Page,
  projectId: number,
  app: string,
  env: string,
  slug: string,
): Promise<void> => {
  const ok = await page.evaluate(
    async ({ projectId, app, env, slug }) => {
      const created = await fetch(`/api/projects/${projectId}/machines`, {
        method: "POST",
        credentials: "include",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ slug }),
      });
      if (!created.ok) return false;
      const { machine } = (await created.json()) as {
        machine: { id: string };
      };

      const linked = await fetch(
        `/api/projects/${projectId}/apps/${app}/${env}`,
        {
          method: "PATCH",
          credentials: "include",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ machineId: machine.id }),
        },
      );
      return linked.ok;
    },
    { projectId, app, env, slug },
  );
  expect(ok).toBe(true);
};

test.describe("deploying through Lore", () => {
  test("the deploy switch works, and the tabs it gates need a deploy target too", async ({
    page,
  }) => {
    test.setTimeout(180_000);

    const ts = Date.now();
    await registerAndVerify(page, `dep${ts}@example.com`, "GoodPassw0rd");
    const { slug, id: projectId } = await createProjectViaWizard(
      page,
      `Ship${ts}`.slice(0, 20),
      { capabilities: ["ship"] },
    );

    const appName = "acme";
    const envName = "production";

    await test.step("the deploy option is a real switch, not a Soon badge", async () => {
      // The Ship switches are in General > Capabilities only (#Q3702).
      await page.goto(`/${slug}/settings/capabilities`);
      await page.waitForLoadState("networkidle");

      const deploy = page.getByRole("switch", { name: /^deploy apps$/i });
      await expect(deploy).toBeVisible();
      // ⚠️ Asserted through its EFFECT. `toBeEnabled()` would pass for a
      // switch whose click is swallowed; a response coming back is what says
      // the option is real.
      await expect(deploy).toHaveAttribute("aria-checked", "false");

      const saved = page.waitForResponse((res) =>
        res.url().includes("/capabilities/ship"),
      );
      await deploy.click();
      expect((await saved).ok()).toBe(true);
      await expect(deploy).toHaveAttribute("aria-checked", "true");
    });

    await test.step("a copy with no deploy target has neither tab", async () => {
      // The lower gate. The project can deploy; this copy has nowhere to send
      // anything, so there is no history to show and nothing to configure.
      await createInstance(page, projectId, appName, envName);
      await page.goto(`/${slug}/apps/${appName}/${envName}`);
      await page.waitForLoadState("networkidle");

      // ⚠️ Scoped to the tab bar and matched exactly, the way `apps.spec.ts`
      // does it: the tabs are links, not ARIA tabs, and "Deploy" appears in
      // page copy elsewhere.
      const tabs = page.getByTestId("app-tabs");
      await expect(
        tabs.getByRole("link", { name: "Overview", exact: true }),
      ).toBeVisible();
      await expect(
        tabs.getByRole("link", { name: "Deploy", exact: true }),
      ).toHaveCount(0);
      await expect(
        tabs.getByRole("link", { name: "Environment", exact: true }),
      ).toHaveCount(0);
    });

    await test.step("both tabs arrive once the copy has one", async () => {
      await giveAMachine(page, projectId, appName, envName, `ovh-${ts}`);
      await page.goto(`/${slug}/apps/${appName}/${envName}`);
      await page.waitForLoadState("networkidle");

      const tabs = page.getByTestId("app-tabs");
      await expect(
        tabs.getByRole("link", { name: "Deploy", exact: true }),
      ).toBeVisible({ timeout: 15_000 });
      await expect(
        tabs.getByRole("link", { name: "Environment", exact: true }),
      ).toBeVisible();
      // ⚠️ Settings stays last in every combination, which is what keeps the
      // bar stable as a copy gains capabilities.
      const labels = await tabs.getByRole("link").allInnerTexts();
      expect(labels.at(-1)?.toLowerCase()).toContain("settings");
    });

    await test.step("the Deploy tab says what is missing before it says nothing", async () => {
      await page.goto(`/${slug}/apps/${appName}/${envName}/deploy`);
      await page.waitForLoadState("networkidle");

      // Nothing has been pushed for this app, so the build list is empty and
      // the run list is empty - and neither reads as an error.
      await expect(page.getByTestId("app-deploy-runs")).toBeVisible({
        timeout: 15_000,
      });
      await expect(
        page.getByText(/nothing has been deployed here/i),
      ).toBeVisible();
    });

    await test.step("the Environment tab holds no value and says so", async () => {
      await page.goto(`/${slug}/apps/${appName}/${envName}/environment`);
      await page.waitForLoadState("networkidle");

      await expect(page.getByTestId("app-environment")).toBeVisible({
        timeout: 15_000,
      });
      await expect(page.getByText(/nothing set yet/i)).toBeVisible();

      // ⚠️ The property the whole screen exists for: a secret goes one way.
      // Set one, and the table names it without ever saying what it is.
      //
      // The name is a combobox that autocompletes from the app's declared
      // keys (#Q2467) and still takes any other through its create-new row.
      // The popup is a portal, and both the trigger and its search field carry
      // `role="combobox"`, so the search is reached as an input. The form is
      // a dialog, opened from the table's "Add variable" button.
      await page.getByTestId("app-environment-add").click();
      await page
        .getByTestId("app-environment-key")
        .getByRole("combobox")
        .click();
      const search = page.locator('input[role="combobox"]');
      await expect(search).toBeVisible({ timeout: 15_000 });
      await search.fill("STRIPE_SECRET_KEY");
      await page
        .getByRole("option")
        .filter({ hasText: "STRIPE_SECRET_KEY" })
        .first()
        .click();
      await page
        .locator("#app-environment-add-value")
        .fill("sk_live_abcdefghijkl");
      await page.getByTestId("app-environment-save").click();

      const table = page.getByTestId("app-environment");
      await expect(table.getByText("STRIPE_SECRET_KEY")).toBeVisible({
        timeout: 15_000,
      });
      await expect(page.getByText(/sk_live_abcdefghijkl/)).toHaveCount(0);
      await expect(table.getByText(/starts with sk_l/i)).toBeVisible();
    });

    await test.step("a name the server refuses shows under the name, not in a toast", async () => {
      // #Q3204: the dialog is built from `setAppSecret` (`useActionForm`), and
      // the server answers a reserved name with a 400 naming `/key`, which
      // lands on that field. The dialog stays open, so the name can be fixed.
      await page.getByTestId("app-environment-add").click();
      await page
        .getByTestId("app-environment-key")
        .getByRole("combobox")
        .click();
      const search = page.locator('input[role="combobox"]');
      await expect(search).toBeVisible({ timeout: 15_000 });
      // R2_BUCKET_NAME: DATABASE_URL takes a Postgres URL since #Q3509.
      await search.fill("R2_BUCKET_NAME");
      await page
        .getByRole("option")
        .filter({ hasText: "R2_BUCKET_NAME" })
        .first()
        .click();
      await page.locator("#app-environment-add-value").fill("a-bucket");
      await page.getByTestId("app-environment-save").click();

      const key = page.getByTestId("app-environment-key");
      await expect(key.getByText(/set by the deploy, not here/)).toBeVisible({
        timeout: 15_000,
      });
      await expect(key.locator("[data-invalid]").first()).toBeVisible();
      await expect(page.getByTestId("app-environment-save")).toBeVisible();
      // Shown in place, so not toasted on top.
      await expect(page.getByText(/set by the deploy, not here/)).toHaveCount(
        1,
      );

      await page.keyboard.press("Escape");
      await expect(page.getByTestId("app-environment-save")).toHaveCount(0);
    });

    await test.step("a .env import previews, then sets every line at once", async () => {
      // #Q2468: the preview marks each key before anything is sent, and the
      // import applies the sendable ones in one request.
      await page.getByTestId("app-environment-import").click();
      const dialog = page.getByRole("dialog");
      await dialog
        .locator('[data-testid="app-environment-import-text"]')
        .fill(
          [
            "# pasted from a laptop",
            "STRIPE_SECRET_KEY=sk_live_replacedvalue1",
            "export MAILER_DSN='smtp://user:pass@host'",
            "R2_BUCKET_NAME=nope",
          ].join("\n"),
        );

      const preview = dialog.getByTestId("app-environment-import-preview");
      await expect(preview.getByText("Replaced")).toBeVisible();
      await expect(preview.getByText("New")).toBeVisible();
      await expect(preview.getByText("Refused")).toBeVisible();

      await dialog.getByTestId("app-environment-import-submit").click();
      await expect(dialog).toBeHidden({ timeout: 15_000 });
      await page.evaluate(() => {
        document.body.style.pointerEvents = "";
      });

      const table = page.getByTestId("app-environment");
      await expect(table.getByText("MAILER_DSN")).toBeVisible({
        timeout: 15_000,
      });
      await expect(
        table.getByText("R2_BUCKET_NAME", { exact: true }),
      ).toHaveCount(0);
    });

    await test.step("the Settings tab's Sigil features write SIGIL_CONFIG, and only what differs (#Q3103)", async () => {
      // No sigil yet: the copy collects nothing, so Settings has no section
      // to configure it.
      const settingsUrl = `/${slug}/apps/${appName}/${envName}/settings`;
      await page.goto(settingsUrl);
      await page.waitForLoadState("networkidle");
      await expect(page.getByTestId("app-sigil-features")).toHaveCount(0);

      // The same endpoint the Settings tab's mint button calls: a sigil, with
      // its key sealed straight into this copy's environment.
      const minted = await page.evaluate(
        async ({ projectId, app, env }) => {
          const res = await fetch(
            `/api/projects/${projectId}/apps/${app}/${env}/sigil`,
            { method: "POST", credentials: "include" },
          );
          return res.ok;
        },
        { projectId, app: appName, env: envName },
      );
      expect(minted).toBe(true);

      await page.goto(settingsUrl);
      await page.waitForLoadState("networkidle");

      const card = page.getByTestId("app-sigil-features");
      await expect(card).toBeVisible({ timeout: 15_000 });
      const vitals = card.getByRole("switch", { name: /web vitals/i });
      await expect(vitals).toHaveAttribute("aria-checked", "true");
      await vitals.click();
      await card.getByRole("button", { name: "Save", exact: true }).click();

      // Never deployed, so there is no tag to redeploy: it says when it
      // applies instead of offering a deploy.
      await expect(page.getByText(/applies on the next deploy/i)).toBeVisible({
        timeout: 15_000,
      });

      // Read back after a reload, from the stored variable.
      await page.reload();
      await page.waitForLoadState("networkidle");
      await expect(
        card.getByRole("switch", { name: /web vitals/i }),
      ).toHaveAttribute("aria-checked", "false", { timeout: 15_000 });

      // The same row the Environment tab lists, holding only what differs.
      await page.goto(`/${slug}/apps/${appName}/${envName}/environment`);
      await page.waitForLoadState("networkidle");
      const table = page.getByTestId("app-environment");
      await expect(table.getByText('{"vitals":false}')).toBeVisible({
        timeout: 15_000,
      });

      // Every switch back at its default removes the variable altogether.
      await page.goto(settingsUrl);
      await page.waitForLoadState("networkidle");
      await card.getByRole("switch", { name: /web vitals/i }).click();
      await card.getByRole("button", { name: "Save", exact: true }).click();
      await expect(page.getByText(/applies on the next deploy/i)).toBeVisible({
        timeout: 15_000,
      });
      await page.goto(`/${slug}/apps/${appName}/${envName}/environment`);
      await page.waitForLoadState("networkidle");
      await expect(table.getByText("SIGIL_KEY", { exact: true })).toBeVisible({
        timeout: 15_000,
      });
      await expect(
        table.getByText("SIGIL_CONFIG", { exact: true }),
      ).toHaveCount(0);
    });

    await test.step("turning the option back off takes both tabs away", async () => {
      // ⚠️ Disabling HIDES and never deletes: the variable set above survives,
      // which is what makes turning it back on safe.
      // The Ship switches are in General > Capabilities only (#Q3702).
      await page.goto(`/${slug}/settings/capabilities`);
      await page.waitForLoadState("networkidle");

      const off = page.waitForResponse((res) =>
        res.url().includes("/capabilities/ship"),
      );
      await page.getByRole("switch", { name: /^deploy apps$/i }).click();
      expect((await off).ok()).toBe(true);

      await page.goto(`/${slug}/apps/${appName}/${envName}`);
      await page.waitForLoadState("networkidle");
      const tabs = page.getByTestId("app-tabs");
      await expect(
        tabs.getByRole("link", { name: "Overview", exact: true }),
      ).toBeVisible();
      await expect(
        tabs.getByRole("link", { name: "Deploy", exact: true }),
      ).toHaveCount(0);
    });
  });
});
