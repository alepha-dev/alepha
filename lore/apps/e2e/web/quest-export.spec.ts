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
  test("exports a project's quests as CSV via Settings → General's Export dialog", async ({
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

    // The Data card's Export button (#E198) opens the export form in a
    // dialog (#Q4889). Use a generous timeout because the settings page
    // hydrates after `domcontentloaded`.
    const openBtn = page.getByTestId("project-export-open");
    await expect(openBtn).toBeVisible({ timeout: 10_000 });
    await openBtn.click();
    const dialog = page.getByTestId("project-export-dialog");
    await expect(dialog).toBeVisible();
    // No Format and no Quest status: each kind has its one format.
    await expect(dialog.getByText("Quest status")).toHaveCount(0);

    // The quests alone, as CSV, then the export job builds it and the
    // browser downloads it.
    // The kinds are a multi-select (#P2641), every kind offered picked to
    // start with: open it and deselect the others the project has.
    const kinds = dialog.locator("button[role=combobox]");
    await kinds.click();
    await expect(
      page.getByRole("option", { name: "Quests (CSV)" }),
    ).toBeVisible();
    for (const name of ["Epics (CSV)", "Folios (Markdown)"]) {
      const other = page.getByRole("option", { name });
      if ((await other.count()) > 0) await other.click();
    }
    await page.keyboard.press("Escape");
    await expect(dialog).toBeVisible();
    const downloadPromise = page.waitForEvent("download");
    await dialog.getByTestId("project-export-start").click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toMatch(/-quests\.csv$/);
    const csvPath = path.join(testInfo.outputDir, download.suggestedFilename());
    await download.saveAs(csvPath);
    await expect(dialog).toHaveCount(0);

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
    await expect(openBtn).toBeVisible({ timeout: 10_000 });
    await openBtn.click();
    await kinds.click();
    await expect(
      page.getByRole("option", { name: "Folios (Markdown)" }),
    ).toBeVisible();
    await expect(
      page.getByRole("option", { name: "Quests (CSV)" }),
    ).toHaveCount(0);
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
    await page.goto(`/${projectSlug}/settings/work`);
    await page.waitForLoadState("networkidle");
    await expect(openBtn).toHaveCount(0);
  });
});
