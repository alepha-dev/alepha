import { mkdtempSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { e2eWorkerPort } from "../../../../framework/scripts/playwright.port.ts";
import { expect, startLore, test } from "./_fixtures.ts";
import { createProjectViaWizard, registerAndVerify } from "./_helpers.ts";

/**
 * A mockup a bot drew (#Q5989), in a real browser: nothing in it runs, and
 * nothing in it is asked of another host. Every address it names is this
 * spec's own server, which counts what reaches it.
 *
 * ⚠️ A bot's answer needs an Agent host, which no e2e has: its message is
 * written into the database of an instance of this spec's own, on disk, as in
 * `card-pin.spec.ts`. The page is a chat file the member uploaded.
 */
test.describe("A bot's mockup", () => {
  test("runs no script, loads nothing remote, and opens at full size", async ({
    browser,
  }, testInfo) => {
    test.setTimeout(120_000);
    const reached: string[] = [];
    const remote = createServer((request, response) => {
      reached.push(request.url ?? "");
      response.setHeader("Access-Control-Allow-Origin", "*");
      response.end("");
    });
    await new Promise<void>((resolve) =>
      remote.listen(0, "127.0.0.1", resolve),
    );
    const host = `http://127.0.0.1:${(remote.address() as AddressInfo).port}`;

    const dataDir = mkdtempSync(
      join(tmpdir(), `lore-e2e-design-w${testInfo.workerIndex}-`),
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
      const email = `design${t}@example.com`;
      await registerAndVerify(page, email, "GoodPassw0rd");
      const { id: projectId, slug } = await createProjectViaWizard(
        page,
        `Design${t}`.slice(0, 20),
      );
      const html = `<!doctype html><html><head>
        <link rel="stylesheet" href="${host}/sheet.css">
        <link rel="preload" as="image" href="${host}/preload.png">
        <meta http-equiv="refresh" content="0;url=${host}/refresh">
        <style>
          @import url("${host}/import.css");
          @font-face { font-family: Remote; src: url("${host}/font.woff2"); }
          h1 { font-family: Remote, sans-serif; color: var(--primary); }
          .hero { background: url("${host}/background.png"); }
        </style></head><body>
        <h1>Your cart</h1>
        <p id="ran">still</p>
        <div class="hero">Two items</div>
        <img alt="inline" src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7">
        <img alt="remote" src="${host}/image.png" onerror="document.getElementById('ran').textContent='ran'">
        <a href="${host}/link">Terms</a>
        <svg width="120" height="30"><a><set attributeName="href" to="${host}/animated"/><text y="20">Later</text></a></svg>
        <form action="${host}/form"><button>Pay</button></form>
        <iframe src="${host}/frame"></iframe>
        <script>document.getElementById("ran").textContent = "ran"; fetch("${host}/fetch")</script>
        <script src="${host}/script.js"></script>
        </body></html>`;
      const fileId = await page.evaluate(
        async ({ id, body }) => {
          await fetch(`/api/projects/${id}/capabilities/chat`, {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            credentials: "include",
            body: JSON.stringify({ enabled: true }),
          });
          const form = new FormData();
          form.append(
            "file",
            new File([body], "mockup.html", { type: "text/html" }),
          );
          const response = await fetch(`/api/projects/${id}/chat/attachments`, {
            method: "POST",
            credentials: "include",
            body: form,
          });
          return ((await response.json()) as { id: string }).id;
        },
        { id: projectId, body: html },
      );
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
        'INSERT INTO chat_messages (id, created_at, room_id, agent, body, "references", agent_run, attachments, cards) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      ).run(
        "0193f000-0000-7000-8000-000000000003",
        t,
        room.id,
        "lore",
        "Here is the cart.",
        "[]",
        JSON.stringify({ status: "done", mentionerId: user.id }),
        JSON.stringify([fileId]),
        JSON.stringify([
          {
            v: 1,
            blocks: [
              { type: "design", title: "Cart", height: 320, file: fileId },
            ],
          },
        ]),
      );
      db.close();

      await page.goto(`/${slug}/chat`);
      const design = page.getByTestId("card-design");
      await expect(design).toContainText("Mockup", { timeout: 15_000 });
      const frame = design.getByTestId("card-design-frame");
      await expect(frame).toHaveAttribute("sandbox", "");
      const drawn = design.frameLocator("iframe");
      await expect(drawn.getByText("Your cart")).toBeVisible();
      await expect(drawn.getByText("Two items")).toBeVisible();
      // The theme reached it, and Lore's label is outside it.
      const colour = await drawn
        .getByText("Your cart")
        .evaluate((it) => getComputedStyle(it).color);
      expect(colour).not.toBe("rgb(0, 0, 0)");
      // Its page is not listed as a file of the message, nor pinnable.
      await expect(page.getByText("mockup.html")).toHaveCount(0);
      await expect(page.getByTestId("card-pin")).toHaveCount(0);

      // A click goes nowhere: a link and a form both stay on the mockup.
      await drawn.getByText("Terms").click();
      // Nor one an SVG animation would set after the page is cleaned.
      await drawn.getByText("Later").click();
      await drawn.getByText("Pay").click();
      await expect(drawn.locator("#ran")).toHaveText("still");

      await design.getByTestId("card-design-open").click();
      const canvas = page.getByTestId("card-design-canvas");
      await expect(canvas).toHaveAttribute("data-width", "1280");
      const full = canvas.frameLocator("iframe");
      await expect(full.getByText("Your cart")).toBeVisible();
      expect(
        await full.locator("body").evaluate((it) => it.clientWidth),
      ).toBeGreaterThan(1200);
      await page.getByRole("radio", { name: "Phone" }).click();
      await expect(canvas).toHaveAttribute("data-width", "390");
      await expect
        .poll(() => full.locator("body").evaluate((it) => it.clientWidth))
        .toBeLessThanOrEqual(390);
      await expect(full.locator("#ran")).toHaveText("still");

      expect(reached).toEqual([]);
      // The counter counts: the same address, asked from Lore's page.
      await page.evaluate(
        (url) => fetch(url, { mode: "no-cors" }).catch(() => undefined),
        `${host}/control`,
      );
      await expect.poll(() => reached).toEqual(["/control"]);
      await context.close();
    } finally {
      server.stop();
      remote.close();
      process.env.E2E_DATA_DIR = mailDir;
    }
  });
});
