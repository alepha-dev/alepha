import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import type { Page } from "@playwright/test";

import { e2eWorkerPort } from "../../../../framework/scripts/playwright.port.ts";
import { expect, startLore, test } from "./_fixtures.ts";
import {
  apiPath,
  createMachineInProject,
  createProjectViaWizard,
  playMachine,
  registerAndVerify,
  setCapability,
} from "./_helpers.ts";

/**
 * The tray above a composer (#Q6626, #Q6831, feedback #P2870 and #P2891): a
 * review asks one question at a time, with its steps and its buttons always in
 * view, and a question taller than half the window scrolls to its text box, in
 * a job's session and in a room, on a desktop and on a phone. Its card used to
 * shrink to the tray and cut its own content, with nothing to scroll.
 *
 * An e2e because the claim is a height: jsdom has no layout.
 *
 * ⚠️ The room's bot answer is written into the database of an instance of this
 * spec's own, on disk: no e2e has an agent that answers.
 */
const post = async <T>(page: Page, path: string, body: unknown): Promise<T> => {
  const response = await page.request.post(path, { data: body as object });
  expect(response.ok(), await response.text()).toBe(true);
  return (await response.json()) as T;
};

/**
 * The first question with its long context open: every entry whole, the tray
 * scrolling to the text box under it, and Next still in view there. Then the
 * next one from its top, and the last one with Submit.
 */
const expectSteps = async (page: Page, epicNumber: number) => {
  const tray = page.getByTestId("composer-tray");
  const review = tray.getByTestId(`epic-review-tray-${epicNumber}`);
  const items = review.locator("[data-testid^='epic-review-tray-item-']");
  const next = tray.getByTestId(`epic-review-tray-next-${epicNumber}`);
  await expect(tray.getByTestId("epic-review-tray-step-4")).toBeVisible({
    timeout: 20_000,
  });
  await expect(items).toHaveCount(1);

  await review.getByRole("button", { name: "Context" }).click();
  await expect(tray.getByTestId("epic-review-tray-context-1")).toContainText(
    "Line 30",
  );
  const measured = await tray.evaluate((el) => ({
    visible: el.clientHeight,
    content: el.scrollHeight,
    // The bar the reader sees: Lore styles a thin one.
    bar: getComputedStyle(el).overflowY,
    cut: [...el.children]
      .filter((child) => child.scrollHeight > child.clientHeight + 1)
      .map((child) => child.getAttribute("data-testid")),
    half: window.innerHeight / 2,
  }));
  expect(measured.cut).toEqual([]);
  expect(measured.visible).toBeLessThanOrEqual(measured.half + 1);
  expect(measured.content).toBeGreaterThan(measured.visible + 50);
  expect(measured.bar).toBe("auto");

  await tray.hover();
  await page.mouse.wheel(0, 5_000);
  const first = tray.getByTestId("epic-review-tray-text-1");
  await expect(first).toBeInViewport({ ratio: 1 });
  await first.fill("Per kind.");
  await expect(next).toBeInViewport({ ratio: 1 });

  await next.click();
  await expect(items).toHaveCount(1);
  await expect(review.getByText("Question 2:")).toBeInViewport({ ratio: 1 });

  await tray.getByTestId("epic-review-tray-step-4").click();
  const last = tray.getByTestId("epic-review-tray-text-4");
  await tray.hover();
  await page.mouse.wheel(0, 5_000);
  await expect(last).toBeInViewport({ ratio: 1 });
  await last.fill("Per kind.");
  // The third was never shown.
  const submit = tray.getByTestId(`epic-review-tray-submit-${epicNumber}`);
  await expect(submit).toHaveText("Submit (3)");
  await expect(submit).toBeInViewport({ ratio: 1 });

  await tray.getByTestId("epic-review-tray-step-1").click();
  await expect(first).toHaveValue("Per kind.");
};

test.describe("The tray above a composer", () => {
  test("asks one question at a time, and scrolls a long one, in a job's session and in a room, on a desktop and on a phone", async ({
    browser,
  }, testInfo) => {
    test.setTimeout(180_000);
    const dataDir = mkdtempSync(
      join(tmpdir(), `lore-e2e-tray-w${testInfo.workerIndex}-`),
    );
    const file = join(dataDir, "lore.db");
    const mailDir = process.env.E2E_DATA_DIR;
    process.env.E2E_DATA_DIR = dataDir;
    const server = await startLore(
      e2eWorkerPort("lore-fresh", testInfo.workerIndex),
      dataDir,
      { DATABASE_URL: `sqlite://${file}` },
    );
    let host: Awaited<ReturnType<typeof playMachine>> | undefined;
    try {
      const context = await browser.newContext({
        baseURL: server.url,
        viewport: { width: 1280, height: 800 },
      });
      const page = await context.newPage();
      const t = Date.now();
      const email = `tray${t}@example.com`;
      await registerAndVerify(page, email, "GoodPassw0rd");
      const { id: projectId, slug } = await createProjectViaWizard(
        page,
        `Tray${t}`.slice(0, 20),
        { capabilities: ["plan", "chat", "prompts"] },
      );
      await setCapability(page, projectId, "plan", {
        options: { epics: true },
      });

      const epic = await post<{ id: number; number: number }>(
        page,
        `/api/createEpic/${projectId}`,
        { title: "Import several files at once" },
      );
      await post(page, `/api/createEpicReview/${epic.id}`, {
        summary: "Read against the code.",
        items: [1, 2, 3, 4].map((n) => ({
          kind: "question",
          title: `Question ${n}: one limit for every upload, or one per kind?`,
          context: Array.from(
            { length: 30 },
            (_, line) => `Line ${line + 1}: the upload form takes both today.`,
          ).join("\n\n"),
          suggestions: [
            { label: "One limit for every upload", cost: "a quest" },
            { label: "One limit per kind", cost: "two quests" },
          ],
          recommended: 0,
        })),
      });

      // A job's session: its machine takes the run, and never ends it.
      const { token } = await createMachineInProject(
        page,
        server.url,
        projectId,
        "agent-tray-e2e",
      );
      host = await playMachine(server.url, token, {
        onCommand: (command, machine) =>
          machine.send({
            type: "ack",
            id: command.id,
            status: command.kind === "job-run" ? "running" : "done",
          }),
      });
      await post(
        page,
        (await apiPath(page, "createAccount")).replace(
          ":projectId",
          String(projectId),
        ),
        {
          name: "team",
          provider: "claude",
          config: { kind: "subscription" },
          secret: "sk-ant-oat01-e2e-tray-0000",
        },
      );
      const hosts = (await apiPath(page, "listPromptHosts")).replace(
        ":projectId",
        String(projectId),
      );
      await expect
        .poll(
          async () =>
            (
              (await (await page.request.get(hosts)).json()) as {
                hosts: string[];
              }
            ).hosts,
          { timeout: 30_000 },
        )
        .toEqual(["agent-tray-e2e"]);
      const started = await post<{ roomId?: string }>(
        page,
        (await apiPath(page, "runPrompt"))
          .replace(":projectId", String(projectId))
          .replace(":name", "review-epic"),
        { args: { epic: String(epic.number) } },
      );
      expect(started.roomId).toBeTruthy();

      // A room: a card that asks, and an answer that names the epic.
      await page.goto(`/${slug}/chat/general`);
      await expect(page.getByTestId("chat-composer")).toBeVisible({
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
        t,
        room.id,
        "lore",
        `The review of #E${epic.number} is filed.`,
        "[]",
        JSON.stringify({ status: "done", mentionerId: user.id }),
        JSON.stringify([
          {
            v: 1,
            title: "Start the first quest now?",
            blocks: [
              {
                type: "actions",
                buttons: [
                  { label: "Yes", posts: "Yes" },
                  { label: "Later", posts: "Later" },
                ],
              },
            ],
          },
        ]),
      );
      db.close();

      for (const viewport of [
        { width: 1280, height: 800 },
        { width: 393, height: 663 },
      ]) {
        await page.setViewportSize(viewport);
        await page.goto(`/${slug}/sessions/${started.roomId}`);
        await expectSteps(page, epic.number);

        await page.goto(`/${slug}/chat/general`);
        await expect(page.getByTestId("card-input-panel")).toBeVisible({
          timeout: 15_000,
        });
        await expectSteps(page, epic.number);
      }
      await context.close();
    } finally {
      await host?.close();
      server.stop();
      process.env.E2E_DATA_DIR = mailDir;
    }
  });
});
