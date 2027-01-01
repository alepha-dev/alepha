import type { Page } from "@playwright/test";

import { expect, test } from "./_fixtures.ts";
import {
  callApi,
  confirmDialog,
  createMachineInProject,
  createProjectViaWizard,
  newUserContext,
  pickSelectOption,
  playMachine,
  registerAndVerify,
  releasePointerEvents,
  signInAsAdmin,
} from "./_helpers.ts";

/**
 * Machines, end to end, from the project that is their home (#Q4951,
 * #Q5091): enrol one in Settings > Machines and read the one command
 * to run on it, with its one-time token; open its console under the project,
 * rename it and delete it; keep the project while it holds one; and the admin
 * backstop, every machine on the instance and no credential.
 *
 * What a machine reported is drawn from a machine played over the real link,
 * which then leaves, so what it left is read on an offline one. A job run on
 * it is `machines-ship-off.spec.ts`.
 */
/**
 * A project's machine that connected once, reported itself, two apps and its
 * gauges, and left. Lands nowhere: the caller opens the console.
 */
const reportedMachine = async (
  page: Page,
  baseURL: string,
  email: string,
): Promise<string> => {
  await registerAndVerify(page, email, "GoodPassw0rd");
  // Unique per call: two tests call this, and on one worker's Lore a project
  // title is taken once (#Q5294).
  const project = await createProjectViaWizard(
    page,
    `Mr${Date.now()}${Math.floor(Math.random() * 1000)}`.slice(0, 20),
  );
  const { token } = await createMachineInProject(
    page,
    baseURL,
    project.id,
    "ovh-console",
  );
  const machine = await playMachine(baseURL, token, {
    // The shape Bay sends: the host's own facts at the top level, each
    // module under its name.
    inventory: {
      hostname: "acme-box",
      os: "Debian GNU/Linux 13",
      cpus: 4,
      apps: {
        list: [
          {
            key: "myapp/production",
            name: "myapp",
            env: "production",
            state: "running",
            release: "r-2026-09-06-1",
            runtime: "node",
            domains: ["myapp.example.app", "www.myapp.example.app"],
          },
          {
            key: "site/production",
            name: "site",
            env: "production",
            state: "serving",
            release: "r-2026-08-01-3",
            runtime: "static",
            domains: [],
          },
        ],
      },
    },
    gauges: {
      "cpu.percent": 12,
      "memory.percent": 40,
      "disk.percent": 55,
      "load.1": 1.52,
    },
  });
  // Both frames stored before the link drops.
  await expect
    .poll(
      async () => {
        const { body } = await callApi(page, "getMachine", "GET", {
          projectId: project.id,
          machine: "ovh-console",
        });
        return Boolean(body.inventory?.apps && body.stats.length > 0);
      },
      { timeout: 20_000 },
    )
    .toBe(true);
  await machine.close();
  return `/${project.slug}/machines/ovh-console`;
};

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

  test("the owner opens a machine's console under its project, renames it, and deletes it", async ({
    page,
    baseURL,
  }) => {
    test.setTimeout(120_000);
    await registerAndVerify(
      page,
      `machines-console-${crypto.randomUUID()}@example.com`,
      "GoodPassw0rd",
    );
    const project = await createProjectViaWizard(page, "Machine console");

    await page.goto(`/${project.slug}/settings/machines`);
    await expect(
      page.getByText("This project has no machine yet."),
    ).toBeVisible({ timeout: 15_000 });
    // Enrolled, and never connected.
    await createMachineInProject(page, baseURL!, project.id, "ovh-1");
    await page.reload();
    await page.waitForLoadState("networkidle");

    const row = page.locator("tbody tr").filter({ hasText: "ovh-1" });
    await expect(row.getByTestId("machine-state")).toHaveText("Offline");
    // The enrolment token is spent, and no credential is on the page.
    await expect(page.getByText(/mch_(enr|live)_/)).toHaveCount(0);

    // A row opens its console, a page of the project.
    await row.getByRole("link", { name: "ovh-1", exact: true }).click();
    await page.waitForURL(`**/${project.slug}/machines/ovh-1`, {
      timeout: 15_000,
    });
    await expect(
      page.getByRole("heading", { name: "ovh-1", exact: true }),
    ).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText("Offline", { exact: true })).toBeVisible();
    const tabs = page.getByTestId("machine-tabs");
    for (const tab of ["Overview", "Apps", "Metrics", "Commands", "Settings"]) {
      await expect(
        tabs.getByRole("link", { name: tab, exact: true }),
      ).toBeVisible();
    }
    // A machine with no runners hides the Runners tab (#Q5672).
    await expect(
      tabs.getByRole("link", { name: "Runners", exact: true }),
    ).toHaveCount(0);
    await tabs.getByRole("link", { name: "Apps", exact: true }).click();
    await expect(page.getByText("No app on this machine")).toBeVisible({
      timeout: 15_000,
    });

    // The ingress is a card of Settings (#Q5213): its old tab is gone, and
    // its URL lands there.
    await expect(
      tabs.getByRole("link", { name: "Ingress", exact: true }),
    ).toHaveCount(0);
    await page.goto(`/${project.slug}/machines/ovh-1/ingress`);
    await page.waitForURL(`**/${project.slug}/machines/ovh-1/settings`, {
      timeout: 15_000,
    });

    // A machine with no ingress offers to set a Cloudflare tunnel, its mode
    // a select.
    await expect(page.getByTestId("machine-ingress-save")).toBeVisible({
      timeout: 15_000,
    });
    await expect(page.getByText("Tunnel token", { exact: true })).toHaveCount(
      0,
    );
    await pickSelectOption(page, "machine-ingress-mode", "Cloudflare tunnel");
    await expect(page.getByText("Tunnel token", { exact: true })).toBeVisible();
    await expect(
      page.getByText("Cloudflare account", { exact: true }),
    ).toBeVisible();

    // Renaming moves the console to the machine's new address.
    const slugInput = page.getByRole("textbox", { name: "Address" });
    await slugInput.fill("ovh-9");
    await page.getByTestId("machine-rename-save").click();
    await page.waitForURL(`**/${project.slug}/machines/ovh-9/settings`, {
      timeout: 15_000,
    });
    // Read back from a fresh load: the stored row, not this page's copy.
    await page.reload();
    await page.waitForLoadState("networkidle");
    await expect(slugInput).toHaveValue("ovh-9", { timeout: 15_000 });

    // Deleting it from the list, which says what deleting does not do.
    await page
      .getByRole("navigation", { name: "breadcrumb" })
      .getByRole("link", { name: "Machines", exact: true })
      .click();
    await page.waitForURL(`**/${project.slug}/settings/machines`, {
      timeout: 15_000,
    });
    const renamed = page.locator("tbody tr").filter({ hasText: "ovh-9" });
    await renamed.getByRole("button", { name: /row actions/i }).click();
    await page.getByRole("menuitem", { name: "Delete" }).click();
    const dialog = page.locator('[role="alertdialog"], [role="dialog"]').last();
    await expect(dialog).toContainText("Nothing running on the machine stops");
    await confirmDialog(page, "Delete");
    await expect(
      page.getByText("This project has no machine yet."),
    ).toBeVisible({ timeout: 15_000 });
  });

  test("the console draws the gauges and apps a machine last reported", async ({
    page,
    baseURL,
  }) => {
    test.setTimeout(120_000);
    const consolePath = await reportedMachine(
      page,
      baseURL!,
      `machines-report-${crypto.randomUUID()}@example.com`,
    );

    await page.goto(consolePath);
    await expect(page.getByTestId("machine-overview")).toBeVisible({
      timeout: 15_000,
    });
    await expect(page.getByText("Offline", { exact: true })).toBeVisible();
    // The load to one decimal.
    for (const gauge of ["12%", "40%", "55%", "1.5"]) {
      await expect(page.getByText(gauge, { exact: true })).toBeVisible();
    }

    await page
      .getByTestId("machine-tabs")
      .getByRole("link", { name: "Apps", exact: true })
      .click();
    const app = page.locator("tbody tr").filter({ hasText: "myapp" });
    await expect(app).toBeVisible({ timeout: 15_000 });
    await expect(app).toContainText("production");
    await expect(app).toContainText("running");
    await expect(app).toContainText("r-2026-09-06");
    await expect(app).toContainText("myapp.example.app, www.myapp.example.app");
    const site = page.locator("tbody tr").filter({ hasText: "r-2026-08-01" });
    await expect(site).toContainText("serving");
  });

  test("the console's Overview says what the machine is", async ({
    page,
    baseURL,
  }) => {
    test.setTimeout(120_000);
    const consolePath = await reportedMachine(
      page,
      baseURL!,
      `machines-facts-${crypto.randomUUID()}@example.com`,
    );

    await page.goto(consolePath);
    const overview = page.getByTestId("machine-overview");
    await expect(overview).toBeVisible({ timeout: 15_000 });
    await expect(overview).toContainText("acme-box");
    await expect(overview).toContainText("Debian GNU/Linux 13");
  });

  test("a project that is home to a machine says why it cannot be deleted", async ({
    page,
    baseURL,
  }) => {
    test.setTimeout(120_000);
    await registerAndVerify(
      page,
      `machines-home-${crypto.randomUUID()}@example.com`,
      "GoodPassw0rd",
    );
    const project = await createProjectViaWizard(page, "Machine home");
    await createMachineInProject(page, baseURL!, project.id, "ovh-home");

    // The server refuses, naming the machine.
    const refused = await callApi(page, "deleteProjectById", "POST", {
      id: project.id,
    });
    expect(refused.status).toBe(409);
    expect(JSON.stringify(refused.body)).toContain("ovh-home");

    // Delete stays clickable and refuses in a dialog naming the machine
    // (#Q3410).
    await page.goto(`/${project.slug}/settings`);
    await page.waitForLoadState("networkidle");
    const deleteButton = page.getByRole("button", {
      name: "Delete this project",
      exact: true,
    });
    await expect(deleteButton).toBeEnabled({ timeout: 15_000 });
    await deleteButton.click();
    const blocked = page.getByRole("alertdialog");
    await expect(blocked).toContainText("This project cannot be deleted yet");
    await expect(blocked).toContainText("ovh-home");
    await blocked.getByRole("button", { name: "OK", exact: true }).click();
    await releasePointerEvents(page);
  });

  test("the admin list shows every machine on the instance, and no credential", async ({
    page,
    browser,
    baseURL,
  }) => {
    test.setTimeout(120_000);
    // Unique on the instance: this list holds every test's machines.
    const slug = `hetzner-${crypto.randomUUID().slice(0, 8)}`;

    // The owner enrols in their own context; the admin looks from another.
    const owner = await newUserContext(browser, baseURL ?? "", "machine-owner");
    const project = await createProjectViaWizard(
      owner.page,
      `Adm${Date.now()}`.slice(0, 20),
    );
    await createMachineInProject(owner.page, baseURL!, project.id, slug);
    await owner.ctx.close();

    await signInAsAdmin(page);
    await page.goto("/admin/machines");
    await page.waitForLoadState("networkidle");

    const row = page.locator("tbody tr", {
      has: page.getByText(slug, { exact: true }),
    });
    await expect(row).toBeVisible({ timeout: 15_000 });
    await expect(row.getByText("Offline", { exact: true })).toBeVisible();
    // The masking rule has no exception for the admin role: nothing shaped
    // like a secret is on this page.
    await expect(page.getByText(/mch_(enr|live)_/)).toHaveCount(0);
  });
});
