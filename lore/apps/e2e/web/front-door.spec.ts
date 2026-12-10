import { expect, test } from "./_fixtures.ts";
import {
  createHostInProject,
  createProjectViaWizard,
  registerAndVerify,
} from "./_helpers.ts";

/**
 * The host console's Front door tab (#E200, #Q4861), in a real browser: a
 * Bay host with no front door offers to turn one on with a Cloudflare host.
 * The tunnelled states need a Cloudflare API, which a jsdom spec scripts
 * (`BayFrontDoor.browser.spec.tsx`).
 */
test.describe("The Front door tab", () => {
  test("offers a host with no front door to turn one on", async ({
    page,
  }, testInfo) => {
    test.setTimeout(120_000);

    await registerAndVerify(
      page,
      `front-door-${Date.now()}@example.com`,
      "GoodPassw0rd",
    );
    const project = await createProjectViaWizard(page, "Front Door", {
      capabilities: ["ship"],
    });
    await createHostInProject(page, project.slug, "ovh-door");

    await page.goto(`/${project.slug}/hosts/ovh-door/front-door`);
    // A tab of the console, beside Processes, while Ship is on.
    await expect(
      page.getByTestId("bay-tabs").getByRole("link", { name: "Front door" }),
    ).toBeVisible({
      timeout: 20_000,
    });

    const card = page.getByTestId("front-door");
    await expect(card).toContainText("Front door", { timeout: 20_000 });
    await expect(card).toContainText("None");
    await expect(page.getByTestId("front-door-enable")).toBeVisible();
    await expect(page.getByTestId("front-door-ports")).toHaveCount(0);

    await page.screenshot({
      path: testInfo.outputPath("front-door-off.png"),
      fullPage: true,
    });
  });
});
