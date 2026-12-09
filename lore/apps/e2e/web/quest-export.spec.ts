import * as fs from "node:fs";
import * as path from "node:path";

import { expect, test } from "./_fixtures.ts";
import {
  apiPost,
  createProjectViaWizard,
  registerAndVerify,
  setCapability,
} from "./_helpers.ts";

/**
 * Covers the Settings → General export flow end-to-end (UI → server →
 * downloaded CSV).
 *
 * ⚠️ It was `quest-import-export.spec.ts` and held exactly this one test:
 * the import path was never driven from the browser, because `setInputFiles`
 * triggers a direct multipart POST through the Alepha client and the e2e
 * session-token wiring for that path is brittle. Quest import is gone
 * entirely since epic #E48, along with the card this page no longer renders,
 * so the file is named for what it covers.
 */
test.describe("Quest CSV export", () => {
  test("exports a project's quests as CSV via Settings → General", async ({
    page,
  }, testInfo) => {
    test.setTimeout(90_000);
    const ts = Date.now();
    const email = `data${ts}@example.com`;
    const password = "GoodPassw0rd";

    await registerAndVerify(page, email, password);
    const { id: projectId, slug: projectSlug } = await createProjectViaWizard(
      page,
      `Src${ts}`,
    );

    // Seed one quest via the API — UI quest-create is exercised by quest.spec.ts.
    await apiPost<{ id: number; shortId: number }>(page, "createQuest", {
      projectId,
      title: "Roundtrip quest",
      description: "Seeded for the export e2e.",
      area: "Main",
      priority: "medium",
      objectives: [],
      attachments: [],
    });

    // The Export card lives on Settings → General (#Q4866), a page every
    // project has.
    await page.goto(`/${projectSlug}/settings/`);
    await page.waitForLoadState("domcontentloaded");

    // The Data card's Export button (#E198). Use a generous timeout because
    // the settings page hydrates after `domcontentloaded`.
    const exportBtn = page.getByTestId("project-export-start");
    await expect(exportBtn).toBeVisible({ timeout: 10_000 });

    // CSV, the quests alone, then the export job builds it and the browser
    // downloads it.
    await page
      .getByTestId("project-export-card")
      .getByRole("radio", { name: "CSV" })
      .click();
    const downloadPromise = page.waitForEvent("download");
    await exportBtn.click();
    const download = await downloadPromise;
    const csvPath = path.join(testInfo.outputDir, download.suggestedFilename());
    await download.saveAs(csvPath);

    const csvText = fs.readFileSync(csvPath, "utf-8");
    // Header line matches the Alepha Lore format.
    expect(csvText.split("\n")[0]).toContain("shortId");
    expect(csvText.split("\n")[0]).toContain("priority");
    expect(csvText).toContain("Roundtrip quest");

    // With Plan off, the card stays on General with the folios alone
    // (#Q4866), and Plan's page no longer holds it.
    await setCapability(page, projectId, "remember", { enabled: true });
    await setCapability(page, projectId, "plan", { enabled: false });
    await page.goto(`/${projectSlug}/settings/`);
    const card = page.getByTestId("project-export-card");
    await expect(card.getByRole("checkbox", { name: "Folios" })).toBeVisible({
      timeout: 10_000,
    });
    await expect(card.getByRole("checkbox", { name: "Quests" })).toHaveCount(0);
    await page.goto(`/${projectSlug}/settings/work`);
    await page.waitForLoadState("networkidle");
    await expect(exportBtn).toHaveCount(0);
  });
});
