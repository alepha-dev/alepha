import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { e2eWorkerPort } from "../../../../framework/scripts/playwright.port.ts";
import { expect, startLore, test } from "./_fixtures.ts";
import {
  apiPost,
  createProjectViaWizard,
  registerAndVerify,
} from "./_helpers.ts";

/**
 * Pin to dashboard (#Q5930): a card a bot showed in a room, kept as a tile
 * beside the ones the default board was showing.
 *
 * ⚠️ A bot's answer needs an Agent host, which no e2e has: its message is
 * written into the database of an instance of this spec's own, on disk.
 */
test.describe("Pin a bot's card", () => {
  test("from a room to the default dashboard, which keeps its tiles", async ({
    browser,
  }, testInfo) => {
    test.setTimeout(120_000);
    const dataDir = mkdtempSync(
      join(tmpdir(), `lore-e2e-pin-w${testInfo.workerIndex}-`),
    );
    const file = join(dataDir, "lore.db");
    const mailDir = process.env.E2E_DATA_DIR;
    process.env.E2E_DATA_DIR = dataDir;
    const server = await startLore(
      e2eWorkerPort("lore-fresh", testInfo.workerIndex),
      dataDir,
      { DATABASE_URL: `sqlite://${file}` },
    );
    try {
      const context = await browser.newContext({ baseURL: server.url });
      const page = await context.newPage();
      const t = Date.now();
      const email = `pin${t}@example.com`;
      await registerAndVerify(page, email, "GoodPassw0rd");
      const { id: projectId, slug } = await createProjectViaWizard(
        page,
        `Pin${t}`.slice(0, 20),
      );
      await apiPost(page, "createQuest", {
        projectId,
        title: "Open work",
        description: "seeded",
        area: "Main",
        priority: "medium",
        objectives: [],
        attachments: [],
      });
      const chat = await page.evaluate(
        async (id) =>
          (
            await fetch(`/api/projects/${id}/capabilities/chat`, {
              method: "PUT",
              headers: { "Content-Type": "application/json" },
              credentials: "include",
              body: JSON.stringify({ enabled: true }),
            })
          ).status,
        projectId,
      );
      expect(chat).toBe(200);
      // The room list creates `general`.
      await page.goto(`/${slug}/chat`);
      await expect(page.getByText("No messages here yet")).toBeVisible({
        timeout: 15_000,
      });

      const db = new DatabaseSync(file, { timeout: 15_000 });
      const room = db
        .prepare("SELECT id FROM chat_rooms WHERE project_id = ? AND name = ?")
        .get(projectId, "general") as { id: string };
      const user = db
        .prepare("SELECT id FROM users WHERE email = ?")
        .get(email) as { id: string };
      db.prepare(
        'INSERT INTO chat_messages (id, created_at, room_id, agent, body, "references", agent_run, cards) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      ).run(
        "0193f000-0000-7000-8000-000000000002",
        t - 3 * 86_400_000,
        room.id,
        "lore",
        "Here is the week.",
        "[]",
        JSON.stringify({ status: "done", mentionerId: user.id }),
        JSON.stringify([
          {
            v: 1,
            title: "CI this week",
            blocks: [
              {
                type: "stat",
                label: "Median run",
                value: 14,
                source: { tool: "ci_run_list" },
              },
            ],
          },
          {
            v: 1,
            blocks: [
              { type: "actions", buttons: [{ label: "Go", posts: "Go" }] },
            ],
          },
        ]),
      );
      db.close();

      await page.goto(`/${slug}/chat`);
      await expect(page.getByTestId("bot-answer-card")).toHaveCount(2, {
        timeout: 15_000,
      });
      // None on the card that asks.
      await expect(page.getByTestId("card-pin")).toHaveCount(1);
      await page.getByTestId("card-pin").click();
      await expect(page.getByRole("dialog")).toContainText(
        "Everyone who can read the project's dashboard",
      );
      await page.getByTestId("card-pin-dashboard").click();
      await expect(page.getByText("Pinned to Dashboard.")).toBeVisible({
        timeout: 15_000,
      });

      await page.goto(`/${slug}`);
      const tile = page.locator('[data-metric="card"]');
      await expect(tile).toContainText("CI this week", { timeout: 15_000 });
      await expect(tile.getByTestId("tile-card-age")).toContainText(
        "3 days ago",
      );
      await expect(tile).toContainText("from ci_run_list");
      await expect(tile).not.toContainText("ot verified by Lore");
      expect(await page.getByTestId("dashboard-card").count()).toBeGreaterThan(
        1,
      );
      await context.close();
    } finally {
      server.stop();
      process.env.E2E_DATA_DIR = mailDir;
    }
  });
});
