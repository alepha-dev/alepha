import type { Page } from "@playwright/test";

import { expect, test } from "./_fixtures.ts";
import {
  callApi,
  createMachineInProject,
  createProjectViaWizard,
  newUserContext,
  openAccount,
  playMachine,
  registerAndVerify,
  releasePointerEvents,
  signInAsAdmin,
} from "./_helpers.ts";

/**
 * Machines belong to a project, managed by rank (#Q4951, #Q5091).
 *
 * In the browser, on built artefacts: a plain Member of the home project
 * reads the console and is offered nothing to change, a member on the Admin
 * preset (which carries the `machine:*` permissions) mints a new enrolment
 * token, and a machine a member added outlives that member, is lent by the
 * owner, keeps its home project from being deleted and is listed for the
 * instance admin.
 */

const inviteWithRank = async (
  page: Page,
  slug: string,
  email: string,
  rankName: RegExp,
): Promise<void> => {
  await page.goto(`/${slug}/settings/members`);
  await page.waitForLoadState("networkidle");
  await page.getByRole("button", { name: /^invite$/i }).click();
  await expect(
    page.getByRole("heading", { name: /invite a user/i }),
  ).toBeVisible();
  await page.getByPlaceholder("user@example.com").fill(email);
  await page.getByTestId("invite-rank").click();
  await page.getByRole("option", { name: rankName }).click();
  await expect(page.getByRole("option", { name: rankName })).toBeHidden();
  const created = page.waitForResponse(
    (r) => r.request().method() === "POST" && r.url().endsWith("/invitations"),
    { timeout: 15_000 },
  );
  await page.getByRole("button", { name: /send invitation/i }).click();
  expect((await created).ok()).toBe(true);
};

const accept = async (page: Page, projectTitle: string): Promise<void> => {
  await openAccount(page, "invitations");
  await page.waitForLoadState("domcontentloaded");
  await expect(page.getByText(projectTitle).first()).toBeVisible({
    timeout: 10_000,
  });
  const accepted = page.waitForResponse(
    (r) =>
      r.request().method() === "POST" &&
      /\/api\/invitations\/[^/]+\/accept$/.test(r.url()),
    { timeout: 15_000 },
  );
  await page.getByRole("button", { name: /^accept$/i }).click();
  expect((await accepted).ok()).toBe(true);
};

/** The machine's row in its project's Settings > Machines. */
const openMachineRow = async (
  page: Page,
  projectSlug: string,
  machineSlug: string,
) => {
  await page.goto(`/${projectSlug}/settings/machines`);
  await page.waitForLoadState("networkidle");
  const row = page.locator("tbody tr").filter({ hasText: machineSlug });
  await expect(row).toBeVisible({ timeout: 15_000 });
  return row;
};

/** The console's Settings tab, under a project that holds the machine. */
const openSettings = async (
  page: Page,
  projectSlug: string,
  machineSlug: string,
): Promise<void> => {
  await page.goto(`/${projectSlug}/machines/${machineSlug}/settings`);
  await page.waitForLoadState("networkidle");
  await expect(page.getByRole("textbox", { name: "Address" })).toBeVisible({
    timeout: 15_000,
  });
};

/** Mint a new enrolment token from the machine's row, shown this once. */
const reenrol = async (
  page: Page,
  projectSlug: string,
  machineSlug: string,
): Promise<void> => {
  const row = await openMachineRow(page, projectSlug, machineSlug);
  await row.getByRole("button", { name: /row actions/i }).click();
  await page.getByRole("menuitem", { name: "New enrolment token" }).click();
  await page.getByRole("button", { name: "Mint a new token" }).click();
  const install = page.getByText(/LORE_TOKEN=mch_enr_/);
  await expect(install).toBeVisible({ timeout: 15_000 });
  await releasePointerEvents(page);
  await page.getByRole("button", { name: "I ran it" }).click();
  await expect(install).toBeHidden();
};

test.describe("Project machines", () => {
  test("a member looks, a manager on the Admin rank mints a new token", async ({
    page,
    browser,
    baseURL,
  }) => {
    test.setTimeout(240_000);
    const ts = Date.now();
    const title = `Pm1${ts}`.slice(0, 20);
    await registerAndVerify(page, `pm-owner-${ts}@example.com`, "GoodPassw0rd");
    const project = await createProjectViaWizard(page, title);
    await createMachineInProject(page, baseURL!, project.id, "ovh-team");

    const reader = await newUserContext(browser, baseURL!, "pm-reader");
    const manager = await newUserContext(browser, baseURL!, "pm-manager");
    try {
      await inviteWithRank(page, project.slug, reader.email, /^member$/i);
      await accept(reader.page, title);
      await inviteWithRank(page, project.slug, manager.email, /^admin$/i);
      await accept(manager.page, title);

      // ── A plain Member: the list and the console, read-only ─────────────
      const row = await openMachineRow(reader.page, project.slug, "ovh-team");
      await expect(
        reader.page.getByRole("button", { name: "Add a machine" }),
      ).toBeDisabled();
      await expect(
        row.getByRole("button", { name: /row actions/i }),
      ).toHaveCount(0);
      await openSettings(reader.page, project.slug, "ovh-team");
      await expect(
        reader.page.getByRole("textbox", { name: "Address" }),
      ).toBeDisabled();
      await expect(reader.page.getByTestId("machine-rename-save")).toHaveCount(
        0,
      );
      await expect(reader.page.getByTestId("machine-config-save")).toHaveCount(
        0,
      );
      await expect(reader.page.getByTestId("machine-lend")).toHaveCount(0);

      // ── A manager on the Admin rank: mints a new token ──────────────────
      await openSettings(manager.page, project.slug, "ovh-team");
      await expect(
        manager.page.getByRole("textbox", { name: "Address" }),
      ).toBeEnabled();
      await expect(
        manager.page.getByTestId("machine-rename-save"),
      ).toBeVisible();
      await reenrol(manager.page, project.slug, "ovh-team");
      // The token it held is retired, so the row waits for the new one.
      await expect(
        manager.page
          .locator("tbody tr")
          .filter({ hasText: "ovh-team" })
          .getByTestId("machine-state"),
      ).toHaveText("Waiting for enrolment", { timeout: 15_000 });
    } finally {
      await reader.ctx.close();
      await manager.ctx.close();
    }
  });

  /**
   * A machine a member added outlives that member, is managed by the
   * project's owner who created nothing, is lent, and keeps its home project
   * from being deleted.
   */
  test("a machine outlives its creator, managed by rank", async ({
    page,
    browser,
    baseURL,
  }) => {
    test.setTimeout(300_000);
    const ts = Date.now();
    const t1 = `Mw1${ts}`.slice(0, 20);
    const t2 = `Mw2${ts}`.slice(0, 20);
    const slug = `mw-vps-${crypto.randomUUID().slice(0, 8)}`;

    // 1. Owner, two projects; Builder on the Admin rank, Guest a plain
    //    Member, both of the first only.
    await registerAndVerify(page, `mw-${ts}@example.com`, "GoodPassw0rd");
    const first = await createProjectViaWizard(page, t1, {
      capabilities: ["ship"],
    });
    const second = await createProjectViaWizard(page, t2);
    const builder = await newUserContext(browser, baseURL!, "mw-builder");
    const guest = await newUserContext(browser, baseURL!, "mw-guest");
    const stranger = await newUserContext(browser, baseURL!, "mw-stranger");
    await inviteWithRank(page, first.slug, builder.email, /^admin$/i);
    await accept(builder.page, t1);
    await inviteWithRank(page, first.slug, guest.email, /^member$/i);
    await accept(guest.page, t1);

    // 2. Builder adds a machine in the first project; it connects.
    await builder.page.goto(`/${first.slug}`);
    const { id: machineId, token } = await createMachineInProject(
      builder.page,
      baseURL!,
      first.id,
      slug,
    );
    await (await playMachine(baseURL!, token)).close();

    // 3. Owner, who created nothing, mints it a new token.
    await reenrol(page, first.slug, slug);

    // 4. Guest reads it, and is refused a new token, naming the permission.
    const at = { projectId: first.id, machine: slug };
    expect((await callApi(guest.page, "getMachine", "GET", at)).status).toBe(
      200,
    );
    const refused = await callApi(guest.page, "reenrolMachine", "POST", at);
    expect(refused.status).toBe(403);
    expect(JSON.stringify(refused.body)).toMatch(/machine:update/);

    // 5. Somebody in neither project is refused.
    await stranger.page.goto("/");
    expect((await callApi(stranger.page, "getMachine", "GET", at)).status).toBe(
      403,
    );
    await stranger.ctx.close();

    // 6. Builder may not lend it to the second project, which they are not
    //    in; the owner can, from its Settings tab.
    expect(
      (
        await callApi(builder.page, "lendMachine", "POST", at, {
          projectId: second.id,
        })
      ).status,
    ).toBe(403);
    await openSettings(page, first.slug, slug);
    await page.getByRole("combobox", { name: "Lend to..." }).click();
    await page.getByRole("option", { name: t2, exact: true }).click();
    await releasePointerEvents(page);
    await page.getByTestId("machine-lend").click();
    // Shared with: one row per project it is lent to, with its Unlend
    // (#Q5299).
    await expect(
      page.locator("#sharing").getByTestId("machine-unlend"),
    ).toHaveCount(1, { timeout: 15_000 });
    await expect(page.locator("#sharing")).toContainText(t2);
    // The borrower sees it lent, and manages nothing of it.
    const borrowed = await openMachineRow(page, second.slug, slug);
    await expect(borrowed).toContainText(`Lent by ${first.slug}`);
    await openSettings(page, second.slug, slug);
    await expect(page.getByTestId("machine-lent-banner")).toContainText(
      first.slug,
    );

    // 7. Owner removes Builder from the project: the machine stays, lent.
    await page.goto(`/${first.slug}`);
    const members = await callApi(page, "getOrganizationMembers", "GET", {
      organizationId: first.organizationId,
    });
    const builderRow = (members.body as Array<{ userId: string }>).find((row) =>
      JSON.stringify(row).includes(builder.email),
    );
    expect(builderRow).toBeDefined();
    expect(
      (
        await callApi(page, "removeOrganizationMember", "DELETE", {
          organizationId: first.organizationId,
          userId: builderRow!.userId,
        })
      ).status,
    ).toBeLessThan(300);
    const stillThere = await callApi(page, "getMachine", "GET", at);
    expect(stillThere.status).toBe(200);
    expect(stillThere.body.projectIds).toEqual(
      expect.arrayContaining([first.id, second.id]),
    );

    // 8. Builder deletes their account: the machine and its loan survive.
    const deleted = await callApi(
      builder.page,
      "deleteMyAccount",
      "DELETE",
      {},
      { confirm: builder.email, currentPassword: "GoodPassw0rd" },
    );
    expect(deleted.status).toBeLessThan(300);
    await builder.ctx.close();
    const survived = await callApi(page, "getMachine", "GET", at);
    expect(survived.status).toBe(200);
    expect(survived.body.projectIds).toHaveLength(2);

    // 9. The first project cannot be deleted and keeps its slug. Turning
    //    Ship off is not refused (#E166): a machine is core's.
    const notDeleted = await callApi(page, "deleteProjectById", "POST", {
      id: first.id,
    });
    expect(notDeleted.status).toBe(409);
    expect(JSON.stringify(notDeleted.body)).toContain(slug);
    expect(
      (await callApi(page, "getProjectBySlug", "GET", { slug: first.slug }))
        .status,
    ).toBe(200);
    const shipOff = await callApi(
      page,
      "setCapability",
      "PUT",
      { projectId: first.id, key: "ship" },
      { enabled: false },
    );
    expect(shipOff.status).toBe(200);
    expect(
      (await callApi(page, "deleteProjectById", "POST", { id: first.id }))
        .status,
    ).toBe(409);

    // 10. The instance admin reads it: its home, its one loan.
    const adminCtx = await browser.newContext({ baseURL });
    const admin = await adminCtx.newPage();
    try {
      await signInAsAdmin(admin);
      await admin.goto(`/admin/machines/${machineId}`);
      await expect(admin.getByTestId("admin-machine")).toBeVisible({
        timeout: 15_000,
      });
      await admin.goto("/admin/machines");
      await admin.waitForLoadState("networkidle");
      const row = admin.locator("tbody tr", {
        has: admin.getByText(slug, { exact: true }),
      });
      await expect(row).toContainText(first.slug, { timeout: 15_000 });
      await expect(
        row.getByRole("cell", { name: "1", exact: true }),
      ).toBeVisible();
    } finally {
      await adminCtx.close();
    }

    // 11. Once the machine is deleted, the first project deletes.
    expect(
      (await callApi(page, "deleteMachine", "DELETE", at)).status,
    ).toBeLessThan(300);
    expect(
      (await callApi(page, "deleteProjectById", "POST", { id: first.id }))
        .status,
    ).toBe(200);
    await guest.ctx.close();
  });
  /**
   * A machine's resource alerts are set and cleared on its Settings tab
   * (#Q5289).
   */
  test("sets and clears a machine's resource alerts", async ({
    page,
    baseURL,
  }) => {
    test.setTimeout(180_000);
    const ts = Date.now();
    const title = `Ra1${ts}`.slice(0, 20);
    await registerAndVerify(page, `ra-owner-${ts}@example.com`, "GoodPassw0rd");
    const project = await createProjectViaWizard(page, title);
    await createMachineInProject(page, baseURL!, project.id, "ovh-alerts");
    const at = { projectId: project.id, machine: "ovh-alerts" };

    await openSettings(page, project.slug, "ovh-alerts");
    await expect(
      page.getByText("Resource alerts", { exact: true }),
    ).toBeVisible();
    await page.getByRole("spinbutton", { name: "Disk (%)" }).fill("85");
    await page.getByRole("spinbutton", { name: "Memory (%)" }).fill("90");
    await page.getByTestId("machine-alerts-save").click();
    await expect(page.getByText("Resource alerts saved")).toBeVisible({
      timeout: 15_000,
    });
    const set = await callApi(page, "getMachine", "GET", at);
    expect(set.body).toMatchObject({
      alertDiskPercent: 85,
      alertMemoryPercent: 90,
    });

    // An empty field turns its threshold off.
    await page.getByRole("spinbutton", { name: "Disk (%)" }).fill("");
    await page.getByTestId("machine-alerts-save").click();
    await expect
      .poll(
        async () =>
          (await callApi(page, "getMachine", "GET", at)).body.alertDiskPercent,
        {
          timeout: 15_000,
        },
      )
      .toBeUndefined();
    expect(
      (await callApi(page, "getMachine", "GET", at)).body.alertMemoryPercent,
    ).toBe(90);
  });
});
