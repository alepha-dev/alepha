import { expect, test } from "./_fixtures.ts";
import { apiPost, createProjectViaWizard, registerAndVerify } from "./_helpers";

/**
 * The quest page's rail, laid out (#Q2424).
 *
 * An e2e rather than a browser spec because the claim is a height: jsdom has
 * no layout, so "every row is as tall as the next" can only be measured in a
 * real browser.
 */
test.describe("Quest rail", () => {
  test("every row is one height, Tags sits on its label's line, and Reminder waits for an assignee", async ({
    page,
  }) => {
    test.setTimeout(90_000);

    const t = Date.now();
    await registerAndVerify(page, `rail${t}@example.com`, "RailTest123!");
    const { id: projectId, slug } = await createProjectViaWizard(
      page,
      `RA${t}`.slice(0, 20),
      { options: { plan: ["releases", "reminder"] } },
    );

    const release = await page.evaluate(async (projectId) => {
      const r = await fetch(`/api/createRelease/${projectId}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ tag: "0.1.0" }),
      });
      if (!r.ok) throw new Error(`${r.status} ${await r.text()}`);
      return (await r.json()) as { id: number };
    }, projectId);

    const quest = await apiPost<{ id: number; shortId: number }>(
      page,
      "createQuest",
      {
        projectId,
        title: `Rail${t}`,
        description: "",
        area: "lore/quests",
        priority: "high",
        objectives: [],
        attachments: [],
        tags: ["bug", "ui"],
        releaseId: release.id,
      },
    );

    await page.goto(`/${slug}/quests/${quest.shortId}`);
    await page.waitForLoadState("networkidle");

    const rows = page.locator('[data-slot="quest-rail-row"]');
    const tagsRow = rows.filter({ hasText: "Tags" });
    await expect(tagsRow).toBeVisible({ timeout: 10_000 });
    await expect(rows.filter({ hasText: "Release" })).toBeVisible();

    // Nobody has accepted it, so a reminder cannot be set, and the rail
    // draws nothing for it: not a heading over a sentence saying why.
    await expect(page.getByText("Reminder", { exact: true })).toHaveCount(0);

    // One height for every row, the tall values included: a select trigger
    // for Release, chips for Tags, an avatar for Assigned.
    const heights = await rows.evaluateAll((els) =>
      els.map((el) => ({
        text: (el.textContent ?? "").slice(0, 20),
        // `clientHeight`, not the bounding box: it leaves out the 1px
        // divider every row but the last one carries.
        height: el.clientHeight,
      })),
    );
    expect(heights.length).toBeGreaterThanOrEqual(6);
    // Status is plain text: the height every other row is held to.
    const expected = heights[0].height;
    expect(heights).toEqual(
      heights.map((row) => ({ text: row.text, height: expected })),
    );

    // The chips share the label's line rather than sitting under it.
    const label = await tagsRow
      .getByText("Tags", { exact: true })
      .boundingBox();
    const chip = await tagsRow.getByText("bug", { exact: true }).boundingBox();
    expect(label && chip).toBeTruthy();
    expect(Math.abs(label!.y - chip!.y)).toBeLessThanOrEqual(4);
    expect(chip!.x).toBeGreaterThan(label!.x + label!.width);

    // Accepted, the block is there.
    await page.evaluate(async (id) => {
      const r = await fetch(`/api/acceptQuest/${id}`, {
        method: "POST",
        credentials: "include",
      });
      if (!r.ok) throw new Error(`${r.status} ${await r.text()}`);
    }, quest.id);
    await page.reload();
    await page.waitForLoadState("networkidle");
    await expect(page.getByText("Reminder", { exact: true })).toBeVisible({
      timeout: 10_000,
    });
  });

  test("many tags keep to one line, and the card removes them one after another (#Q6527)", async ({
    page,
  }) => {
    test.setTimeout(90_000);

    const t = Date.now();
    await registerAndVerify(page, `tags${t}@example.com`, "RailTest123!");
    const { id: projectId, slug } = await createProjectViaWizard(
      page,
      `TG${t}`.slice(0, 20),
    );
    const tags = [
      "a-very-long-tag-name-nobody-would-type",
      "bug",
      "runtime-violation-of-the-same-length",
      "observability",
      "bookings",
      "d1",
    ];
    const quest = await apiPost<{ id: number; shortId: number }>(
      page,
      "createQuest",
      {
        projectId,
        title: `Tags${t}`,
        description: "",
        area: "lore/quests",
        priority: "high",
        objectives: [],
        attachments: [],
        tags,
      },
    );

    await page.goto(`/${slug}/quests/${quest.shortId}`);
    await page.waitForLoadState("networkidle");

    // One line, inside the rail, whatever the length of the names.
    const rows = page.locator('[data-slot="quest-rail-row"]');
    const tagsRow = rows.filter({ hasText: "Tags" });
    const more = tagsRow.getByTestId("tags-more");
    await expect(more).toHaveText("+4", { timeout: 10_000 });
    const height = (el: Element) => el.clientHeight;
    expect(await tagsRow.evaluate(height)).toBe(
      await rows.first().evaluate(height),
    );
    const row = (await tagsRow.boundingBox())!;
    const label = (await tagsRow
      .getByText("Tags", { exact: true })
      .boundingBox())!;
    const chip = (await tagsRow
      .getByTestId("quest-rail-tag")
      .first()
      .boundingBox())!;
    const plus = (await more.boundingBox())!;
    expect(chip.x).toBeGreaterThanOrEqual(label.x + label.width);
    expect(plus.x + plus.width).toBeLessThanOrEqual(row.x + row.width + 1);

    const next = (await tagsRow
      .getByTestId("quest-rail-tag")
      .nth(1)
      .boundingBox())!;
    expect(chip.x + chip.width).toBeLessThanOrEqual(next.x);
    expect(next.x + next.width).toBeLessThanOrEqual(plus.x);
    // The short name beside a long one is not cut.
    expect(
      await tagsRow
        .getByText("bug", { exact: true })
        .evaluate((el) => el.scrollWidth - el.clientWidth),
    ).toBeLessThanOrEqual(0);

    // Hovered, the card lists them all, and a removal leaves it open.
    await tagsRow.getByTestId("tags-summary").hover();
    const card = page.getByTestId("tags-card");
    const items = card.getByTestId("tags-card-item");
    await expect(items).toHaveCount(6);
    for (const [index, tag] of ["d1", "bookings", "observability"].entries()) {
      await card.getByText(tag, { exact: true }).hover();
      await card.getByRole("button", { name: `Remove ${tag}` }).click();
      await expect(items).toHaveCount(5 - index);
    }
    // Past the card's own closing delay.
    await page.waitForTimeout(600);
    await expect(items).toHaveCount(3);

    // Away from the card, the three tags left show whole, as they always did.
    await page.mouse.move(5, 5);
    await expect(card).toHaveCount(0);
    await expect(more).toHaveCount(0);
    await expect(tagsRow.getByTestId("quest-rail-tag")).toHaveCount(3);
  });

  test("an action's tooltip opens beside the list and covers no other action (#Q6526)", async ({
    page,
  }) => {
    test.setTimeout(90_000);

    const t = Date.now();
    await registerAndVerify(page, `tip${t}@example.com`, "RailTest123!");
    const { id: projectId, slug } = await createProjectViaWizard(
      page,
      `TP${t}`.slice(0, 20),
    );
    const quest = await apiPost<{ id: number; shortId: number }>(
      page,
      "createQuest",
      {
        projectId,
        title: `Tip${t}`,
        description: "",
        area: "lore/quests",
        priority: "high",
        objectives: [],
        attachments: [],
      },
    );
    await page.goto(`/${slug}/quests/${quest.shortId}`);
    await page.waitForLoadState("networkidle");

    const names = [
      "Edit",
      "Duplicate",
      "Mark as draft",
      "Put on hold",
      "Shelve",
    ];
    const row = (name: string) =>
      page.getByRole("button", { name, exact: true });
    const lefts = await Promise.all(
      names.map(async (name) => (await row(name).boundingBox())!.x),
    );
    const tooltip = page.locator('[data-slot="tooltip-content"][data-open]');
    for (const name of names) {
      await row(name).hover();
      await expect(tooltip).toHaveCount(1);
      await expect(tooltip).toBeVisible();
      // Settled: the opening animation slides it.
      await expect
        .poll(async () => {
          const box = await tooltip.boundingBox();
          return box ? box.x + box.width : Number.POSITIVE_INFINITY;
        })
        .toBeLessThanOrEqual(Math.min(...lefts) + 1);
      await page.mouse.move(5, 5);
      await expect(tooltip).toHaveCount(0);
    }

    // A narrow window: the rail takes its whole width, and the tooltip opens
    // to the right of the label rather than over the next rows.
    await page.setViewportSize({ width: 640, height: 900 });
    for (const name of names) {
      await row(name).hover();
      await expect(tooltip).toHaveCount(1);
      const own = (await row(name).boundingBox())!;
      await expect
        .poll(async () => (await tooltip.boundingBox())?.x ?? 0)
        .toBeGreaterThanOrEqual(own.x + own.width);
      await page.mouse.move(5, 5);
      await expect(tooltip).toHaveCount(0);
    }
  });
});
