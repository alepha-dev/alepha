import { expect, test } from "./_fixtures.ts";
import {
  createMachineInProject,
  createProjectViaWizard,
  registerAndVerify,
  setCapability,
} from "./_helpers.ts";

/**
 * Project status bar (#Q5518): auto-hides when empty, renders non-duplicate
 * project signals with interactive popovers on desktop, and keeps only its
 * right part on a phone (#Q5842).
 */
test.describe("Project status bar", () => {
  test("auto-hides when empty, shows signals and popovers on desktop, and steps aside for the bottom bar on mobile", async ({
    page,
    baseURL,
  }) => {
    test.setTimeout(120_000);
    const ts = Date.now();
    await registerAndVerify(page, `sbar${ts}@example.com`, "GoodPassw0rd");

    const { id: projectId, slug } = await createProjectViaWizard(
      page,
      `StatusBar ${ts}`.slice(0, 22),
      {
        capabilities: ["plan", "ship"],
        options: { plan: ["releases"] },
      },
    );
    // A new project has Prompts on, whose jobs segment always shows.
    await setCapability(page, projectId, "prompts", { enabled: false });

    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(`/${slug}`);
    await page.waitForLoadState("networkidle");

    const bar = page.getByTestId("project-status-bar");
    // Empty project with no open release, apps, machines, PRs, quota, or coverage:
    // the bar auto-hides so sparse projects pay zero vertical chrome.
    await expect(bar).not.toBeVisible();

    // Seed an open release, a machine, and a quality run.
    await setCapability(page, projectId, "reports", {
      enabled: true,
      options: { quality: true },
    });

    const releaseRes = await page.request.post(
      `/api/createRelease/${projectId}`,
      { data: { tag: "1.0.0" } },
    );
    expect(releaseRes.ok(), await releaseRes.text()).toBe(true);

    await createMachineInProject(page, baseURL!, projectId, "vps-1");

    const qualityRes = await page.request.post(
      `/api/projects/${projectId}/quality/runs`,
      {
        data: {
          commitSha: "abcdef1234567",
          branch: "main",
          coverage: {
            lines: 84.5,
            statements: 82,
            functions: 80,
            branches: 74,
          },
          tests: { total: 120, passed: 120, failed: 0, skipped: 0 },
          durationMs: 1200,
        },
      },
    );
    expect(qualityRes.ok(), await qualityRes.text()).toBe(true);

    // Reload on desktop: all seeded signals should now populate the 26px bar.
    await page.goto(`/${slug}`);
    await page.waitForLoadState("networkidle");

    await expect(bar).toBeVisible();
    const box = await bar.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.height).toBeGreaterThanOrEqual(24);
    expect(box!.height).toBeLessThanOrEqual(28);
    // Full-bleed across sidebar + canvas inside the project frame (minus the 56px rail).
    expect(box!.width).toBeGreaterThan(1000);

    const machinesBtn = page.getByTestId("status-bar-machines");
    const releaseBtn = page.getByTestId("status-bar-release");
    const covBtn = page.getByTestId("status-bar-coverage");

    await expect(machinesBtn).toContainText("0/1");
    await expect(releaseBtn).toContainText("1.0.0");
    await expect(covBtn).toContainText("84.5%");

    // Release then coverage at the left end, machines at the right (#Q6832).
    const at = async (segment: typeof covBtn) => (await segment.boundingBox())!;
    expect((await at(releaseBtn)).x).toBeLessThan(box!.x + 20);
    expect((await at(covBtn)).x).toBeGreaterThan((await at(releaseBtn)).x);
    const machines = await at(machinesBtn);
    expect(machines.x + machines.width).toBeGreaterThan(
      box!.x + box!.width - 20,
    );

    // Verify interactive popovers.
    await machinesBtn.click();
    await expect(page.getByTestId("status-bar-machines-popover")).toBeVisible();
    await expect(page.getByTestId("status-bar-machine-vps-1")).toBeVisible();

    await releaseBtn.click();
    await expect(page.getByTestId("status-bar-release-popover")).toBeVisible();

    await covBtn.click();
    await expect(page.getByTestId("status-bar-coverage-popover")).toBeVisible();
    await expect(page.getByTestId("status-bar-coverage-popover")).toContainText(
      "120/120",
    );

    // Mobile viewport: the bar at the bottom has its place (#Q6094).
    await page.keyboard.press("Escape");
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.getByRole("navigation", { name: "Main" })).toBeVisible();
    await expect(bar).not.toBeVisible();
    await expect(releaseBtn).not.toBeVisible();
    await expect(covBtn).not.toBeVisible();
  });
});
